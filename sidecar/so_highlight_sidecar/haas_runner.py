"""Haas-ja-v1.5 ONNX backend (isolated venv subprocess).

Never imports onnxruntime into the Cohere / Whisper sidecar process. Transcription
runs via ``haas_onnx_worker`` under ``haas_python`` with ``haas_repo`` on PYTHONPATH.
"""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

import numpy as np

HAAS_HF_IDS: dict[str, str] = {
    "haas-ja-v1.5": "third-intelligence/Haas-ja-v1.5-ONNX",
}

DEFAULT_HAAS_VOCABULARY: list[dict[str, Any]] = [
    {"text": "話者甲", "readings": ["話者甲"]},
    {"text": "話者乙", "readings": ["話者乙", "rom"]},
]

HAAS_ONNX_FOLDER = "Haas-ja-v1.5-int8"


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


def resolve_haas_onnx_dir(model_path: str | Path | None) -> Path | None:
    """Return directory that contains config.json for ONNX Haas."""
    if not model_path:
        return None
    root = Path(model_path)
    if (root / "config.json").is_file():
        return root
    preferred = root / HAAS_ONNX_FOLDER
    if (preferred / "config.json").is_file():
        return preferred
    if root.is_dir():
        for cand in sorted(root.glob("Haas-ja-v1.5-*")):
            if (cand / "config.json").is_file():
                return cand
    return None


def parse_vocabulary_entries(raw: Any) -> dict[str, list[str]]:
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


def normalize_voiceprint(raw: Any) -> np.ndarray | None:
    if raw is None:
        return None
    if isinstance(raw, Mapping):
        raw = raw.get("voiceprint")
    if not isinstance(raw, (list, tuple, np.ndarray)):
        return None
    arr = np.asarray(raw, dtype=np.float32)
    if arr.ndim != 1 or arr.size == 0 or not np.all(np.isfinite(arr)):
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
    segments: list[dict[str, Any]] = []
    for phrase in phrases:
        text = str(getattr(phrase, "text", "") or "").strip()
        if not text:
            continue
        start = float(getattr(phrase, "start_seconds", 0.0) or 0.0)
        end = float(getattr(phrase, "end_seconds", start) or start)
        if end < start:
            end = start
        segments.append({"start_sec": start, "end_sec": end, "text": text})
    return segments


