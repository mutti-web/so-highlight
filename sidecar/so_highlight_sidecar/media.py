"""Media helpers for the analysis sidecar."""

from __future__ import annotations

import subprocess
from pathlib import Path


def extract_audio_track(
    *,
    ffmpeg_path: str,
    source_path: str,
    track_index_1based: int,
    output_wav: str,
) -> None:
    """Extract one audio track as mono 16-bit PCM WAV."""
    Path(output_wav).parent.mkdir(parents=True, exist_ok=True)
    map_index = max(0, int(track_index_1based) - 1)
    command = [
        ffmpeg_path,
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        source_path,
        "-map",
        f"0:a:{map_index}",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-sample_fmt",
        "s16",
        output_wav,
    ]
    completed = subprocess.run(
        command,
        check=False,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if completed.returncode != 0:
        raise RuntimeError(
            (completed.stderr or "").strip()
            or f"ffmpeg failed extracting track {track_index_1based}"
        )


def cut_audio_segment(
    *,
    ffmpeg_path: str,
    source_wav: str,
    start_sec: float,
    end_sec: float,
    output_wav: str,
) -> None:
    Path(output_wav).parent.mkdir(parents=True, exist_ok=True)
    duration = max(0.05, float(end_sec) - float(start_sec))
    command = [
        ffmpeg_path,
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-ss",
        f"{start_sec:.3f}",
        "-t",
        f"{duration:.3f}",
        "-i",
        source_wav,
        "-ac",
        "1",
        "-ar",
        "16000",
        "-sample_fmt",
        "s16",
        output_wav,
    ]
    completed = subprocess.run(
        command,
        check=False,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if completed.returncode != 0:
        raise RuntimeError(
            (completed.stderr or "").strip() or "ffmpeg failed cutting audio segment"
        )
