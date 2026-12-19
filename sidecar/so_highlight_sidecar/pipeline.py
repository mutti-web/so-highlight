"""End-to-end analysis pipeline for one job."""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

from .analyze import (
    build_candidates_from_track_metrics,
    limit_candidates_by_volume,
    score_candidates,
    wav_frame_metrics,
)
from .crosstalk import filter_crosstalk_transcripts, resolve_crosstalk_db_gap
from .media import cut_audio_segment, extract_audio_track, wav_duration_sec
from .haas_runner import is_haas_model, resolve_enrollment_for_track
from .resources import release_compute_resources
from .whisper_runner import (
    create_whisper_backend,
    is_cuda_library_error,
    resolve_prompt_for_track,
    transcribe_options_from_settings,
)

ProgressCallback = Callable[[dict[str, Any]], None]
LogCallback = Callable[..., None]


def _haas_track_opts(
    track: int,
    settings: Mapping[str, Any],
    whisper_settings: Mapping[str, Any],
) -> dict[str, Any]:
    """Focus enrollment + vocabulary for Haas; empty for other engines."""
    if not is_haas_model(str(whisper_settings.get("model") or "")):
        return {}
    enrollment = resolve_enrollment_for_track(track, settings)
    opts: dict[str, Any] = {
        "vocabulary": whisper_settings.get("haas_vocabulary"),
        "mode": whisper_settings.get("haas_mode"),
    }
    if enrollment:
        if enrollment.get("voiceprint") is not None:
            opts["speaker"] = enrollment["voiceprint"]
        if enrollment.get("wav_path"):
            opts["enrollment_wav"] = enrollment["wav_path"]
    return opts


PHASE_LABELS = {
    "extract": "音声抽出",
    "metrics": "音量解析",
    "whisper": "文字起こし",
    "scoring": "スコア計算",
    "full_transcript": "フル尺文字起こし",
}


def validate_tracks(
    available_count: int,
    selected_tracks: list[int],
    expected_count: int | None,
) -> None:
    if expected_count is not None and available_count != expected_count:
        raise ValueError(
            "音声トラック数が想定と異なります"
            f"（expected={expected_count}, actual={available_count}）"
        )
    missing = [track for track in selected_tracks if track < 1 or track > available_count]
    if missing:
        raise ValueError(f"指定トラックが存在しません: {missing}")


def _report(
    on_progress: ProgressCallback | None,
    *,
    phase: str,
    current: int = 0,
    total: int = 0,
    pct: int = 0,
    **extra: Any,
) -> None:
    if on_progress is None:
        return
    payload = {
        "phase": phase,
        "label": PHASE_LABELS.get(phase, phase),
        "current": int(current),
        "total": int(total),
        "pct": max(0, min(99, int(pct))),
    }
    for key, value in extra.items():
        if value is not None:
            payload[key] = value
    on_progress(payload)


def _log(on_log: LogCallback | None, level: str, event: str, **data: Any) -> None:
    if on_log is None:
        return
    try:
        on_log(level, event, **data)
    except Exception:  # noqa: BLE001
        return


def analyze_job(
    payload: Mapping[str, Any],
    on_progress: ProgressCallback | None = None,
    on_log: LogCallback | None = None,
) -> dict[str, Any]:
    try:
        return _analyze_job_impl(payload, on_progress=on_progress, on_log=on_log)
    finally:
        released = release_compute_resources()
        _log(
            on_log,
            "info",
            "release_compute_resources",
            gc=released.get("gc"),
            cuda_empty_cache=released.get("cuda_empty_cache"),
        )


