"""Cohere Transcribe 2 local backend (optional ASR engine)."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

from .subtitle_timing import (
    DEFAULT_MAX_DUR_SEC,
    DEFAULT_MAX_GAP_SEC,
    words_to_segments,
)

COHERE_HF_IDS: dict[str, str] = {
    "cohere-transcribe-2.0-nano": "CohereLabs/cohere-transcribe-2.0-nano",
    "cohere-transcribe-2.0": "CohereLabs/cohere-transcribe-2.0",
}


def is_cohere_model(model_id: str | None) -> bool:
    name = str(model_id or "").strip()
    return name in COHERE_HF_IDS or name.startswith("cohere-transcribe")


def resolve_cohere_hf_id(model_id: str) -> str:
    name = str(model_id or "").strip()
    if name in COHERE_HF_IDS:
        return COHERE_HF_IDS[name]
    if name.startswith("CohereLabs/"):
        return name
    raise ValueError(f"未知の Cohere モデル: {model_id}")


def patch_cohere_split_words(processor: Any) -> bool:
    """Fix JA/ZH byte-fallback tokens losing timestamps (transformers#51851).

    Returns True if the processor was patched.
    """
    if getattr(processor, "_so_highlight_split_patched", False):
        return False
    original = getattr(processor, "_split_words", None)
    if original is None:
        return False

    def split_merging_bytes(text: str, no_space: bool):
        if not no_space:
            return original(text, no_space)
        tokenizer = processor.tokenizer
        words: list[str] = []
        pending: list[str] = []
        for piece in tokenizer.tokenize(text):
            pending.append(piece)
            word = tokenizer.convert_tokens_to_string(pending)
            # 不完全な UTF-8 バイト列は � か空になるので次の piece を待つ
            if "�" in word or (word == "" and len(pending) < 4):
                continue
            words.append(word)
            pending = []
        if pending:
            words.append(tokenizer.convert_tokens_to_string(pending))
        return words

    processor._split_words = split_merging_bytes  # type: ignore[method-assign]
    processor._so_highlight_split_patched = True
    return True


def extract_timed_chunks(timestamps: Any) -> list[dict[str, Any]]:
    """Flatten align_word_timestamps output into a single timed-chunk list."""
    chunks: list[dict[str, Any]] = []
    if timestamps is None:
        return chunks
    items = timestamps if isinstance(timestamps, list) else [timestamps]
    for item in items:
        if isinstance(item, dict) and "chunks" in item:
            chunks.extend(list(item.get("chunks") or []))
        elif isinstance(item, list):
            chunks.extend(item)
    return chunks


class CohereBackend:
    """Local Cohere Transcribe 2 via Hugging Face Transformers."""

    def __init__(
        self,
        model_id: str = "cohere-transcribe-2.0-nano",
        model_path: str | None = None,
        *,
        device: str = "cpu",
        max_gap_sec: float = DEFAULT_MAX_GAP_SEC,
        max_dur_sec: float = DEFAULT_MAX_DUR_SEC,
    ):
        try:
            import torch  # type: ignore
            from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor  # type: ignore
        except ImportError as error:  # noqa: BLE001
            raise RuntimeError(
                "Cohere Transcribe には transformers / torch が必要です。"
                " `pip install 'transformers>=5.27.0' torch torchaudio` を実行してください。"
            ) from error

        self.model_id = str(model_id)
        self.hf_id = resolve_cohere_hf_id(self.model_id)
        self.device = "cuda" if str(device).lower().startswith("cuda") and torch.cuda.is_available() else "cpu"
        self.max_gap_sec = float(max_gap_sec)
        self.max_dur_sec = float(max_dur_sec)
        load_id = str(model_path) if model_path and Path(model_path).exists() else self.hf_id
        if model_path:
            root = Path(model_path)
            if root.is_dir() and any(root.iterdir()):
                load_id = str(root)

        dtype = torch.float16 if self.device == "cuda" else torch.float32
        self._torch = torch
        self._processor = AutoProcessor.from_pretrained(load_id)
        patch_cohere_split_words(self._processor)
        self._model = AutoModelForSpeechSeq2Seq.from_pretrained(
            load_id,
            torch_dtype=dtype,
        )
        self._model.to(self.device)
        self._model.eval()
        self.compute_type = "float16" if self.device == "cuda" else "float32"
        self.device_mismatch = False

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
            vad_filter,
            vad_threshold,
            initial_prompt,
            condition_on_previous_text,
            word_timestamps,
            hallucination_silence_threshold,
            compression_ratio_threshold,
            no_speech_threshold,
            log_prob_threshold,
            speaker,
            enrollment_wav,
            vocabulary,
            mode,
        )
        lang = (language or "ja").strip().lower()
        if lang in {"japanese", "jp"}:
            lang = "ja"

        inputs = self._processor.apply_transcription_request(
            wav_path,
            language=lang,
        )
        inputs = inputs.to(self.device, dtype=self._model.dtype)

        with self._torch.inference_mode():
            # 単語時刻は greedy（1 系列）が前提
            outputs = self._model.generate(
                **inputs,
                return_alignment_logits=True,
                num_beams=1,
            )

        transcripts = self._processor.decode(
            outputs.sequences,
            skip_special_tokens=True,
            audio_chunk_index=inputs.get("audio_chunk_index"),
        )
        if isinstance(transcripts, str):
            transcripts = [transcripts]

        timestamps = self._processor.align_word_timestamps(
            transcripts,
            outputs.alignment_logits,
            inputs["attention_mask"],
            language=lang,
            audio_chunk_index=inputs.get("audio_chunk_index"),
        )

        chunks = extract_timed_chunks(timestamps)
        if not chunks:
            text = (transcripts[0] if transcripts else "") or ""
            text = str(text).strip()
            if not text:
                return []
            result = [{"start_sec": 0.0, "end_sec": 1.0, "text": text}]
            if on_segment is not None:
                on_segment(1.0)
            return result

        segments = words_to_segments(
            chunks,
            max_gap_sec=self.max_gap_sec,
            max_dur_sec=self.max_dur_sec,
        )
        last_emit = 0.0
        for item in segments:
            end_sec = float(item["end_sec"])
            if on_segment is not None and (end_sec - last_emit) >= 2.0:
                on_segment(end_sec)
                last_emit = end_sec
        if on_segment is not None and segments:
            on_segment(float(segments[-1]["end_sec"]))
        return segments
