"""Static reaction lexicon scoring (F19b)."""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import Any

# ゲーム実況寄り初期辞書（プロファイルで上書き可）
DEFAULT_REACTION_WORDS: list[dict[str, Any]] = [
    {"pattern": r"やば|ヤバ", "weight": 2.0},
    {"pattern": r"マジ|まじ", "weight": 1.5},
    {"pattern": r"うそ|嘘", "weight": 2.0},
    {"pattern": r"えっ+|ええ+", "weight": 1.2},
    {"pattern": r"草|笑|ｗ{2,}|w{2,}", "weight": 1.5},
    {"pattern": r"きち|キツ|きつい", "weight": 1.5},
    {"pattern": r"つよ|強[いっ]?", "weight": 1.2},
    {"pattern": r"ナイス|ないす", "weight": 1.2},
    {"pattern": r"きた|キタ", "weight": 1.3},
    {"pattern": r"うまっ|美味", "weight": 1.0},
    {"pattern": r"！{2,}|\?{2,}|？{2,}", "weight": 0.8},
]


def normalize_reaction_words(raw: Any) -> list[dict[str, Any]]:
    if raw is None:
        return [dict(item) for item in DEFAULT_REACTION_WORDS]
    if isinstance(raw, str):
        items: list[Any] = []
        for line in raw.splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            if "\t" in line:
                pattern, weight_s = line.split("\t", 1)
            elif "," in line:
                pattern, weight_s = line.split(",", 1)
            else:
                pattern, weight_s = line, "1"
            items.append({"pattern": pattern.strip(), "weight": weight_s.strip()})
        raw = items
    if not isinstance(raw, Sequence):
        return [dict(item) for item in DEFAULT_REACTION_WORDS]

    normalized: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, Mapping):
            continue
        pattern = str(item.get("pattern") or "").strip()
        if not pattern:
            continue
        try:
            weight = float(item.get("weight", 1.0))
        except (TypeError, ValueError):
            weight = 1.0
        if weight < 0:
            weight = 0.0
        try:
            re.compile(pattern)
        except re.error:
            continue
        normalized.append({"pattern": pattern, "weight": weight})
    return normalized


def lexicon_score(text: str, words: Sequence[Mapping[str, Any]] | None = None) -> float:
    """Map weighted match count into [0, 1]."""
    body = str(text or "")
    if not body:
        return 0.0
    entries = normalize_reaction_words(words)
    weighted = 0.0
    for entry in entries:
        pattern = str(entry.get("pattern") or "")
        weight = float(entry.get("weight") or 0.0)
        if not pattern or weight <= 0:
            continue
        try:
            matches = re.findall(pattern, body)
        except re.error:
            continue
        weighted += len(matches) * weight
    if weighted <= 0:
        return 0.0
    # 4.0 相当で頭打ち（強い反応が数回あれば 1.0）
    return max(0.0, min(1.0, weighted / 4.0))


def reaction_words_to_text(words: Sequence[Mapping[str, Any]] | None) -> str:
    entries = normalize_reaction_words(words)
    return "\n".join(f"{item['pattern']}\t{item['weight']}" for item in entries)
