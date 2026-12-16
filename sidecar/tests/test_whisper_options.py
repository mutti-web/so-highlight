"""Tests for whisper transcribe option building."""

from so_highlight_sidecar.whisper_runner import (
    build_transcribe_kwargs,
    transcribe_options_from_settings,
)


def test_build_transcribe_kwargs_includes_vad_and_prompt():
    kwargs = build_transcribe_kwargs(
        "ja",
        vad_filter=True,
        vad_threshold=0.4,
        initial_prompt="  ゲーム実況  ",
        condition_on_previous_text=False,
        word_timestamps=True,
        hallucination_silence_threshold=2.0,
    )
    assert kwargs["language"] == "ja"
    assert kwargs["vad_filter"] is True
    assert kwargs["vad_parameters"] == {"threshold": 0.4}
    assert kwargs["initial_prompt"] == "ゲーム実況"
    assert kwargs["condition_on_previous_text"] is False
    assert kwargs["word_timestamps"] is True
    assert kwargs["hallucination_silence_threshold"] == 2.0


def test_build_transcribe_kwargs_skips_empty_prompt_and_vad_off():
    kwargs = build_transcribe_kwargs("ja", vad_filter=False, initial_prompt="  ")
    assert kwargs["vad_filter"] is False
    assert "vad_parameters" not in kwargs
    assert "initial_prompt" not in kwargs
    assert kwargs["condition_on_previous_text"] is True
    assert kwargs["word_timestamps"] is False
    assert "hallucination_silence_threshold" not in kwargs


def test_transcribe_options_from_settings_for_backend():
    opts = transcribe_options_from_settings(
        {
            "language": "ja",
            "vad_filter": True,
            "vad_threshold": 0.6,
            "initial_prompt": "あ",
        }
    )
    assert opts == {
        "language": "ja",
        "vad_filter": True,
        "vad_threshold": 0.6,
        "initial_prompt": "あ",
        "condition_on_previous_text": True,
        "word_timestamps": False,
        "hallucination_silence_threshold": None,
        "compression_ratio_threshold": None,
        "no_speech_threshold": None,
        "log_prob_threshold": None,
    }
    assert "vad_parameters" not in opts


def test_transcribe_options_from_settings_respects_condition_flag():
    opts = transcribe_options_from_settings({"condition_on_previous_text": False})
    assert opts["condition_on_previous_text"] is False


def test_transcribe_options_word_timestamps_default_hallu():
    opts = transcribe_options_from_settings({"word_timestamps": True})
    assert opts["word_timestamps"] is True
    assert opts["hallucination_silence_threshold"] == 2.0


def test_segment_time_bounds_prefers_words():
    from types import SimpleNamespace

    from so_highlight_sidecar.whisper_runner import segment_time_bounds

    segment = SimpleNamespace(
        start=1.0,
        end=5.0,
        words=[
            SimpleNamespace(start=1.2, end=1.5),
            SimpleNamespace(start=1.6, end=2.1),
        ],
    )
    assert segment_time_bounds(segment) == (1.2, 2.1)


def test_resolve_prompt_for_track_prefers_track_then_shared():
    from so_highlight_sidecar.whisper_runner import resolve_prompt_for_track

    settings = {
        "track_initial_prompts": {"2": "配信者"},
        "whisper": {"initial_prompt": "共通"},
    }
    assert resolve_prompt_for_track(2, settings) == "配信者"
    assert resolve_prompt_for_track(3, settings) == "共通"


def test_resolve_device_auto_cpu_when_no_cuda(monkeypatch):
    from so_highlight_sidecar import whisper_runner

    monkeypatch.setattr(
        whisper_runner,
        "cuda_runtime_detail",
        lambda: {
            "ok": False,
            "cuda_device_count": 0,
            "supported_compute_types": [],
            "message": "CUDA デバイスなし",
        },
    )
    device, compute, fallback = whisper_runner.resolve_device_and_compute({"device": "auto"})
    assert device == "cpu"
    assert compute == "int8"
    assert fallback is False

    device, compute, fallback = whisper_runner.resolve_device_and_compute({"device": "cuda"})
    assert device == "cpu"
    assert compute == "int8"
    assert fallback is True


def test_resolve_device_falls_back_when_compute_types_empty(monkeypatch):
    from so_highlight_sidecar import whisper_runner

    monkeypatch.setattr(
        whisper_runner,
        "cuda_runtime_detail",
        lambda: {
            "ok": False,
            "cuda_device_count": 1,
            "supported_compute_types": [],
            "message": "compute_types empty",
        },
    )
    device, compute, fallback = whisper_runner.resolve_device_and_compute({"device": "auto"})
    assert device == "cpu"
    assert fallback is True


def test_resolve_device_falls_back_when_cublas_missing(monkeypatch):
    from so_highlight_sidecar import whisper_runner

    monkeypatch.setattr(
        whisper_runner,
        "cuda_runtime_detail",
        lambda: {
            "ok": False,
            "cuda_device_count": 1,
            "supported_compute_types": ["float16"],
            "cublas_ok": False,
            "message": "cublas missing",
        },
    )
    device, compute, fallback = whisper_runner.resolve_device_and_compute({"device": "auto"})
    assert device == "cpu"
    assert fallback is True


def test_is_cuda_library_error_detects_cublas():
    from so_highlight_sidecar.whisper_runner import is_cuda_library_error

    assert is_cuda_library_error("Library cublas64_12.dll is not found or cannot be loaded")
    assert not is_cuda_library_error("file not found: audio.wav")
