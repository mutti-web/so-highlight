"""Audio metrics and highlight candidate generation."""

from __future__ import annotations

import math
import wave
from array import array
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from .lexicon import lexicon_score, normalize_reaction_words
from .dsp import dsp_score_for_candidate


def pcm16_to_dbfs(samples: Sequence[int]) -> float:
    if not samples:
        return -100.0
    total = 0.0
    for sample in samples:
        total += float(sample) * float(sample)
    rms = math.sqrt(total / len(samples))
    if rms <= 1e-9:
        return -100.0
    return 20.0 * math.log10(rms / 32768.0)


def load_wav_mono_pcm16(path: str) -> tuple[int, array]:
    with wave.open(path, "rb") as handle:
        if handle.getsampwidth() != 2:
            raise ValueError("Only 16-bit PCM WAV is supported")
        channels = handle.getnchannels()
        rate = handle.getframerate()
        frames = handle.readframes(handle.getnframes())

    raw = array("h")
    raw.frombytes(frames)
    if channels == 1:
        return rate, raw

    mono = array("h")
    for index in range(0, len(raw), channels):
        chunk = raw[index : index + channels]
        mono.append(int(sum(chunk) / len(chunk)))
    return rate, mono


def _mono_window_from_frames(frames: bytes, channels: int) -> array:
    raw = array("h")
    raw.frombytes(frames)
    if channels == 1:
        return raw
    mono = array("h")
    for index in range(0, len(raw), channels):
        chunk = raw[index : index + channels]
        if not chunk:
            continue
        mono.append(int(sum(chunk) / len(chunk)))
    return mono


def frame_metrics(
    samples: Sequence[int],
    sample_rate: int,
    hop_sec: float = 0.05,
) -> list[dict[str, float]]:
    hop = max(1, int(sample_rate * hop_sec))
    metrics: list[dict[str, float]] = []
    for start in range(0, len(samples), hop):
        window = samples[start : start + hop]
        if not window:
            continue
        metrics.append(
            {
                "t": start / sample_rate,
                "dbfs": pcm16_to_dbfs(window),
            }
        )
    return metrics


def wav_frame_metrics(path: str, hop_sec: float = 0.05) -> tuple[int, list[dict[str, float]]]:
    """Compute frame metrics by streaming the WAV (avoids loading whole file into RAM)."""
    with wave.open(path, "rb") as handle:
        if handle.getsampwidth() != 2:
            raise ValueError("Only 16-bit PCM WAV is supported")
        channels = handle.getnchannels()
        rate = handle.getframerate()
        hop = max(1, int(rate * hop_sec))
        metrics: list[dict[str, float]] = []
        sample_index = 0
        while True:
            frames = handle.readframes(hop)
            if not frames:
                break
            window = _mono_window_from_frames(frames, channels)
            if not window:
                break
            metrics.append(
                {
                    "t": sample_index / rate,
                    "dbfs": pcm16_to_dbfs(window),
                }
            )
            sample_index += len(window)
        return rate, metrics


def limit_candidates_by_volume(
    candidates: Sequence[Mapping[str, Any]],
    limit: int,
) -> list[dict[str, Any]]:
    """Keep top-N by volume peak before expensive Whisper work."""
    ranked = sorted(
        (dict(candidate) for candidate in candidates),
        key=lambda item: float(item.get("volume_peak_dbfs", -100.0)),
        reverse=True,
    )
    limited = ranked[: max(0, int(limit))]
    for index, candidate in enumerate(limited, start=1):
        candidate["id"] = f"c{index:02d}"
        candidate["selected"] = True
    return limited


def loud_intervals(
    metrics: Sequence[Mapping[str, float]],
    volume_threshold_dbfs: float,
) -> list[tuple[float, float]]:
    intervals: list[tuple[float, float]] = []
    start: float | None = None
    last_t = 0.0
    for point in metrics:
        t = float(point["t"])
        last_t = t
        loud = float(point["dbfs"]) >= volume_threshold_dbfs
        if loud and start is None:
            start = t
        elif not loud and start is not None:
            intervals.append((start, t))
            start = None
    if start is not None:
        intervals.append((start, last_t))
    return intervals


def merge_intervals(
    intervals: Iterable[tuple[float, float]],
    merge_gap_sec: float,
) -> list[tuple[float, float]]:
    ordered = sorted(intervals, key=lambda item: item[0])
    if not ordered:
        return []
    merged = [ordered[0]]
    for start, end in ordered[1:]:
        prev_start, prev_end = merged[-1]
        if start <= prev_end + merge_gap_sec:
            merged[-1] = (prev_start, max(prev_end, end))
        else:
            merged.append((start, end))
    return merged