class HaasBackend:
    """Haas-ja-v1.5 via ONNX Runtime in an isolated Python venv (subprocess)."""

    def __init__(
        self,
        model_id: str = "haas-ja-v1.5",
        model_path: str | None = None,
        *,
        device: str = "auto",
        vocabulary: Any = None,
        mode: str | None = None,
        pause_seconds: float = 0.8,
        haas_python: str | None = None,
        haas_repo: str | None = None,
        provider: str | None = None,
    ):
        self.model_id = str(model_id)
        self.hf_id = resolve_haas_hf_id(self.model_id)
        self.pause_seconds = float(pause_seconds)
        self.mode = (str(mode).strip() or None) if mode is not None else None
        self._vocabulary = parse_vocabulary_entries(vocabulary)
        self.haas_python = (
            str(haas_python).strip()
            if haas_python
            else str(os.environ.get("SO_HIGHLIGHT_HAAS_PYTHON") or "").strip()
        )
        self.haas_repo = (
            str(haas_repo).strip()
            if haas_repo
            else str(os.environ.get("SO_HIGHLIGHT_HAAS_REPO") or "").strip()
        )
        if not self.haas_python or not Path(self.haas_python).exists():
            raise RuntimeError(
                "Haas 専用 Python が見つかりません。"
                "設定から Haas を導入するか、SO_HIGHLIGHT_HAAS_PYTHON を指定してください。"
            )
        if not self.haas_repo or not (Path(self.haas_repo) / "ondevice").is_dir():
            raise RuntimeError(
                "Haas-ASR ondevice リポジトリが見つかりません。"
                "設定から Haas を導入してください。"
            )

        onnx_dir = resolve_haas_onnx_dir(model_path)
        if onnx_dir is None:
            raise RuntimeError(
                f"ONNX モデルが未導入です: {model_path or '(path なし)'}。"
                "設定から「選択モデルを導入」を実行してください。"
            )
        self.model_dir = str(onnx_dir)

        pref = str(provider or device or "auto").lower()
        if pref in {"", "auto"}:
            self.provider = "auto"
        elif pref.startswith("cuda"):
            self.provider = "cuda"
        elif pref in {"dml", "directml"}:
            self.provider = "dml"
        else:
            self.provider = "cpu"

        self.device = f"onnx:{self.provider}"
        self.compute_type = "int8"
        self.device_mismatch = False

        # 軽い生存確認（失敗時は初期化エラー）
        self._run_worker(["ping"], timeout_sec=120)

    def _run_worker(self, args: list[str], *, timeout_sec: int = 3600) -> dict[str, Any]:
        sidecar_root = Path(__file__).resolve().parents[1]
        cmd = [
            self.haas_python,
            "-X",
            "utf8",
            "-m",
            "so_highlight_sidecar.haas_onnx_worker",
            "--haas-repo",
            self.haas_repo,
            *args,
        ]
        env = {
            **os.environ,
            "PYTHONPATH": os.pathsep.join(
                [
                    str(sidecar_root),
                    self.haas_repo,
                    str(os.environ.get("PYTHONPATH") or ""),
                ]
            ).strip(os.pathsep),
            "PYTHONUTF8": "1",
        }
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=env,
            timeout=timeout_sec,
            check=False,
        )
        stdout = (result.stdout or "").strip()
        stderr = (result.stderr or "").strip()
        payload: dict[str, Any] | None = None
        for stream in (stdout, stderr):
            if not stream:
                continue
            line = stream.splitlines()[-1]
            try:
                parsed = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(parsed, dict):
                payload = parsed
                break
        if result.returncode != 0 or not payload or not payload.get("ok"):
            detail = ""
            if payload and payload.get("error"):
                detail = str(payload["error"])
            else:
                detail = stderr or stdout or f"exit={result.returncode}"
            raise RuntimeError(f"Haas ONNX worker 失敗: {detail}")
        return payload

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
            speaker,  # ONNX worker は enrollment wav から voiceprint を計算
        )
        use_mode = self.mode if mode is None else (str(mode).strip() or None)
        vocab = parse_vocabulary_entries(vocabulary) if vocabulary is not None else self._vocabulary
        enroll = enrollment_wav if enrollment_wav and Path(enrollment_wav).is_file() else None

        vocab_file = None
        try:
            args = [
                "transcribe",
                "--model-dir",
                self.model_dir,
                "--wav",
                str(wav_path),
                "--provider",
                self.provider,
                "--pause-seconds",
                str(self.pause_seconds),
            ]
            if use_mode:
                args.extend(["--mode", use_mode])
            if enroll:
                args.extend(["--enroll", enroll])
            if vocab:
                handle = tempfile.NamedTemporaryFile(
                    "w",
                    encoding="utf-8",
                    suffix=".json",
                    delete=False,
                )
                vocab_file = handle.name
                with handle:
                    json.dump(
                        [{"text": k, "readings": v} for k, v in vocab.items()],
                        handle,
                        ensure_ascii=False,
                    )
                args.extend(["--vocab-json", vocab_file])

            payload = self._run_worker(args, timeout_sec=7200)
        finally:
            if vocab_file:
                try:
                    Path(vocab_file).unlink(missing_ok=True)
                except OSError:
                    pass

        segments = list(payload.get("segments") or [])
        cleaned: list[dict[str, Any]] = []
        for item in segments:
            text = str(item.get("text") or "").strip()
            if not text:
                continue
            start = float(item.get("start_sec") or 0.0)
            end = float(item.get("end_sec") or start)
            if end < start:
                end = start
            cleaned.append({"start_sec": start, "end_sec": end, "text": text})
            if on_segment is not None:
                on_segment(end)
        return cleaned
