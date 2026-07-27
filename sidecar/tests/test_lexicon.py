from so_highlight_sidecar.analyze import gap_effect_score, score_candidates
from so_highlight_sidecar.lexicon import lexicon_score, normalize_reaction_words


def test_normalize_reaction_words_defaults_and_text():
    defaults = normalize_reaction_words(None)
    assert defaults[0]["pattern"] == r"やば|ヤバ"
    parsed = normalize_reaction_words("やば\t2\n# skip\n草\t1.5\n")
    assert parsed == [
        {"pattern": "やば", "weight": 2.0},
        {"pattern": "草", "weight": 1.5},
    ]


def test_lexicon_score_matches_reactions():
    words = [{"pattern": r"やば|ヤバ", "weight": 2.0}]
    assert lexicon_score("普通の会話です", words) == 0.0
    assert lexicon_score("やばいこれ", words) == 0.5
    assert lexicon_score("やばやば", words) == 1.0


def test_gap_effect_score_detects_rise():
    metrics = {
        2: [
            {"t": 0.0, "dbfs": -50},
            {"t": 0.5, "dbfs": -48},
            {"t": 1.0, "dbfs": -10},
            {"t": 1.5, "dbfs": -8},
        ]
    }
    candidate = {"start_sec": 1.0, "volume_peak_dbfs": -8.0}
    settings = {
        "score_gap_lookback_sec": 1.0,
        "silence_threshold_dbfs": -40,
        "volume_threshold_dbfs": -20,
    }
    assert gap_effect_score(candidate, metrics, settings) == 1.0


def test_auto_select_top_n_only():
    candidates = []
    for index in range(15):
        text = "やばい" if index < 3 else "普通の話"
        candidates.append(
            {
                "start_sec": float(index),
                "end_sec": float(index) + 5,
                "volume_peak_dbfs": -15.0 - index * 0.1,
                "transcripts": [{"text": text}],
            }
        )
    settings = {
        "score_volume_weight": 0.30,
        "score_transcript_weight": 0.10,
        "score_lexicon_weight": 0.30,
        "score_gap_weight": 0.15,
        "score_dsp_weight": 0.15,
        "candidate_display_limit": 20,
        "auto_select_top_n": 10,
        "reaction_words": [{"pattern": r"やば", "weight": 2.0}],
        "transcript_short_penalty_chars": 8,
    }
    scored = score_candidates(candidates, settings, track_metrics=None)
    assert len(scored) == 15
    assert sum(1 for item in scored if item["selected"]) == 10
    assert all(item["selected"] for item in scored[:10])
    assert not any(item["selected"] for item in scored[10:])
    assert scored[0]["score_parts"]["lexicon"] > scored[-1]["score_parts"]["lexicon"]
