"""Drop quieter overlapping transcript segments (mic bleed / crosstalk)."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from .analyze import mean_in_range


def overlap_sec(a_start: float, a_end: float, b_start: float, b_end: float) -> float:
    return max(0.0, min(a_end, b_end) - max(a_start, b_start))


def resolve_crosstalk_db_gap(mode: str | None, min_db_gap: float | None) -> float:
    """strict = always louder wins on overlap; loose = require min_db_gap."""
    normalized = str(mode or "strict").strip().lower()
    if normalized == "loose":
        return max(0.0, float(min_db_gap if min_db_gap is not None else 8.0))
    # strict（既定）: 差がなくても大きい方だけ残す
    return 0.0


def filter_crosstalk_transcripts(
    transcripts: Sequence[Mapping[str, Any]],
    track_metrics: Mapping[int, Sequence[Mapping[str, float]]],
    *,
    min_overlap_sec: float = 0.15,
    min_db_gap: float = 8.0,
    mode: str | None = None,
) -> list[dict[str, Any]]:
    """On overlapping speech from different tracks, keep the louder side.

    - ``strict``: any quieter overlapping segment is dropped (bleed-oriented).
    - ``loose``: drop only when louder by at least ``min_db_gap`` dB (keep near-ties).
    - ``mode is None``: use ``min_db_gap`` as-is (unit-test / legacy).
    Equal levels keep both.
    """
    items = [dict(item) for item in transcripts]
    if len({int(item.get("track", -1)) for item in items}) < 2:
        return items

    if mode is None:
        gap = max(0.0, float(min_db_gap))
    else:
        gap = resolve_crosstalk_db_gap(mode, min_db_gap)
    drop: set[int] = set()
    count = len(items)
    for i in range(count):
        if i in drop:
            continue
        for j in range(i + 1, count):
            if j in drop:
                continue
            left = items[i]
            right = items[j]
            track_i = int(left.get("track", -1))
            track_j = int(right.get("track", -1))
            if track_i == track_j:
                continue
            start_i = float(left["start_sec"])
            end_i = float(left["end_sec"])
            start_j = float(right["start_sec"])
            end_j = float(right["end_sec"])
            overlap = overlap_sec(start_i, end_i, start_j, end_j)
            if overlap < min_overlap_sec:
                continue
            ov_start = max(start_i, start_j)
            ov_end = min(end_i, end_j)
            level_i = mean_in_range(track_metrics.get(track_i) or [], ov_start, ov_end)
            level_j = mean_in_range(track_metrics.get(track_j) or [], ov_start, ov_end)
            # dbfs は大きいほど大きい音。同音量は両方残す（厳密に小さい方だけ落とす）
            if level_i + gap < level_j:
                drop.add(i)
                break
            if level_j + gap < level_i:
                drop.add(j)

    kept = [item for index, item in enumerate(items) if index not in drop]
    kept.sort(key=lambda item: float(item["start_sec"]))
    return kept
