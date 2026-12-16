"""Drop quieter overlapping transcript segments (mic bleed / crosstalk)."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from .analyze import mean_in_range


def overlap_sec(a_start: float, a_end: float, b_start: float, b_end: float) -> float:
    return max(0.0, min(a_end, b_end) - max(a_start, b_start))


def filter_crosstalk_transcripts(
    transcripts: Sequence[Mapping[str, Any]],
    track_metrics: Mapping[int, Sequence[Mapping[str, float]]],
    *,
    min_overlap_sec: float = 0.15,
    min_db_gap: float = 8.0,
) -> list[dict[str, Any]]:
    """Keep louder track on overlap only when level gap is clearly bleed.

    Simultaneous real speech often differs by only a few dB; requiring
    ``min_db_gap`` avoids dropping the quieter speaker's real lines.
    """
    items = [dict(item) for item in transcripts]
    if len({int(item.get("track", -1)) for item in items}) < 2:
        return items

    gap = max(0.0, float(min_db_gap))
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
            # dbfs は大きいほど大きい音。差が gap 未満なら両方残す
            if level_i + gap <= level_j:
                drop.add(i)
                break
            if level_j + gap <= level_i:
                drop.add(j)

    kept = [item for index, item in enumerate(items) if index not in drop]
    kept.sort(key=lambda item: float(item["start_sec"]))
    return kept
