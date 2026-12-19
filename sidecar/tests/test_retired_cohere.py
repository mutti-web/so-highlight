"""Retired Cohere models must not load a backend."""


def test_create_backend_rejects_retired_cohere(monkeypatch):
    from so_highlight_sidecar import whisper_runner

    monkeypatch.delenv("SO_HIGHLIGHT_WHISPER_STUB", raising=False)
    backend, meta = whisper_runner.create_whisper_backend(
        {"model": "cohere-transcribe-2.0-nano", "device": "cpu"}
    )
    assert meta["backend"] == "StubWhisper"
    assert "Cohere" in (meta.get("stub_reason") or "")
    assert isinstance(backend, whisper_runner.StubWhisper)