def _analyze_job_impl(
    payload: Mapping[str, Any],
    on_progress: ProgressCallback | None = None,
    on_log: LogCallback | None = None,
) -> dict[str, Any]:
    source = payload["source"]
    settings = payload["settings_snapshot"]
    media = payload.get("media") or {}
    ffmpeg_path = payload["ffmpeg_path"]
    cache_dir = Path(payload["cache_dir"])
    cache_dir.mkdir(parents=True, exist_ok=True)

    selected_tracks = [int(track) for track in settings["analysis_audio_tracks"]]
    audio_streams = media.get("audio_streams") or []
    available_count = len(audio_streams) if audio_streams else int(
        media.get("audio_stream_count") or 0
    )
    if available_count == 0:
        available_count = max(selected_tracks) if selected_tracks else 0

    validate_tracks(
        available_count,
        selected_tracks,
        settings.get("expected_audio_track_count"),
    )

    duration_sec = float(media.get("duration_sec") or 0.0)
    whisper_settings = settings.get("whisper") or {}
    _log(
        on_log,
        "info",
        "analyze_start",
        duration_sec=duration_sec,
        tracks=selected_tracks,
        whisper_model=str(whisper_settings.get("model") or ""),
        whisper_device_pref=str(whisper_settings.get("device") or "auto"),
        whisper_compute_pref=str(whisper_settings.get("compute_type") or "auto"),
        vad_filter=whisper_settings.get("vad_filter", True) is not False,
    )

    track_metrics: dict[int, list[dict[str, float]]] = {}
    track_wavs: dict[int, str] = {}
    track_total = max(1, len(selected_tracks))

    for index, track in enumerate(selected_tracks, start=1):
        _report(
            on_progress,
            phase="extract",
            current=index,
            total=track_total,
            pct=int(20 * (index - 1) / track_total),
        )
        wav_path = str(cache_dir / f"track_{track}.wav")
        extract_audio_track(
            ffmpeg_path=ffmpeg_path,
            source_path=source["path"],
            track_index_1based=track,
            output_wav=wav_path,
        )
        _report(
            on_progress,
            phase="metrics",
            current=index,
            total=track_total,
            pct=int(5 + 20 * index / track_total),
        )
        _rate, metrics = wav_frame_metrics(wav_path)
        track_metrics[track] = metrics
        track_wavs[track] = wav_path
        if duration_sec <= 0 and metrics:
            duration_sec = float(metrics[-1]["t"])

    candidates = build_candidates_from_track_metrics(
        track_metrics,
        settings,
        duration_sec=max(duration_sec, 0.1),
    )
    # Whisper は候補ごとに走るため、表示上限まで音量で先に絞る（長尺の爆死防止）
    display_limit = int(settings.get("candidate_display_limit", 20))
    candidates = limit_candidates_by_volume(candidates, display_limit)
    _log(
        on_log,
        "info",
        "candidates_ready",
        candidate_count=len(candidates),
        display_limit=display_limit,
        durations_sec=[
            round(float(c["end_sec"]) - float(c["start_sec"]), 2) for c in candidates[:20]
        ],
    )

    t_backend = time.perf_counter()
    backend, whisper_meta = create_whisper_backend(whisper_settings, on_log=on_log)
    _log(
        on_log,
        "info",
        "whisper_backend_ready",
        elapsed_ms=int((time.perf_counter() - t_backend) * 1000),
        backend=whisper_meta.get("backend"),
        device=whisper_meta.get("device"),
        compute_type=whisper_meta.get("compute_type"),
        device_fallback=bool(whisper_meta.get("device_fallback")),
        cuda_runtime=whisper_meta.get("cuda_runtime"),
        fallback_reason=whisper_meta.get("device_fallback_reason"),
    )
    base_opts = transcribe_options_from_settings(whisper_settings)
    labels = settings.get("track_labels") or {}
    crosstalk_enabled = settings.get("crosstalk_filter_enabled", True) is not False
    crosstalk_min_overlap = float(settings.get("crosstalk_min_overlap_sec") or 0.15)
    crosstalk_mode = str(settings.get("crosstalk_mode") or "strict")
    crosstalk_min_db_gap = resolve_crosstalk_db_gap(
        crosstalk_mode,
        settings.get("crosstalk_min_db_gap"),
    )

    enriched: list[dict[str, Any]] = []
    track_count = max(1, len(selected_tracks))
    # 進捗は「候補×トラック」単位（1候補でも複数トラックで 0/1 に固まったように見えないようにする）
    whisper_total = max(1, len(candidates) * track_count)
    whisper_meta_progress = {
        "whisper_model": str(whisper_settings.get("model") or ""),
        "whisper_device": whisper_meta.get("device"),
        "whisper_compute_type": whisper_meta.get("compute_type"),
        "whisper_device_fallback": bool(whisper_meta.get("device_fallback")),
        "whisper_cuda_runtime": whisper_meta.get("cuda_runtime"),
        "whisper_device_fallback_reason": whisper_meta.get("device_fallback_reason"),
    }
    _report(
        on_progress,
        phase="whisper",
        current=0,
        total=whisper_total,
        pct=25,
        detail="モデル準備完了",
        **whisper_meta_progress,
    )
    if not candidates:
        _report(
            on_progress,
            phase="whisper",
            current=0,
            total=0,
            pct=90,
            detail="候補なし",
            **whisper_meta_progress,
        )
    unit = 0
    for index, candidate in enumerate(candidates, start=1):
        cand_start = float(candidate["start_sec"])
        cand_end = float(candidate["end_sec"])
        cand_dur = max(0.0, cand_end - cand_start)
        transcripts: list[dict[str, Any]] = []
        for track in selected_tracks:
            unit += 1
            track_label = labels.get(str(track)) or labels.get(track) or f"トラック{track}"
            _report(
                on_progress,
                phase="whisper",
                current=unit,
                total=whisper_total,
                pct=int(25 + 70 * (unit - 1) / whisper_total),
                detail=f"{candidate.get('id') or index} · {track_label} · {cand_dur:.0f}s",
                **whisper_meta_progress,
            )
            segment_path = str(cache_dir / f"{candidate['id']}_t{track}.wav")
            cut_audio_segment(
                ffmpeg_path=ffmpeg_path,
                source_wav=track_wavs[track],
                start_sec=cand_start,
                end_sec=cand_end,
                output_wav=segment_path,
            )
            track_opts = {
                **base_opts,
                "initial_prompt": resolve_prompt_for_track(track, settings, whisper_settings),
                **_haas_track_opts(track, settings, whisper_settings),
            }
            prompt_text = track_opts.get("initial_prompt") or ""
            _log(
                on_log,
                "info",
                "transcribe_start",
                unit=unit,
                total=whisper_total,
                candidate_id=candidate.get("id"),
                track=track,
                audio_sec=round(cand_dur, 3),
                vad_filter=bool(track_opts.get("vad_filter")),
                prompt_chars=len(prompt_text),
                prompt_preview=(prompt_text[:48] if prompt_text else None),
                haas_focus=bool(
                    track_opts.get("speaker") is not None or track_opts.get("enrollment_wav")
                ),
            )
            t0 = time.perf_counter()
            try:
                segments = backend.transcribe(segment_path, **track_opts)
            except Exception as transcribe_error:  # noqa: BLE001
                using_cuda = str(whisper_meta.get("device") or "").lower().startswith("cuda")
                if using_cuda and is_cuda_library_error(transcribe_error):
                    _log(
                        on_log,
                        "warn",
                        "cuda_inference_failed_fallback_cpu",
                        error=str(transcribe_error),
                        unit=unit,
                        candidate_id=candidate.get("id"),
                        track=track,
                    )
                    cpu_settings = {
                        **dict(whisper_settings),
                        "device": "cpu",
                        "compute_type": "int8",
                    }
                    backend, whisper_meta = create_whisper_backend(cpu_settings, on_log=on_log)
                    whisper_meta["device_fallback"] = True
                    whisper_meta["device_fallback_reason"] = str(transcribe_error)
                    whisper_meta_progress = {
                        "whisper_model": str(whisper_settings.get("model") or ""),
                        "whisper_device": whisper_meta.get("device"),
                        "whisper_compute_type": whisper_meta.get("compute_type"),
                        "whisper_device_fallback": True,
                        "whisper_cuda_runtime": whisper_meta.get("cuda_runtime"),
                        "whisper_device_fallback_reason": str(transcribe_error),
                    }
                    _report(
                        on_progress,
                        phase="whisper",
                        current=unit,
                        total=whisper_total,
                        pct=int(25 + 70 * (unit - 1) / whisper_total),
                        detail=f"CPUへ切替 · {candidate.get('id') or index} · {track_label}",
                        **whisper_meta_progress,
                    )
                    t0 = time.perf_counter()
                    segments = backend.transcribe(segment_path, **track_opts)
                else:
                    raise
            elapsed_ms = int((time.perf_counter() - t0) * 1000)
            _log(
                on_log,
                "info",
                "transcribe_end",
                unit=unit,
                candidate_id=candidate.get("id"),
                track=track,
                audio_sec=round(cand_dur, 3),
                elapsed_ms=elapsed_ms,
                segment_count=len(segments),
                realtime_factor=(
                    round(cand_dur / (elapsed_ms / 1000.0), 3) if elapsed_ms > 0 else None
                ),
            )
            for segment in segments:
                transcripts.append(
                    {
                        "track": int(track),
                        "label": track_label,
                        "start_sec": round(cand_start + float(segment["start_sec"]), 3),
                        "end_sec": round(cand_start + float(segment["end_sec"]), 3),
                        "text": segment["text"],
                    }
                )
        transcripts.sort(key=lambda item: float(item["start_sec"]))
        if crosstalk_enabled and len(selected_tracks) >= 2:
            transcripts = filter_crosstalk_transcripts(
                transcripts,
                track_metrics,
                min_overlap_sec=crosstalk_min_overlap,
                min_db_gap=crosstalk_min_db_gap,
                mode=crosstalk_mode,
            )
        next_candidate = dict(candidate)
        next_candidate["transcripts"] = transcripts
        enriched.append(next_candidate)
        _report(
            on_progress,
            phase="whisper",
            current=unit,
            total=whisper_total,
            pct=int(25 + 70 * unit / whisper_total),
            detail=f"{candidate.get('id') or index} 完了",
            **whisper_meta_progress,
        )

    _report(on_progress, phase="scoring", current=1, total=1, pct=96)
    scored = score_candidates(
        enriched, settings, track_metrics=track_metrics, track_wavs=track_wavs
    )
    _log(
        on_log,
        "info",
        "analyze_done",
        candidate_count=len(scored),
        whisper_device=whisper_meta.get("device"),
        whisper_compute_type=whisper_meta.get("compute_type"),
    )
    return {
        "candidates": scored,
        "duration_sec": duration_sec,
        "whisper_backend": whisper_meta.get("backend") or type(backend).__name__,
        "whisper_stub_reason": whisper_meta.get("stub_reason"),
        "whisper_device": whisper_meta.get("device"),
        "whisper_compute_type": whisper_meta.get("compute_type"),
        "whisper_device_fallback": bool(whisper_meta.get("device_fallback")),
        "whisper_cuda_runtime": whisper_meta.get("cuda_runtime"),
        "whisper_device_fallback_reason": whisper_meta.get("device_fallback_reason"),
    }


