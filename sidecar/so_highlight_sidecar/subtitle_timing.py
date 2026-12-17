"""Shared helpers: timed tokens → subtitle cues (Whisper / Cohere)."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

# Resolve で頭を合わせやすいよう、1キューは短め
DEFAULT_MAX_GAP_SEC = 0.35
DEFAULT_MAX_DUR_SEC = 2.5
DEFAULT_MIN_DUR_SEC = 0.12
BREAK_CHARS = set("。！？!?．…")


def _looks_cjk(text: str) -> bool:
    for char in text:
        code = ord(char)
        if (
            0x3040 <= code <= 0x30FF
            or 0x3400 <= code <= 0x9FFF
            or 0xF900 <= code <= 0xFAFF
        ):
            return True
    return False


def _chunk_times(chunk: Mapping[str, Any]) -> tuple[float, float]:
    ts = chunk.get("timestamp")
    if isinstance(ts, (list, tuple)) and len(ts) >= 2:
        start = float(ts[0])
        end = float(ts[1])
    else:
        start = float(chunk.get("start_sec") or 0.0)
        end = float(chunk.get("end_sec") or start)
    if end < start:
        end = start
    return start, end


def normalize_timed_chunks(
    chunks: Sequence[Mapping[str, Any]],
    *,
    min_dur_sec: float = DEFAULT_MIN_DUR_SEC,
) -> list[dict[str, Any]]:
    """Drop empties, enforce non-decreasing starts, give tiny spans a minimum length."""
    cleaned: list[dict[str, Any]] = []
    last_end = 0.0
    for chunk in chunks:
        text = str(chunk.get("text") or "").strip()
        if not text:
            continue
        start, end = _chunk_times(chunk)
        # 欠落トークンで前が引き伸ばされたあとに時刻が戻る場合を抑える
        if start < last_end - 0.05:
            start = last_end
        if end < start:
            end = start
        if end - start < min_dur_sec:
            end = start + min_dur_sec
        cleaned.append({"text": text, "timestamp": (start, end)})
        last_end = end
    return cleaned


def words_to_segments(
    chunks: Sequence[Mapping[str, Any]],
    *,
    max_gap_sec: float = DEFAULT_MAX_GAP_SEC,
    max_dur_sec: float = DEFAULT_MAX_DUR_SEC,
    min_dur_sec: float = DEFAULT_MIN_DUR_SEC,
) -> list[dict[str, Any]]:
    """Group timed tokens into short subtitle cues (gap / duration / punctuation)."""
    normalized = normalize_timed_chunks(chunks, min_dur_sec=min_dur_sec)
    results: list[dict[str, Any]] = []
    buf_text: list[str] = []
    seg_start: float | None = None
    seg_end: float | None = None

    def flush() -> None:
        nonlocal buf_text, seg_start, seg_end
        text = "".join(buf_text).strip()
        if text and seg_start is not None and seg_end is not None:
            end = float(seg_end)
            start = float(seg_start)
            if end < start + min_dur_sec:
                end = start + min_dur_sec
            results.append(
                {
                    "start_sec": start,
                    "end_sec": end,
                    "text": text,
                }
            )
        buf_text = []
        seg_start = None
        seg_end = None

    for chunk in normalized:
        text = str(chunk["text"])
        start, end = _chunk_times(chunk)

        if seg_start is None:
            seg_start = start
            seg_end = end
            buf_text = [text]
            if text[-1] in BREAK_CHARS:
                flush()
            continue

        gap = start - float(seg_end or start)
        dur = end - float(seg_start)
        joiner = "" if _looks_cjk(text) or (buf_text and _looks_cjk(buf_text[-1])) else " "
        should_break = gap > max_gap_sec or dur > max_dur_sec
        if should_break:
            flush()
            seg_start = start
            seg_end = end
            buf_text = [text]
        else:
            if joiner and buf_text:
                buf_text.append(joiner)
            buf_text.append(text)
            seg_end = end

        if buf_text and buf_text[-1] and buf_text[-1][-1] in BREAK_CHARS:
            flush()

    flush()
    return results
