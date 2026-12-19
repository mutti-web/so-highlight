"""Tests for Haas helper utilities (no NeMo load)."""

from so_highlight_sidecar.haas_runner import (
    is_haas_model,
    parse_vocabulary_entries,
    phrases_to_segments,
    resolve_enrollment_for_track,
    resolve_haas_hf_id,
    resolve_haas_onnx_dir,
)


def test_is_haas_model():
    assert is_haas_model("haas-ja-v1.5")
    assert is_haas_model("third-intelligence/Haas-ja-v1.5")
    assert not is_haas_model("cohere-transcribe-2.0-nano")
    assert not is_haas_model("large-v3-turbo")


def test_resolve_haas_hf_id():
    assert resolve_haas_hf_id("haas-ja-v1.5") == "third-intelligence/Haas-ja-v1.5-ONNX"


def test_parse_vocabulary_default_names():
    words = parse_vocabulary_entries(
        [
            {"text": "話者甲", "readings": ["話者甲"]},
            {"text": "話者乙", "readings": ["話者乙", "otsu"]},
            {"text": "Apex", "readings": ["エイペックス", "えいっぺっくす"]},
        ]
    )
    assert words["話者甲"] == []  # same as written form dropped
    assert "otsu" in words["話者乙"]
    assert "エイペックス" in words["Apex"]


def test_parse_vocabulary_from_text():
    words = parse_vocabulary_entries("話者甲=話者甲\n話者乙=話者乙,otsu\n# comment\nFoo")
    assert "話者甲" in words
    assert "話者乙" in words
    assert words["Foo"] == []


def test_phrases_to_segments():
    class Phrase:
        def __init__(self, text, start, end):
            self.text = text
            self.start_seconds = start
            self.end_seconds = end

    segments = phrases_to_segments(
        [
            Phrase("あいう", 0.2, 1.1),
            Phrase("  ", 1.2, 1.5),
            Phrase("えお", 2.0, 2.8),
        ]
    )
    assert len(segments) == 2
    assert segments[0] == {"start_sec": 0.2, "end_sec": 1.1, "text": "あいう"}
    assert segments[1]["text"] == "えお"


def test_resolve_enrollment_for_track(tmp_path):
    wav = tmp_path / "enroll.wav"
    wav.write_bytes(b"RIFF")
    settings = {
        "track_haas_enrollments": {
            "2": {"wav_path": str(wav), "source_name": "enroll.wav"},
        }
    }
    found = resolve_enrollment_for_track(2, settings)
    assert found is not None
    assert found["wav_path"] == str(wav)
    assert resolve_enrollment_for_track(3, settings) is None


def test_resolve_enrollment_voiceprint_only():
    import numpy as np

    settings = {
        "track_haas_enrollments": {
            1: {"voiceprint": [0.6, 0.8]},
        }
    }
    found = resolve_enrollment_for_track(1, settings)
    assert found is not None
    assert found["voiceprint"] is not None
    assert abs(float(np.linalg.norm(found["voiceprint"])) - 1.0) < 1e-5


def test_resolve_haas_onnx_dir(tmp_path):
    from so_highlight_sidecar.haas_runner import resolve_haas_onnx_dir

    onnx = tmp_path / "Haas-ja-v1.5-int8"
    onnx.mkdir()
    (onnx / "config.json").write_text("{}", encoding="utf-8")
    assert resolve_haas_onnx_dir(tmp_path) == onnx
    assert resolve_haas_onnx_dir(onnx) == onnx
    assert resolve_haas_onnx_dir(tmp_path / "missing") is None


def test_create_backend_routes_haas_to_stub_when_forced(monkeypatch):
    import os

    from so_highlight_sidecar import whisper_runner

    monkeypatch.setenv("SO_HIGHLIGHT_WHISPER_STUB", "1")
    backend, meta = whisper_runner.create_whisper_backend(
        {"model": "haas-ja-v1.5", "device": "cpu"}
    )
    assert meta["backend"] == "StubWhisper"
    assert isinstance(backend, whisper_runner.StubWhisper)
    os.environ.pop("SO_HIGHLIGHT_WHISPER_STUB", None)
