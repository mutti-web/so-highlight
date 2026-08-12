#!/usr/bin/env python3
"""短尺フル文字起こしの尺メトリクス計測ハーネス。

例:
  npm run bench:full-transcript
  npm run bench:full-transcript -- --model tiny --vad-filter 0
  npm run bench:full-transcript -- --source /path/to/clip.mkv --force-reextract
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import wave
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
SIDECAR = ROOT / "sidecar"
BENCH_DIR = ROOT / ".bench" / "full_transcript"
DEFAULT_DURATION = 60.0
# fixture: T1 @ 2s / 30s, T2 @ 15s / 45s（発話 ~3s 想定）
FIXTURE_EXPECTED_LAST = {1: 33.0, 2: 48.0}
FIXTURE_SPEECH_OFFSETS = {1: (2.0, 30.0), 2: (15.0, 45.0)}


def _ensure_path() -> None:
    if str(SIDECAR) not in sys.path:
        sys.path.insert(0, str(SIDECAR))


def resolve_ffmpeg() -> str:
    env = os.environ.get("SO_HIGHLIGHT_FFMPEG")
    if env and Path(env).is_file():
        return env
    bundled = ROOT / "resources" / "ffmpeg" / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
    if bundled.is_file():
        return str(bundled)
    which = shutil.which("ffmpeg")
    if which:
        return which
    raise SystemExit("ffmpeg が見つかりません（PATH / SO_HIGHLIGHT_FFMPEG / resources/ffmpeg）")


def resolve_ffprobe() -> str:
    env = os.environ.get("SO_HIGHLIGHT_FFPROBE")
    if env and Path(env).is_file():
        return env
    bundled = ROOT / "resources" / "ffmpeg" / ("ffprobe.exe" if os.name == "nt" else "ffprobe")
    if bundled.is_file():
        return str(bundled)
    which = shutil.which("ffprobe")
    if which:
        return which
    raise SystemExit("ffprobe が見つかりません")


def run_cmd(cmd: list[str], *, check: bool = True) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(
        cmd,
        check=False,
        capture_output=True,
        text=True,
    )
    if check and result.returncode != 0:
        err = (result.stderr or result.stdout or "").strip()
        raise RuntimeError(f"command failed ({result.returncode}): {' '.join(cmd)}\n{err}")
    return result


def wav_duration(path: Path) -> float:
    with wave.open(str(path), "rb") as handle:
        rate = handle.getframerate()
        if rate <= 0:
            return 0.0
        return float(handle.getnframes()) / float(rate)


def synthesize_speech_wav(out_wav: Path, text: str, ffmpeg: str) -> float:
    """macOS say → wav。失敗時は ffmpeg sine+ノイズ風の代替（Whisper 向けではない）。"""
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    say = shutil.which("say")
    if say:
        aiff = out_wav.with_suffix(".aiff")
        run_cmd([say, "-o", str(aiff), text])
        run_cmd(
            [
                ffmpeg,
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(aiff),
                "-ac",
                "1",
                "-ar",
                "16000",
                "-sample_fmt",
                "s16",
                str(out_wav),
            ]
        )
        aiff.unlink(missing_ok=True)
        dur = wav_duration(out_wav)
        if dur < 0.5 or out_wav.stat().st_size < 1000:
            raise RuntimeError(f"say 出力が短すぎます: {out_wav} ({dur:.3f}s)")
        return dur

    # フォールバック: トーン（ASR 精度は期待しない。尺抽出確認用）
    run_cmd(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=3:sample_rate=16000",
            "-af",
            "volume=0.8",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-sample_fmt",
            "s16",
            str(out_wav),
        ]
    )
    return wav_duration(out_wav)


def build_delayed_track(
    *,
    ffmpeg: str,
    speech_wav: Path,
    offsets_sec: tuple[float, float],
    duration_sec: float,
    out_wav: Path,
) -> None:
    delay0 = int(offsets_sec[0] * 1000)
    delay1 = int(offsets_sec[1] * 1000)
    # 同一発話を2箇所に置き、60s まで pad
    filter_complex = (
        f"[0:a]adelay={delay0}|{delay0},apad=whole_dur={duration_sec}[a0];"
        f"[0:a]adelay={delay1}|{delay1},apad=whole_dur={duration_sec}[a1];"
        f"[a0][a1]amix=inputs=2:duration=first:dropout_transition=0,"
        f"atrim=0:{duration_sec},asetpts=PTS-STARTPTS[out]"
    )
    run_cmd(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(speech_wav),
            "-filter_complex",
            filter_complex,
            "-map",
            "[out]",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-sample_fmt",
            "s16",
            str(out_wav),
        ]
    )


def build_fixture_mkv(
    *,
    ffmpeg: str,
    work_dir: Path,
    duration_sec: float = DEFAULT_DURATION,
) -> Path:
    work_dir.mkdir(parents=True, exist_ok=True)
    speech1 = work_dir / "speech_t1.wav"
    speech2 = work_dir / "speech_t2.wav"
    synthesize_speech_wav(speech1, "これはマイクいちのテスト発話です。時刻合わせ確認。", ffmpeg)
    synthesize_speech_wav(speech2, "こちらはマイクにのテスト発話です。尺ずれ検証。", ffmpeg)

    track1 = work_dir / "track1_mix.wav"
    track2 = work_dir / "track2_mix.wav"
    build_delayed_track(
        ffmpeg=ffmpeg,
        speech_wav=speech1,
        offsets_sec=FIXTURE_SPEECH_OFFSETS[1],
        duration_sec=duration_sec,
        out_wav=track1,
    )
    build_delayed_track(
        ffmpeg=ffmpeg,
        speech_wav=speech2,
        offsets_sec=FIXTURE_SPEECH_OFFSETS[2],
        duration_sec=duration_sec,
        out_wav=track2,
    )

    out_mkv = work_dir / "fixture_2ch_60s.mkv"
    run_cmd(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"color=c=black:s=320x240:r=1:d={duration_sec}",
            "-i",
            str(track1),
            "-i",
            str(track2),
            "-c:v",
            "libx264",
            "-tune",
            "stillimage",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "pcm_s16le",
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-map",
            "2:a:0",
            "-shortest",
            str(out_mkv),
        ]
    )
    return out_mkv


def probe_media(ffprobe: str, path: Path) -> dict[str, Any]:
    result = run_cmd(
        [
            ffprobe,
            "-v",
            "error",
            "-show_entries",
            "format=duration:stream=index,codec_type",
            "-of",
            "json",
            str(path),
        ]
    )
    data = json.loads(result.stdout or "{}")
    duration = float((data.get("format") or {}).get("duration") or 0.0)
    audio_streams = []
    for stream in data.get("streams") or []:
        if stream.get("codec_type") == "audio":
            audio_streams.append({"index": len(audio_streams) + 1})
    return {"duration_sec": duration, "audio_streams": audio_streams}


def write_srt(path: Path, cues: list[dict[str, Any]]) -> None:
    def ts(sec: float) -> str:
        ms = int(round(sec * 1000))
        h, rem = divmod(ms, 3_600_000)
        m, rem = divmod(rem, 60_000)
        s, milli = divmod(rem, 1000)
        return f"{h:02d}:{m:02d}:{s:02d},{milli:03d}"

    lines: list[str] = []
    for i, cue in enumerate(cues, start=1):
        lines.append(str(i))
        lines.append(f"{ts(float(cue['start_sec']))} --> {ts(float(cue['end_sec']))}")
        lines.append(str(cue.get("text") or ""))
        lines.append("")
    path.write_text("\n".join(lines), encoding="utf-8")


def evaluate_metrics(
    *,
    media_sec: float,
    per_track: dict[int, dict[str, Any]],
    expected_last: dict[int, float] | None,
    coverage_delta_max: float,
) -> tuple[bool, list[str]]:
    failures: list[str] = []
    tol = max(2.0, media_sec * 0.02)
    coverages: list[float] = []

    for track, row in sorted(per_track.items()):
        wav_sec = float(row["wav_sec"] or 0.0)
        last_sec = float(row["last_sec"] or 0.0)
        if abs(wav_sec - media_sec) > tol:
            failures.append(
                f"track{track}: wav_sec={wav_sec:.2f} vs media={media_sec:.2f} (tol={tol:.2f})"
            )
        if wav_sec > 0:
            coverages.append(last_sec / wav_sec)
        if expected_last and track in expected_last:
            need = 0.85 * float(expected_last[track])
            if last_sec < need:
                failures.append(
                    f"track{track}: last_sec={last_sec:.2f} < 0.85*expected({expected_last[track]:.1f})={need:.2f}"
                )

    if len(coverages) >= 2 and abs(coverages[0] - coverages[1]) > coverage_delta_max:
        failures.append(
            f"coverage delta={abs(coverages[0] - coverages[1]):.3f} > {coverage_delta_max}"
        )
    return not failures, failures


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Full transcript timing bench")
    parser.add_argument("--source", type=Path, help="実素材（複数音声トラック）")
    parser.add_argument("--out-dir", type=Path, default=BENCH_DIR)
    parser.add_argument("--model", default="tiny")
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--vad-filter", type=int, choices=(0, 1), default=1)
    parser.add_argument("--vad-threshold", type=float, default=0.5)
    parser.add_argument("--force-reextract", action="store_true")
    parser.add_argument(
        "--stub",
        action="store_true",
        help="SO_HIGHLIGHT_WHISPER_STUB=1（発話ゲートはスキップ）",
    )
    parser.add_argument("--coverage-delta-max", type=float, default=0.5)
    parser.add_argument(
        "--strict-source",
        action="store_true",
        help="--source でも coverage 差で FAIL（既定は警告のみ）",
    )
    parser.add_argument("--duration", type=float, default=DEFAULT_DURATION)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.stub:
        os.environ["SO_HIGHLIGHT_WHISPER_STUB"] = "1"
    else:
        os.environ.pop("SO_HIGHLIGHT_WHISPER_STUB", None)

    _ensure_path()
    from so_highlight_sidecar.media import wav_duration_sec
    from so_highlight_sidecar.pipeline import transcribe_full_job

    ffmpeg = resolve_ffmpeg()
    ffprobe = resolve_ffprobe()
    out_dir = args.out_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    cache_dir = out_dir / "cache"
    if args.force_reextract and cache_dir.exists():
        shutil.rmtree(cache_dir)
    cache_dir.mkdir(parents=True, exist_ok=True)

    expected_last: dict[int, float] | None
    if args.source:
        source_path = args.source.resolve()
        if not source_path.is_file():
            raise SystemExit(f"source が見つかりません: {source_path}")
        media = probe_media(ffprobe, source_path)
        expected_last = None
        fixture = False
    else:
        fixture_dir = out_dir / "fixture"
        source_path = build_fixture_mkv(
            ffmpeg=ffmpeg,
            work_dir=fixture_dir,
            duration_sec=float(args.duration),
        )
        media = probe_media(ffprobe, source_path)
        # 合成尺がずれても probe を正とする。期待最終発話は duration に合わせてスケールしない（固定タイムライン）
        expected_last = dict(FIXTURE_EXPECTED_LAST)
        fixture = True

    if not media.get("audio_streams"):
        raise SystemExit("音声トラックがありません")

    tracks = [int(s["index"]) for s in media["audio_streams"][:2]]
    if len(tracks) < 2 and fixture:
        raise SystemExit("fixture に音声2トラックが必要です")

    logs: list[dict[str, Any]] = []

    def on_log(level: str, event: str, **data: Any) -> None:
        logs.append({"level": level, "event": event, **data})

    payload = {
        "source": {"path": str(source_path)},
        "media": media,
        "settings_snapshot": {
            "analysis_audio_tracks": tracks,
            "expected_audio_track_count": len(tracks),
            "track_labels": {str(t): f"mic{t}" for t in tracks},
            "crosstalk_filter_enabled": False,
            "whisper": {
                "model": args.model,
                "language": "ja",
                "device": args.device,
                "vad_filter": bool(args.vad_filter),
                "vad_threshold": float(args.vad_threshold),
            },
        },
        "ffmpeg_path": ffmpeg,
        "cache_dir": str(cache_dir),
    }

    print(
        json.dumps(
            {
                "source": str(source_path),
                "media_sec": media.get("duration_sec"),
                "tracks": tracks,
                "model": args.model,
                "vad_filter": bool(args.vad_filter),
                "stub": bool(args.stub),
                "force_reextract": bool(args.force_reextract),
            },
            ensure_ascii=False,
        )
    )

    result = transcribe_full_job(payload, on_log=on_log)
    transcripts = result.get("transcripts") or []

    per_track: dict[int, dict[str, Any]] = {}
    for track in tracks:
        cues = [t for t in transcripts if int(t["track"]) == track]
        wav_path = cache_dir / f"track_{track}.wav"
        wav_sec = wav_duration_sec(str(wav_path)) if wav_path.is_file() else 0.0
        first_sec = float(cues[0]["start_sec"]) if cues else None
        last_sec = float(cues[-1]["end_sec"]) if cues else None
        coverage = (last_sec / wav_sec) if cues and wav_sec > 0 else 0.0
        per_track[track] = {
            "wav_sec": round(wav_sec, 3),
            "first_sec": None if first_sec is None else round(first_sec, 3),
            "last_sec": None if last_sec is None else round(last_sec, 3),
            "segment_count": len(cues),
            "coverage": round(coverage, 3),
        }
        write_srt(out_dir / f"source_full_mic{track}.srt", cues)

    interesting = [
        row
        for row in logs
        if row.get("event")
        in {
            "transcribe_full_wav_stale",
            "transcribe_full_wav_ready",
            "transcribe_full_track_end",
            "transcribe_full_start",
            "transcribe_full_done",
        }
    ]

    media_sec = float(media.get("duration_sec") or 0.0)
    use_expected = expected_last if (fixture and not args.stub) else None
    ok, failures = evaluate_metrics(
        media_sec=media_sec,
        per_track=per_track,
        expected_last=use_expected,
        coverage_delta_max=float(args.coverage_delta_max),
    )

    # stub / 実素材: WAV 尺だけ必須。coverage 差は実素材で --strict-source のときのみ FAIL
    if args.stub:
        wav_failures = [f for f in failures if "wav_sec=" in f]
        ok = not wav_failures
        failures = wav_failures
    elif not fixture and not args.strict_source:
        hard = [f for f in failures if "wav_sec=" in f]
        soft = [f for f in failures if f not in hard]
        ok = not hard
        failures = hard
        if soft:
            print("WARN:", "; ".join(soft))

    summary = {
        "ok": ok,
        "backend": result.get("whisper_backend") or result.get("backend"),
        "device": result.get("whisper_device"),
        "per_track": per_track,
        "failures": failures,
        "log_events": interesting,
        "srt_dir": str(out_dir),
    }
    summary_path = out_dir / "bench_summary.json"
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    print(f"wrote {summary_path}")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