def expand_and_clamp(
    intervals: Sequence[tuple[float, float]],
    *,
    duration_sec: float,
    pad_before_sec: float,
    pad_after_sec: float,
    candidate_min_sec: float,
    candidate_max_sec: float,
) -> list[tuple[float, float]]:
    result: list[tuple[float, float]] = []
    for start, end in intervals:
        padded_start = max(0.0, start - pad_before_sec)
        padded_end = min(duration_sec, end + pad_after_sec)
        length = padded_end - padded_start
        if length < candidate_min_sec:
            center = (padded_start + padded_end) / 2.0
            padded_start = max(0.0, center - candidate_min_sec / 2.0)
            padded_end = min(duration_sec, padded_start + candidate_min_sec)
            padded_start = max(0.0, padded_end - candidate_min_sec)
            length = padded_end - padded_start
            if length < candidate_min_sec * 0.5:
                continue
        if length > candidate_max_sec:
            center = (padded_start + padded_end) / 2.0
            padded_start = max(0.0, center - candidate_max_sec / 2.0)
            padded_end = min(duration_sec, padded_start + candidate_max_sec)
        result.append((padded_start, padded_end))
    return merge_intervals(result, 0.0)


def peak_in_range(
    metrics: Sequence[Mapping[str, float]],
    start: float,
    end: float,
) -> float:
    peaks = [float(point["dbfs"]) for point in metrics if start <= float(point["t"]) <= end]
    return max(peaks) if peaks else -100.0


def mean_in_range(
    metrics: Sequence[Mapping[str, float]],
    start: float,
    end: float,
) -> float:
    values = [float(point["dbfs"]) for point in metrics if start <= float(point["t"]) <= end]
    if not values:
        return -100.0
    return sum(values) / len(values)


def all_tracks_silent(
    track_metrics: Mapping[int, Sequence[Mapping[str, float]]],
    start: float,
    end: float,
    silence_threshold_dbfs: float,
    silence_min_duration_sec: float,
) -> bool:
    """True when every selected track is silent across the whole interval."""
    if end - start < silence_min_duration_sec:
        return False
    for metrics in track_metrics.values():
        values = [
            float(point["dbfs"])
            for point in metrics
            if start <= float(point["t"]) <= end
        ]
        if not values:
            continue
        if max(values) >= silence_threshold_dbfs:
            return False
    return True


def build_candidates_from_track_metrics(
    track_metrics: Mapping[int, Sequence[Mapping[str, float]]],
    settings: Mapping[str, Any],
    duration_sec: float,
) -> list[dict[str, Any]]:
    volume_threshold = float(settings["volume_threshold_dbfs"])
    silence_threshold = float(settings["silence_threshold_dbfs"])
    silence_min = float(settings["silence_min_duration_sec"])
    merge_gap = float(settings["merge_gap_sec"])

    raw_intervals: list[tuple[float, float]] = []
    for metrics in track_metrics.values():
        raw_intervals.extend(loud_intervals(metrics, volume_threshold))

    merged = merge_intervals(raw_intervals, merge_gap)
    filtered = [
        interval
        for interval in merged
        if not all_tracks_silent(
            track_metrics,
            interval[0],
            interval[1],
            silence_threshold,
            silence_min,
        )
    ]
    clamped = expand_and_clamp(
        filtered,
        duration_sec=duration_sec,
        pad_before_sec=float(settings["pad_before_sec"]),
        pad_after_sec=float(settings["pad_after_sec"]),
        candidate_min_sec=float(settings["candidate_min_sec"]),
        candidate_max_sec=float(settings["candidate_max_sec"]),
    )

    candidates: list[dict[str, Any]] = []
    for index, (start, end) in enumerate(clamped, start=1):
        peaks = [
            peak_in_range(metrics, start, end)
            for metrics in track_metrics.values()
        ]
        means = [
            mean_in_range(metrics, start, end)
            for metrics in track_metrics.values()
        ]
        volume_peak = max(peaks) if peaks else -100.0
        volume_mean = max(means) if means else -100.0
        candidates.append(
            {
                "id": f"c{index:02d}",
                "start_sec": round(start, 3),
                "end_sec": round(end, 3),
                "volume_peak_dbfs": round(volume_peak, 3),
                "volume_mean_dbfs": round(volume_mean, 3),
                "selected": True,
                "transcripts": [],
            }
        )
    return candidates


def max_dbfs_in_range(
    track_metrics: Mapping[int, Sequence[Mapping[str, float]]] | None,
    start: float,
    end: float,
    *,
    end_exclusive: bool = False,
) -> float:
    if not track_metrics or end <= start:
        return -100.0
    peaks: list[float] = []
    for metrics in track_metrics.values():
        if end_exclusive:
            values = [
                float(point["dbfs"])
                for point in metrics
                if start <= float(point["t"]) < end
            ]
            peaks.append(max(values) if values else -100.0)
        else:
            peaks.append(peak_in_range(metrics, start, end))
    return max(peaks) if peaks else -100.0


