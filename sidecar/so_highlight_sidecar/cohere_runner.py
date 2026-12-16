"""Cohere Transcribe 2 local backend (optional ASR engine)."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any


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


def words_to_segments(
    chunks: Sequence[Mapping[str, Any]],
    *,
    max_gap_sec: float = 0.6,
    max_dur_sec: float = 6.0,
) -> list[dict[str, Any]]:
    """Group timed tokens/words into subtitle-sized segments."""
    results: list[dict[str, Any]] = []
    buf_text: list[str] = []
    seg_start: float | None = None
    seg_end: float | None = None

    def flush() -> None:
        nonlocal buf_text, seg_start, seg_end
        text = "".join(buf_text).strip()
        if text and seg_start is not None and seg_end is not None:
            results.append(
                {
                    "start_sec": float(seg_start),
                    "end_sec": float(seg_end),
                    "text": text,
                }
            )
        buf_text = []
        seg_start = None
        seg_end = None

    for chunk in chunks:
        text = str(chunk.get("text") or "").strip()
        if not text:
            continue
        ts = chunk.get("timestamp")
        if isinstance(ts, (list, tuple)) and len(ts) >= 2:
            start = float(ts[0])
            end = float(ts[1])
        else:
            start = float(chunk.get("start_sec") or 0.0)
            end = float(chunk.get("end_sec") or start)
        if end < start:
            end = start

        if seg_start is None:
            seg_start = start
            seg_end = end
            buf_text = [text]
            continue

        gap = start - float(seg_end or start)
        dur = end - float(seg_start)
        # 日本語はトークンが短いので空白なし連結。ラテンはスペース。
        joiner = "" if _looks_cjk(text) or (buf_text and _looks_cjk(buf_text[-1])) else " "
        if gap > max_gap_sec or dur > max_dur_sec:
            flush()
            seg_start = start
            seg_end = end
            buf_text = [text]
        else:
            if joiner and buf_text:
                buf_text.append(joiner)
            buf_text.append(text)
            seg_end = end

    flush()
    return results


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


class CohereBackend:
    """Local Cohere Transcribe 2 via Hugging Face Transformers."""

    def __init__(
        self,
        model_id: str = "cohere-transcribe-2.0-nano",
        model_path: str | None = None,
        *,
        device: str = "cpu",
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
        load_id = str(model_path) if model_path and Path(model_path).exists() else self.hf_id
        # ローカル dir に snapshot がある場合はそれを優先
        if model_path:
            root = Path(model_path)
            if root.is_dir() and any(root.iterdir()):
                load_id = str(root)

        dtype = torch.float16 if self.device == "cuda" else torch.float32
        self._torch = torch
        self._processor = AutoProcessor.from_pretrained(load_id)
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
    ) -> list[dict[str, Any]]:
        # Whisper 専用オプションは無視（シグネチャ互換）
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
            outputs = self._model.generate(**inputs, return_alignment_logits=True)

        transcripts = self._processor.decode(
            outputs.sequences,
            skip_special_tokens=True,
            audio_chunk_index=inputs.get("audio_chunk_index"),
        )
        # decode は list[str] 想定
        if isinstance(transcripts, str):
            transcripts = [transcripts]

        timestamps = self._processor.align_word_timestamps(
            transcripts,
            outputs.alignment_logits,
            inputs["attention_mask"],
            language=lang,
            audio_chunk_index=inputs.get("audio_chunk_index"),
        )

        chunks: list[dict[str, Any]] = []
        if timestamps:
            first = timestamps[0]
            if isinstance(first, dict) and "chunks" in first:
                chunks = list(first.get("chunks") or [])
            elif isinstance(first, list):
                chunks = list(first)

        # アライメント失敗時は全文を 0..? に落とさず、テキストのみ短区間で返す
        if not chunks:
            text = (transcripts[0] if transcripts else "") or ""
            text = str(text).strip()
            if not text:
                return []
            result = [{"start_sec": 0.0, "end_sec": 1.0, "text": text}]
            if on_segment is not None:
                on_segment(1.0)
            return result

        segments = words_to_segments(chunks)
        last_emit = 0.0
        for item in segments:
            end_sec = float(item["end_sec"])
            if on_segment is not None and (end_sec - last_emit) >= 2.0:
                on_segment(end_sec)
                last_emit = end_sec
        if on_segment is not None and segments:
            on_segment(float(segments[-1]["end_sec"]))
        return segments
