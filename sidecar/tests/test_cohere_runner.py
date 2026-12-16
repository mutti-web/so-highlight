"""Tests for Cohere Transcribe helper utilities."""

from so_highlight_sidecar.cohere_runner import (
    is_cohere_model,
    resolve_cohere_hf_id,
    words_to_segments,
)


def test_is_cohere_model():
    assert is_cohere_model("cohere-transcribe-2.0-nano")
    assert is_cohere_model("cohere-transcribe-2.0")
    assert not is_cohere_model("large-v3-turbo")
    assert not is_cohere_model("base")


def test_resolve_cohere_hf_id():
    assert resolve_cohere_hf_id("cohere-transcribe-2.0-nano") == (
        "CohereLabs/cohere-transcribe-2.0-nano"
    )


def test_words_to_segments_groups_by_gap():
    chunks = [
        {"text": "あ", "timestamp": (0.0, 0.2)},
        {"text": "い", "timestamp": (0.25, 0.4)},
        {"text": "う", "timestamp": (2.0, 2.3)},
    ]
    segments = words_to_segments(chunks, max_gap_sec=0.6, max_dur_sec=6.0)
    assert len(segments) == 2
    assert segments[0]["text"] == "あい"
    assert segments[0]["start_sec"] == 0.0
    assert segments[0]["end_sec"] == 0.4
    assert segments[1]["text"] == "う"
    assert segments[1]["start_sec"] == 2.0


def test_create_backend_routes_cohere_to_stub_when_forced(monkeypatch):
    import os

    from so_highlight_sidecar import whisper_runner

    monkeypatch.setenv("SO_HIGHLIGHT_WHISPER_STUB", "1")
    backend, meta = whisper_runner.create_whisper_backend(
        {"model": "cohere-transcribe-2.0-nano", "device": "cpu"}
    )
    assert meta["backend"] == "StubWhisper"
    assert isinstance(backend, whisper_runner.StubWhisper)
    os.environ.pop("SO_HIGHLIGHT_WHISPER_STUB", None)
