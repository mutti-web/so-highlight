from so_highlight_sidecar.analyze import (
    build_candidates_from_track_metrics,
    limit_candidates_by_volume,
    loud_intervals,
    merge_intervals,
    pcm16_to_dbfs,
    score_candidates,
)


def test_pcm16_to_dbfs_silence():
    assert pcm16_to_dbfs([0, 0, 0]) == -100.0


def test_or_merge_builds_candidates_from_either_track():
    metrics_a = [
        {"t": 0.0, "dbfs": -50},
        {"t": 1.0, "dbfs": -10},
        {"t": 2.0, "dbfs": -10},
        {"t": 3.0, "dbfs": -50},
    ]
    metrics_b = [
        {"t": 0.0, "dbfs": -50},
        {"t": 5.0, "dbfs": -8},
        {"t": 6.0, "dbfs": -8},
        {"t": 7.0, "dbfs": -50},
    ]
    settings = {
        "volume_threshold_dbfs": -20,
        "silence_threshold_dbfs": -40,
        "silence_min_duration_sec": 2.0,
        "merge_gap_sec": 3.0,
        "pad_before_sec": 0.0,
        "pad_after_sec": 0.0,
        "candidate_min_sec": 1.0,
        "candidate_max_sec": 60.0,
        "candidate_display_limit": 20,
        "score_volume_weight": 0.8,
        "score_transcript_weight": 0.2,
        "transcript_short_penalty_chars": 8,
    }
    candidates = build_candidates_from_track_metrics(
        {2: metrics_a, 3: metrics_b},
        settings,
        duration_sec=10.0,
    )
    assert len(candidates) >= 1
    scored = score_candidates(candidates, settings)
    assert scored[0]["selected"] is True
    assert "score" in scored[0]


def test_limit_candidates_by_volume_keeps_top_n():
    candidates = [
        {"id": "c01", "volume_peak_dbfs": -30.0, "selected": True},
        {"id": "c02", "volume_peak_dbfs": -5.0, "selected": True},
        {"id": "c03", "volume_peak_dbfs": -12.0, "selected": True},
        {"id": "c04", "volume_peak_dbfs": -40.0, "selected": True},
    ]
    limited = limit_candidates_by_volume(candidates, 2)
    assert [item["volume_peak_dbfs"] for item in limited] == [-5.0, -12.0]
    assert [item["id"] for item in limited] == ["c01", "c02"]


def test_merge_intervals_respects_gap():
    merged = merge_intervals([(1.0, 2.0), (4.0, 5.0)], merge_gap_sec=3.0)
    assert merged == [(1.0, 5.0)]


def test_loud_intervals_detects_threshold_crossings():
    metrics = [
        {"t": 0.0, "dbfs": -40},
        {"t": 1.0, "dbfs": -10},
        {"t": 2.0, "dbfs": -10},
        {"t": 3.0, "dbfs": -40},
    ]
    assert loud_intervals(metrics, -20) == [(1.0, 3.0)]
