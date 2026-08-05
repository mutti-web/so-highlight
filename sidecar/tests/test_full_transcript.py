"""Tests for full-length transcript pipeline (F25)."""

from __future__ import annotations

from pathlib import Path

from so_highlight_sidecar.pipeline import transcribe_full_job


class _FakeBackend:
    def __init__(self, by_track: dict[int, list[dict]] | None = None):
        self.by_track = by_track or {}
        self.calls: list[str] = []

    def transcribe(
        self,
        wav_path: str,
        language: str = "ja",
        *,
        vad_filter: bool = True,
        vad_threshold: float = 0.5,
        initial_prompt: str | None = None,
        on_segment=None,
    ):
        del language, vad_filter, vad_threshold, initial_prompt
        self.calls.append(wav_path)
        name = Path(wav_path).name
        track = int(name.replace("track_", "").replace(".wav", ""))
        segments = self.by_track.get(
            track,
            [
                {
                    "start_sec": float(track),
                    "end_sec": float(track) + 1.0,
                    "text": f"line-{track}",
                }
            ],
        )
        if on_segment is not None and segments:
            on_segment(float(segments[-1]["end_sec"]))
        return list(segments)


def _payload(cache_dir: Path, **overrides):
    base = {
        "source": {"path": "/tmp/source.mkv"},
        "media": {
            "duration_sec": 30.0,
            "audio_streams": [{"index": 1}, {"index": 2}],
        },
        "settings_snapshot": {
            "analysis_audio_tracks": [1, 2],
            "expected_audio_track_count": 2,
            "track_labels": {"1": "マイク1", "2": "マイク2"},
            "crosstalk_filter_enabled": False,
            "whisper": {"model": "base", "language": "ja", "device": "cpu"},
        },
        "ffmpeg_path": "/fake/ffmpeg",
        "cache_dir": str(cache_dir),
    }
    base.update(overrides)
    return base


def test_transcribe_full_reuses_cached_wav(tmp_path, monkeypatch):
    cache = tmp_path / "cache"
    cache.mkdir()
    for track in (1, 2):
        (cache / f"track_{track}.wav").write_bytes(b"RIFF")

    backend = _FakeBackend()
    monkeypatch.setattr(
        "so_highlight_sidecar.pipeline.create_whisper_backend",
        lambda settings, on_log=None: (
            backend,
            {"backend": "fake", "device": "cpu", "compute_type": "int8"},
        ),
    )

    def boom(*_args, **_kwargs):
        raise AssertionError("extract_audio_track should not run when WAV exists")

    monkeypatch.setattr("so_highlight_sidecar.pipeline.extract_audio_track", boom)

    progress = []
    result = transcribe_full_job(
        _payload(cache),
        on_progress=lambda p: progress.append(dict(p)),
    )

    assert len(backend.calls) == 2
    assert len(result["transcripts"]) == 2
    texts = {item["text"] for item in result["transcripts"]}
    assert texts == {"line-1", "line-2"}
    assert result["transcripts"][0]["start_sec"] <= result["transcripts"][1]["start_sec"]
    labels = {item["label"] for item in result["transcripts"]}
    assert "マイク1" in labels
    assert "マイク2" in labels
    assert any(item.get("phase") == "full_transcript" for item in progress)
    assert result["whisper_device"] == "cpu"


def test_transcribe_full_applies_crosstalk(tmp_path, monkeypatch):
    cache = tmp_path / "cache"
    cache.mkdir()
    for track in (1, 2):
        (cache / f"track_{track}.wav").write_bytes(b"RIFF")

    backend = _FakeBackend(
        {
            1: [{"start_sec": 1.0, "end_sec": 2.0, "text": "loud"}],
            2: [{"start_sec": 1.1, "end_sec": 1.9, "text": "quiet leak"}],
        }
    )
    monkeypatch.setattr(
        "so_highlight_sidecar.pipeline.create_whisper_backend",
        lambda settings, on_log=None: (
            backend,
            {"backend": "fake", "device": "cpu"},
        ),
    )
    monkeypatch.setattr(
        "so_highlight_sidecar.pipeline.extract_audio_track",
        lambda **_kwargs: (_ for _ in ()).throw(AssertionError("no extract")),
    )

    def metrics_for(path: str):
        track = 1 if "track_1" in path else 2
        level = -10.0 if track == 1 else -40.0
        return 16000, [{"t": t / 10.0, "dbfs": level} for t in range(0, 31)]

    monkeypatch.setattr(
        "so_highlight_sidecar.pipeline.wav_frame_metrics",
        metrics_for,
    )

    payload = _payload(cache)
    payload["settings_snapshot"]["crosstalk_filter_enabled"] = True
    result = transcribe_full_job(payload)
    assert len(result["transcripts"]) == 1
    assert result["transcripts"][0]["text"] == "loud"
    assert result["transcripts"][0]["track"] == 1