def transcribe_full_job(
    payload: Mapping[str, Any],
    on_progress: ProgressCallback | None = None,
    on_log: LogCallback | None = None,
) -> dict[str, Any]:
    """Full-length Whisper over analysis tracks (F25). Reuses track_*.wav when present."""
    try:
        return _transcribe_full_job_impl(payload, on_progress=on_progress, on_log=on_log)
    finally:
        released = release_compute_resources()
        _log(
            on_log,
            "info",
            "release_compute_resources",
            gc=released.get("gc"),
            cuda_empty_cache=released.get("cuda_empty_cache"),
        )


def _transcribe_full_job_impl(
    payload: Mapping[str, Any],
    on_progress: ProgressCallback | None = None,
    on_log: LogCallback | None = None,
) -> dict[str, Any]:
    source = payload["source"]
    settings = payload["settings_snapshot"]
    media = payload.get("media") or {}
    ffmpeg_path = payload["ffmpeg_path"]
    cache_dir = Path(payload["cache_dir"])
    cache_dir.mkdir(parents=True, exist_ok=True)

    selected_tracks = [int(track) for track in settings["analysis_audio_tracks"]]
    audio_streams = media.get("audio_streams") or []
    available_count = len(audio_streams) if audio_streams else int(
        media.get("audio_stream_count") or 0
    )
    if available_count == 0:
        available_count = max(selected_tracks) if selected_tracks else 0

    validate_tracks(
        available_count,
        selected_tracks,
        settings.get("expected_audio_track_count"),
    )

    duration_sec = float(media.get("duration_sec") or 0.0)
    whisper_settings = settings.get("whisper") or {}
    labels = settings.get("track_labels") or {}
    crosstalk_enabled = settings.get("crosstalk_filter_enabled", True) is not False
    crosstalk_min_overlap = float(settings.get("crosstalk_min_overlap_sec") or 0.15)
    crosstalk_mode = str(settings.get("crosstalk_mode") or "strict")
    crosstalk_min_db_gap = resolve_crosstalk_db_gap(
        crosstalk_mode,
        settings.get("crosstalk_min_db_gap"),
    )

    _log(
        on_log,
        "info",
        "transcribe_full_start",
        duration_sec=duration_sec,
        tracks=selected_tracks,
        whisper_model=str(whisper_settings.get("model") or ""),
        crosstalk_mode=crosstalk_mode,
        crosstalk_min_db_gap=crosstalk_min_db_gap,
    )

    track_total = max(1, len(selected_tracks))
    track_wavs: dict[int, str] = {}
    track_metrics: dict[int, list[dict[str, float]]] = {}

    for index, track in enumerate(selected_tracks, start=1):
        wav_path = str(cache_dir / f"track_{track}.wav")
        reuse = Path(wav_path).is_file()
        if reuse and duration_sec > 0:
            cached_dur = wav_duration_sec(wav_path)
            # キャッシュが短すぎ／長すぎるときは再抽出（解析中断の残骸など）
            if cached_dur <= 0 or abs(cached_dur - duration_sec) > max(2.0, duration_sec * 0.02):
                _log(
                    on_log,
                    "warn",
                    "transcribe_full_wav_stale",
                    track=track,
                    cached_sec=round(cached_dur, 3),
                    media_sec=round(duration_sec, 3),
                )
                reuse = False
        if not reuse:
            _report(
                on_progress,
                phase="extract",
                current=index,
                total=track_total,
                pct=int(5 + 15 * (index - 1) / track_total),
                detail=f"トラック{track} 抽出",
            )
            extract_audio_track(
                ffmpeg_path=ffmpeg_path,
                source_path=source["path"],
                track_index_1based=track,
                output_wav=wav_path,
            )
        track_wavs[track] = wav_path
        wav_sec = wav_duration_sec(wav_path)
        _log(
            on_log,
            "info",
            "transcribe_full_wav_ready",
            track=track,
            reused=reuse,
            wav_sec=round(wav_sec, 3) if wav_sec else None,
        )
        if crosstalk_enabled and len(selected_tracks) >= 2:
            _rate, metrics = wav_frame_metrics(wav_path)
            track_metrics[track] = metrics
            if duration_sec <= 0 and metrics:
                duration_sec = float(metrics[-1]["t"])

    backend, whisper_meta = create_whisper_backend(whisper_settings, on_log=on_log)
    base_opts = transcribe_options_from_settings(whisper_settings)
    # フル尺: 文脈連鎖オフ + 単語時刻 + 無音幻覚スキップ（設定で明示 False なら尊重）
    full_word_ts = whisper_settings.get("word_timestamps") is not False
    full_hallu = base_opts.get("hallucination_silence_threshold")
    if full_word_ts and full_hallu is None:
        full_hallu = 2.0
    base_opts = {
        **base_opts,
        "condition_on_previous_text": False,
        "word_timestamps": full_word_ts,
        "hallucination_silence_threshold": full_hallu if full_word_ts else None,
    }
    whisper_meta_progress = {
        "whisper_model": str(whisper_settings.get("model") or ""),
        "whisper_device": whisper_meta.get("device"),
        "whisper_compute_type": whisper_meta.get("compute_type"),
        "whisper_device_fallback": bool(whisper_meta.get("device_fallback")),
        "whisper_cuda_runtime": whisper_meta.get("cuda_runtime"),
        "whisper_device_fallback_reason": whisper_meta.get("device_fallback_reason"),
    }

    transcripts: list[dict[str, Any]] = []
    for index, track in enumerate(selected_tracks, start=1):
        track_label = labels.get(str(track)) or labels.get(track) or f"トラック{track}"
        track_opts = {
            **base_opts,
            "initial_prompt": resolve_prompt_for_track(track, settings, whisper_settings),
            **_haas_track_opts(track, settings, whisper_settings),
        }
        base_pct = 20 + int(70 * (index - 1) / track_total)

        def make_on_segment(track_index: int = index, base: int = base_pct):
            def _on_segment(end_sec: float) -> None:
                if duration_sec > 0:
                    frac = max(0.0, min(1.0, float(end_sec) / duration_sec))
                else:
                    frac = 0.0
                track_span = max(1, int(70 / track_total))
                pct = min(94, base + int(track_span * frac))
                _report(
                    on_progress,
                    phase="full_transcript",
                    current=track_index,
                    total=track_total,
                    pct=pct,
                    detail=f"{track_label} · {end_sec:.0f}s",
                    **whisper_meta_progress,
                )

            return _on_segment

        _report(
            on_progress,
            phase="full_transcript",
            current=index,
            total=track_total,
            pct=base_pct,
            detail=f"{track_label} 開始",
            **whisper_meta_progress,
        )
        _log(
            on_log,
            "info",
            "transcribe_full_track_start",
            track=track,
            audio_sec=round(duration_sec, 3) if duration_sec else None,
        )
        t0 = time.perf_counter()
        try:
            segments = backend.transcribe(
                track_wavs[track],
                on_segment=make_on_segment(),
                **track_opts,
            )
        except Exception as transcribe_error:  # noqa: BLE001
            using_cuda = str(whisper_meta.get("device") or "").lower().startswith("cuda")
            if using_cuda and is_cuda_library_error(transcribe_error):
                _log(
                    on_log,
                    "warn",
                    "cuda_inference_failed_fallback_cpu",
                    error=str(transcribe_error),
                    track=track,
                )
                cpu_settings = {
                    **dict(whisper_settings),
                    "device": "cpu",
                    "compute_type": "int8",
                }
                backend, whisper_meta = create_whisper_backend(cpu_settings, on_log=on_log)
                whisper_meta["device_fallback"] = True
                whisper_meta["device_fallback_reason"] = str(transcribe_error)
                whisper_meta_progress = {
                    "whisper_model": str(whisper_settings.get("model") or ""),
                    "whisper_device": whisper_meta.get("device"),
                    "whisper_compute_type": whisper_meta.get("compute_type"),
                    "whisper_device_fallback": True,
                    "whisper_cuda_runtime": whisper_meta.get("cuda_runtime"),
                    "whisper_device_fallback_reason": str(transcribe_error),
                }
                segments = backend.transcribe(
                    track_wavs[track],
                    on_segment=make_on_segment(),
                    **track_opts,
                )
            else:
                raise
        elapsed_ms = int((time.perf_counter() - t0) * 1000)
        _log(
            on_log,
            "info",
            "transcribe_full_track_end",
            track=track,
            elapsed_ms=elapsed_ms,
            segment_count=len(segments),
            first_sec=round(float(segments[0]["start_sec"]), 3) if segments else None,
            last_sec=round(float(segments[-1]["end_sec"]), 3) if segments else None,
            wav_sec=round(wav_duration_sec(track_wavs[track]), 3),
        )
        for segment in segments:
            transcripts.append(
                {
                    "track": int(track),
                    "label": track_label,
                    "start_sec": round(float(segment["start_sec"]), 3),
                    "end_sec": round(float(segment["end_sec"]), 3),
                    "text": segment["text"],
                }
            )

    transcripts.sort(key=lambda item: (float(item["start_sec"]), int(item["track"])))
    if crosstalk_enabled and len(selected_tracks) >= 2 and track_metrics:
        transcripts = filter_crosstalk_transcripts(
            transcripts,
            track_metrics,
            min_overlap_sec=crosstalk_min_overlap,
            min_db_gap=crosstalk_min_db_gap,
            mode=crosstalk_mode,
        )

    _report(
        on_progress,
        phase="full_transcript",
        current=track_total,
        total=track_total,
        pct=96,
        detail="完了",
        **whisper_meta_progress,
    )
    _log(
        on_log,
        "info",
        "transcribe_full_done",
        transcript_count=len(transcripts),
        whisper_device=whisper_meta.get("device"),
    )
    return {
        "transcripts": transcripts,
        "duration_sec": duration_sec,
        "whisper_backend": whisper_meta.get("backend") or type(backend).__name__,
        "whisper_stub_reason": whisper_meta.get("stub_reason"),
        "whisper_device": whisper_meta.get("device"),
        "whisper_compute_type": whisper_meta.get("compute_type"),
        "whisper_device_fallback": bool(whisper_meta.get("device_fallback")),
        "whisper_cuda_runtime": whisper_meta.get("cuda_runtime"),
        "whisper_device_fallback_reason": whisper_meta.get("device_fallback_reason"),
    }
