"""Tests for crosstalk filter."""

from so_highlight_sidecar.crosstalk import (
    filter_crosstalk_transcripts,
    overlap_sec,
    resolve_crosstalk_db_gap,
)


def test_overlap_sec():
    assert overlap_sec(0.0, 1.0, 0.5, 1.5) == 0.5
    assert overlap_sec(0.0, 1.0, 2.0, 3.0) == 0.0


def _metrics(track_level: float):
    # dense enough for mean_in_range over [1, 2]
    return [{"t": t / 10.0, "dbfs": track_level} for t in range(0, 31)]


def test_resolve_crosstalk_db_gap():
    assert resolve_crosstalk_db_gap("strict", 8.0) == 0.0
    assert resolve_crosstalk_db_gap("loose", 8.0) == 8.0
    assert resolve_crosstalk_db_gap("loose", None) == 8.0


def test_filter_drops_quieter_overlapping_segment():
    transcripts = [
        {"track": 2, "label": "A", "start_sec": 1.0, "end_sec": 2.0, "text": "やばい"},
        {"track": 3, "label": "B", "start_sec": 1.1, "end_sec": 1.9, "text": "やばい漏れ"},
    ]
    track_metrics = {
        2: _metrics(-10.0),
        3: _metrics(-35.0),
    }
    kept = filter_crosstalk_transcripts(transcripts, track_metrics, min_overlap_sec=0.15)
    assert len(kept) == 1
    assert kept[0]["track"] == 2
    assert kept[0]["text"] == "やばい"


def test_filter_keeps_non_overlapping():
    transcripts = [
        {"track": 2, "label": "A", "start_sec": 1.0, "end_sec": 1.5, "text": "あ"},
        {"track": 3, "label": "B", "start_sec": 2.0, "end_sec": 2.5, "text": "い"},
    ]
    track_metrics = {
        2: _metrics(-10.0),
        3: _metrics(-10.0),
    }
    kept = filter_crosstalk_transcripts(transcripts, track_metrics, min_overlap_sec=0.15)
    assert len(kept) == 2


def test_filter_keeps_close_levels_as_simultaneous_speech():
    """loose: 同時発話は数 dB 差でも両方残す。"""
    transcripts = [
        {"track": 2, "label": "A", "start_sec": 1.0, "end_sec": 2.0, "text": "本声"},
        {"track": 3, "label": "B", "start_sec": 1.1, "end_sec": 1.9, "text": "相槌"},
    ]
    track_metrics = {
        2: _metrics(-10.0),
        3: _metrics(-14.0),  # 4dB 差 < 既定 8dB
    }
    kept = filter_crosstalk_transcripts(
        transcripts,
        track_metrics,
        min_overlap_sec=0.15,
        min_db_gap=8.0,
        mode="loose",
    )
    assert len(kept) == 2


def test_filter_strict_keeps_only_louder_on_small_gap():
    """strict: 小さな差でも大きい方だけ残す。"""
    transcripts = [
        {"track": 2, "label": "A", "start_sec": 1.0, "end_sec": 2.0, "text": "本声"},
        {"track": 3, "label": "B", "start_sec": 1.1, "end_sec": 1.9, "text": "漏れ"},
    ]
    track_metrics = {
        2: _metrics(-10.0),
        3: _metrics(-14.0),
    }
    kept = filter_crosstalk_transcripts(
        transcripts,
        track_metrics,
        min_overlap_sec=0.15,
        mode="strict",
    )
    assert len(kept) == 1
    assert kept[0]["text"] == "本声"


def test_filter_strict_keeps_both_when_equal():
    transcripts = [
        {"track": 2, "label": "A", "start_sec": 1.0, "end_sec": 2.0, "text": "同じ1"},
        {"track": 3, "label": "B", "start_sec": 1.1, "end_sec": 1.9, "text": "同じ2"},
    ]
    track_metrics = {
        2: _metrics(-12.0),
        3: _metrics(-12.0),
    }
    kept = filter_crosstalk_transcripts(
        transcripts, track_metrics, min_overlap_sec=0.15, mode="strict"
    )
    assert len(kept) == 2


def test_filter_drops_when_db_gap_is_large():
    transcripts = [
        {"track": 2, "label": "A", "start_sec": 1.0, "end_sec": 2.0, "text": "本声"},
        {"track": 3, "label": "B", "start_sec": 1.1, "end_sec": 1.9, "text": "漏れ"},
    ]
    track_metrics = {
        2: _metrics(-10.0),
        3: _metrics(-30.0),
    }
    kept = filter_crosstalk_transcripts(
        transcripts, track_metrics, min_overlap_sec=0.15, min_db_gap=8.0, mode="loose"
    )
    assert len(kept) == 1
    assert kept[0]["text"] == "本声"