def gap_effect_score(
    candidate: Mapping[str, Any],
    track_metrics: Mapping[int, Sequence[Mapping[str, float]]] | None,
    settings: Mapping[str, Any],
) -> float:
    """Silence/low energy just before the clip, then a louder hit inside."""
    lookback = float(settings.get("score_gap_lookback_sec") or 1.5)
    silence_threshold = float(
        settings.get("silence_threshold_dbfs")
        if settings.get("silence_threshold_dbfs") is not None
        else -40.0
    )
    volume_threshold = float(
        settings.get("volume_threshold_dbfs")
        if settings.get("volume_threshold_dbfs") is not None
        else -20.0
    )
    start = float(candidate.get("start_sec") or 0.0)
    peak = float(candidate.get("volume_peak_dbfs", -100.0))
    pre_start = max(0.0, start - lookback)
    # 候補開始フレームは含めない（直前の静けさだけを見る）
    pre_peak = max_dbfs_in_range(
        track_metrics, pre_start, start, end_exclusive=True
    )

    if peak < volume_threshold:
        return 0.0
    # 直前が沈黙閾値以下、または明確な立ち上がり（12dB以上）
    if pre_peak <= silence_threshold and peak > silence_threshold + 6:
        return 1.0
    if peak - pre_peak >= 12.0:
        return 0.7
    if peak - pre_peak >= 8.0:
        return 0.4
    return 0.0


def score_candidates(
    candidates: Sequence[Mapping[str, Any]],
    settings: Mapping[str, Any],
    track_metrics: Mapping[int, Sequence[Mapping[str, float]]] | None = None,
    track_wavs: Mapping[int, str] | None = None,
) -> list[dict[str, Any]]:
    volume_weight = float(settings.get("score_volume_weight", 0.30))
    transcript_weight = float(settings.get("score_transcript_weight", 0.10))
    lexicon_weight = float(settings.get("score_lexicon_weight", 0.30))
    gap_weight = float(settings.get("score_gap_weight", 0.15))
    dsp_weight = float(settings.get("score_dsp_weight", 0.15))
    weight_sum = (
        volume_weight + transcript_weight + lexicon_weight + gap_weight + dsp_weight
    )
    if weight_sum <= 0:
        volume_weight, transcript_weight, lexicon_weight, gap_weight, dsp_weight = (
            0.30,
            0.10,
            0.30,
            0.15,
            0.15,
        )
        weight_sum = 1.0
    volume_weight /= weight_sum
    transcript_weight /= weight_sum
    lexicon_weight /= weight_sum
    gap_weight /= weight_sum
    dsp_weight /= weight_sum

    short_penalty = int(settings.get("transcript_short_penalty_chars", 8))
    display_limit = int(settings.get("candidate_display_limit", 20))
    auto_select_top_n = int(settings.get("auto_select_top_n", 10))
    reaction_words = normalize_reaction_words(settings.get("reaction_words"))

    scored: list[dict[str, Any]] = []
    for candidate in candidates:
        peak = float(candidate.get("volume_peak_dbfs", -100.0))
        # Map [-60, 0] dBFS roughly into [0, 1]
        volume_score = max(0.0, min(1.0, (peak + 60.0) / 60.0))
        texts = [
            str(item.get("text") or "")
            for item in candidate.get("transcripts") or []
        ]
        joined = "".join(texts).strip()
        if not joined:
            transcript_score = 0.0
        elif len(joined) < short_penalty:
            transcript_score = 0.25
        else:
            transcript_score = min(1.0, len(joined) / 40.0)

        lex = lexicon_score(joined, reaction_words)
        gap = gap_effect_score(candidate, track_metrics, settings)
        dsp = dsp_score_for_candidate(candidate, track_wavs)
        score = (
            volume_weight * volume_score
            + transcript_weight * transcript_score
            + lexicon_weight * lex
            + gap_weight * gap
            + dsp_weight * dsp
        )
        next_candidate = dict(candidate)
        next_candidate["score"] = round(score, 4)
        next_candidate["score_parts"] = {
            "volume": round(volume_score, 4),
            "transcript": round(transcript_score, 4),
            "lexicon": round(lex, 4),
            "gap": round(gap, 4),
            "dsp": round(dsp, 4),
        }
        scored.append(next_candidate)

    scored.sort(key=lambda item: float(item["score"]), reverse=True)
    limited = scored[:display_limit]
    for index, candidate in enumerate(limited, start=1):
        candidate["id"] = f"c{index:02d}"
        candidate["selected"] = index <= max(0, auto_select_top_n)
    return limited
