"""Haas-ja-v1.5 local backend (optional ASR engine).

Uses LiveSession phrase boundaries for SRT timing, optional Focus (speaker
voiceprint), and custom Vocabulary.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

import numpy as np

HAAS_HF_IDS: dict[str, str] = {
    "haas-ja-v1.5": "third-intelligence/Haas-ja-v1.5",
}

DEFAULT_HAAS_VOCABULARY: list[dict[str, Any]] = [
    {"text": "話者甲", "readings": ["話者甲"]},
    {"text": "話者乙", "readings": ["話者乙", "rom"]},
]

# LiveSession frame is 0.1 s; push in ~1 s chunks for progress callbacks.
_PUSH_SECONDS = 1.0


def is_haas_model(model_id: str | None) -> bool:
    name = str(model_id or "").strip()
    return name in HAAS_HF_IDS or name.startswith("haas-ja") or name.startswith(
        "third-intelligence/Haas-ja"
    )


def resolve_haas_hf_id(model_id: str) -> str:
    name = str(model_id or "").strip()
    if name in HAAS_HF_IDS:
        return HAAS_HF_IDS[name]
    if name.startswith("third-intelligence/"):
        return name
    raise ValueError(f"未知の Haas モデル: {model_id}")


def resolve_haas_nemo_path(model_path: str | Path | None) -> str | None:
    """Return path to a .nemo file under model_path, if present."""
    if not model_path:
        return None
    root = Path(model_path)
    if root.is_file() and root.suffix == ".nemo":
        return str(root)
    if root.is_dir():
        direct = root / "Haas-ja-v1.5.nemo"
        if direct.is_file():
            return str(direct)
        found = sorted(root.glob("*.nemo"))
        if found:
            return str(found[0])
    return None


def parse_vocabulary_entries(
    raw: Any,
) -> dict[str, list[str]]:
    """Normalize settings / UI payload into written_form → readings."""
    words: dict[str, list[str]] = {}
    if raw is None:
        return words
    if isinstance(raw, str):
        entries: list[Any] = []
        for line in raw.splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            if "=" in line or "＝" in line:
                sep = "＝" if "＝" in line else "="
                text, _, readings = line.partition(sep)
                entries.append(
                    {
                        "text": text.strip(),
                        "readings": [
                            part.strip()
                            for part in readings.replace("、", ",").split(",")
                            if part.strip()
                        ],
                    }
                )
            else:
                entries.append({"text": line, "readings": []})
        raw = entries
    if isinstance(raw, Mapping):
        raw = [
            {"text": key, "readings": value if isinstance(value, list) else [value]}
            for key, value in raw.items()
        ]
    if not isinstance(raw, Sequence) or isinstance(raw, (str, bytes)):
        return words
    for item in raw:
        if isinstance(item, str):
            text = item.strip()
            readings: list[str] = []
        elif isinstance(item, Mapping):
            text = str(item.get("text") or "").strip()
            readings_raw = item.get("readings") or []
            if isinstance(readings_raw, str):
                readings_raw = [readings_raw]
            readings = [
                str(r).strip()
                for r in readings_raw
                if str(r).strip() and str(r).strip() != text
            ]
        else:
            continue
        if not text:
            continue
        words[text] = readings
        if len(words) >= 100:
            break
    return words


def build_vocabulary(raw: Any):
    """Build haas_asr.Vocabulary or None when empty."""
    words = parse_vocabulary_entries(raw)
    if not words:
        return None
    from haas_asr import Vocabulary  # type: ignore

    return Vocabulary(words)


def normalize_voiceprint(raw: Any) -> np.ndarray | None:
    if raw is None:
        return None
    if isinstance(raw, Mapping):
        raw = raw.get("voiceprint")
    if not isinstance(raw, (list, tuple, np.ndarray)):
        return None
    arr = np.asarray(raw, dtype=np.float32)
    if arr.ndim != 1 or arr.size == 0:
        return None
    if not np.all(np.isfinite(arr)):
        return None
    norm = float(np.linalg.norm(arr))
    if norm <= 1e-6:
        return None
    return arr / np.float32(norm)


def resolve_enrollment_for_track(
    track: int,
    settings: Mapping[str, Any],
) -> dict[str, Any] | None:
    enrollments = settings.get("track_haas_enrollments") or {}
    raw = enrollments.get(track)
    if raw is None:
        raw = enrollments.get(str(track))
    if not isinstance(raw, Mapping):
        return None
    voiceprint = normalize_voiceprint(raw)
    wav_path = raw.get("wav_path") or raw.get("path")
    wav = str(wav_path).strip() if wav_path else None
    if voiceprint is None and not wav:
        return None
    return {
        "voiceprint": voiceprint,
        "wav_path": wav if wav and Path(wav).is_file() else None,
        "source_name": raw.get("source_name"),
    }


def phrases_to_segments(phrases: Sequence[Any]) -> list[dict[str, Any]]:
    """Convert LiveSession.phrases to so-highlight segment dicts."""
    segments: list[dict[str, Any]] = []
    for phrase in phrases:
        text = str(getattr(phrase, "text", "") or "").strip()
        if not text:
            continue
        start = float(getattr(phrase, "start_seconds", 0.0) or 0.0)
        end = float(getattr(phrase, "end_seconds", start) or start)
        if end < start:
            end = start
        segments.append(
            {
                "start_sec": start,
                "end_sec": end,
                "text": text,
            }
        )
    return segments


class HaasBackend:
    """Local Haas-ja-v1.5 via haas-asr (NeMo). Phrase-level SRT via LiveSession."""

    def __init__(
        self,
        model_id: str = "haas-ja-v1.5",
        model_path: str | None = None,
        *,
        device: str = "auto",
        vocabulary: Any = None,
        mode: str | None = None,
        pause_seconds: float = 0.8,
        use_fast: bool = True,
    ):
        try:
            import haas_asr  # type: ignore
            import torch  # type: ignore
        except ImportError as error:  # noqa: BLE001
            raise RuntimeError(
                "Haas-ja-v1.5 には haas-asr（NeMo）が必要です。"
                ' `pip install "haas-asr @ git+https://github.com/third-intelligence/Haas-ASR.git"`'
                " を実行してください。"
            ) from error

        self.model_id = str(model_id)
        self.hf_id = resolve_haas_hf_id(self.model_id)
        self._haas_asr = haas_asr
        self._torch = torch
        self.pause_seconds = float(pause_seconds)
        self.mode = (str(mode).strip() or None) if mode is not None else None
        self._vocabulary = build_vocabulary(vocabulary)
        self._voiceprint_cache: dict[str, np.ndarray] = {}

        requested = str(device or "auto").lower()
        if requested in {"", "auto"}:
            resolved = "auto"
        elif requested.startswith("cuda"):
            resolved = "cuda" if torch.cuda.is_available() else "cpu"
        elif requested == "cpu":
            resolved = "cpu"
        else:
            resolved = requested

        load_id = resolve_haas_nemo_path(model_path) or self.hf_id
        self._model = haas_asr.load_model(load_id, device=resolved)
        self.device = str(getattr(self._model, "device", resolved) or resolved)
        # NeMo models often expose .device as torch.device
        if hasattr(self.device, "type"):
            self.device = str(self.device)
        try:
            from haas_asr.model import resolve_device as haas_resolve_device  # type: ignore

            self.device = str(haas_resolve_device(resolved))
        except Exception:  # noqa: BLE001
            pass

        self._fast = None
        if use_fast:
            try:
                from haas_asr import fast as fast_module  # type: ignore

                self._fast = fast_module.accelerate(self._model, batch_hint=64)
            except Exception:  # noqa: BLE001
                self._fast = None

        self.compute_type = "bfloat16" if str(self.device).startswith("cuda") else "float32"
        self.device_mismatch = (
            requested.startswith("cuda") and not str(self.device).startswith("cuda")
        )

    def embed_enrollment(self, wav_path: str) -> np.ndarray:
        """Compute a unit voiceprint from an enrollment clip (0.5–60 s)."""
        key = str(Path(wav_path).resolve())
        cached = self._voiceprint_cache.get(key)
        if cached is not None:
            return cached
        audio = self._haas_asr.load_audio(wav_path)
        voiceprint = self._haas_asr.embed_speaker(self._model, audio)
        arr = np.asarray(voiceprint, dtype=np.float32).reshape(-1)
        self._voiceprint_cache[key] = arr
        return arr

    def _resolve_speaker(
        self,
        speaker: Any = None,
        enrollment_wav: str | None = None,
    ) -> np.ndarray | None:
        voiceprint = normalize_voiceprint(speaker)
        if voiceprint is not None:
            return voiceprint
        if enrollment_wav and Path(enrollment_wav).is_file():
            return self.embed_enrollment(enrollment_wav)
        return None

    def transcribe(
        self,
        wav_path: str,
        language: str = "ja",
        *,
        vad_filter: bool = True,
        vad_threshold: float = 0.5,
        initial_prompt: str | None = None,
        condition_on_previous_text: bool = True,
        word_timestamps: bool = False,
        hallucination_silence_threshold: float | None = None,
        compression_ratio_threshold: float | None = None,
        no_speech_threshold: float | None = None,
        log_prob_threshold: float | None = None,
        on_segment: Callable[[float], None] | None = None,
        speaker: Any = None,
        enrollment_wav: str | None = None,
        vocabulary: Any = None,
        mode: str | None = None,
    ) -> list[dict[str, Any]]:
        del (
            language,
            vad_filter,
            vad_threshold,
            initial_prompt,
            condition_on_previous_text,
            word_timestamps,
            hallucination_silence_threshold,
            compression_ratio_threshold,
            no_speech_threshold,
            log_prob_threshold,
        )
        vocab = build_vocabulary(vocabulary) if vocabulary is not None else self._vocabulary
        use_mode = self.mode if mode is None else (str(mode).strip() or None)
        speaker_vec = self._resolve_speaker(speaker, enrollment_wav)

        audio = self._haas_asr.load_audio(wav_path)
        if audio.size == 0:
            return []

        PhraseConfig = self._haas_asr.PhraseConfig
        LiveSession = self._haas_asr.LiveSession
        sample_rate = int(self._haas_asr.SAMPLE_RATE)
        session = LiveSession(
            self._model,
            method="draft",
            mode=use_mode,
            speaker=speaker_vec,
            vocabulary=vocab,
            guard=True,
            phrases=PhraseConfig(pause_seconds=self.pause_seconds),
            read_interval=None,  # commit のみ（オフライン向け）
            transcriber=None,
        )

        push = int(_PUSH_SECONDS * sample_rate)
        last_phrase_count = 0
        for start in range(0, audio.size, push):
            session.push(audio[start : start + push])
            while session.step():
                pass
            if on_segment is not None and len(session.phrases) > last_phrase_count:
                on_segment(float(session.phrases[-1].end_seconds))
                last_phrase_count = len(session.phrases)

        session.flush()
        segments = phrases_to_segments(session.phrases)
        if not segments:
            text = str(session.text or "").strip()
            if not text:
                return []
            # フレーズ分割に乗らなかった短尺は全体を 1 セグメントにする
            duration = float(audio.size) / float(sample_rate)
            segments = [{"start_sec": 0.0, "end_sec": max(duration, 0.1), "text": text}]
        if on_segment is not None and segments:
            on_segment(float(segments[-1]["end_sec"]))
        return segments
