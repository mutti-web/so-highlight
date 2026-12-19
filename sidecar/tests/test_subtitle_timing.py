"""Tests for shared subtitle timing helpers."""

from so_highlight_sidecar.subtitle_timing import normalize_timed_chunks, words_to_segments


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
    assert segments[0]["end_sec"] >= 0.4
    assert segments[1]["text"] == "う"
    assert segments[1]["start_sec"] == 2.0


def test_words_to_segments_breaks_on_punctuation():
    chunks = [
        {"text": "やっ", "timestamp": (0.0, 0.2)},
        {"text": "た。", "timestamp": (0.2, 0.4)},
        {"text": "次", "timestamp": (0.45, 0.6)},
    ]
    segments = words_to_segments(chunks, max_gap_sec=1.0, max_dur_sec=10.0)
    assert len(segments) == 2
    assert segments[0]["text"] == "やった。"
    assert segments[1]["text"] == "次"


def test_words_to_segments_respects_max_dur():
    chunks = [
        {"text": "あ", "timestamp": (0.0, 0.3)},
        {"text": "い", "timestamp": (0.3, 0.6)},
        {"text": "う", "timestamp": (0.6, 0.9)},
        {"text": "え", "timestamp": (0.9, 1.2)},
        {"text": "お", "timestamp": (1.2, 2.8)},
    ]
    segments = words_to_segments(chunks, max_gap_sec=1.0, max_dur_sec=2.0)
    assert len(segments) >= 2
    assert all(s["end_sec"] - s["start_sec"] <= 2.2 for s in segments)


def test_normalize_timed_chunks_fixes_rewind():
    chunks = [
        {"text": "あ", "timestamp": (0.0, 1.5)},
        {"text": "い", "timestamp": (0.5, 0.8)},  # 巻き戻り
    ]
    fixed = normalize_timed_chunks(chunks, min_dur_sec=0.1)
    assert fixed[1]["timestamp"][0] >= fixed[0]["timestamp"][1] - 0.05
