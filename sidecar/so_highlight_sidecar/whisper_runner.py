"""Whisper transcription backends."""

from __future__ import annotations

import os
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any, Protocol


def build_transcribe_kwargs(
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
) -> dict[str, Any]:
    """Build kwargs for faster_whisper WhisperModel.transcribe."""
    kwargs: dict[str, Any] = {
        "language": language or "ja",
        "vad_filter": bool(vad_filter),
        "condition_on_previous_text": bool(condition_on_previous_text),
        "word_timestamps": bool(word_timestamps),
    }
    if kwargs["vad_filter"]:
        kwargs["vad_parameters"] = {"threshold": float(vad_threshold)}
    prompt = (initial_prompt or "").strip()
    if prompt:
        kwargs["initial_prompt"] = prompt
    # hallucination_silence_threshold は word_timestamps=True のときだけ有効
    if kwargs["word_timestamps"] and hallucination_silence_threshold is not None:
        kwargs["hallucination_silence_threshold"] = float(hallucination_silence_threshold)
    if compression_ratio_threshold is not None:
        kwargs["compression_ratio_threshold"] = float(compression_ratio_threshold)
    if no_speech_threshold is not None:
        kwargs["no_speech_threshold"] = float(no_speech_threshold)
    if log_prob_threshold is not None:
        kwargs["log_prob_threshold"] = float(log_prob_threshold)
    return kwargs


def _optional_float(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def transcribe_options_from_settings(settings: Mapping[str, Any]) -> dict[str, Any]:
    """Options for WhisperBackend.transcribe (not raw faster-whisper)."""
    prompt = settings.get("initial_prompt")
    prompt_text = None if prompt is None else str(prompt).strip() or None
    condition = settings.get("condition_on_previous_text")
    word_timestamps = settings.get("word_timestamps") is True
    hallu = _optional_float(settings.get("hallucination_silence_threshold"))
    # 単語時刻 ON で閾値が未指定なら無音幻覚スキップの既定を入れる（0 以下は無効）
    if word_timestamps and hallu is None:
        hallu = 2.0
    if hallu is not None and hallu <= 0:
        hallu = None
    return {
        "language": str(settings.get("language") or "ja"),
        "vad_filter": settings.get("vad_filter", True) is not False,
        "vad_threshold": float(
            settings.get("vad_threshold") if settings.get("vad_threshold") is not None else 0.5
        ),
        "initial_prompt": prompt_text,
        # 長尺で True だと時刻ドリフト／反復が連鎖しやすい。明示指定がなければ True（候補区間向け）
        "condition_on_previous_text": True if condition is None else bool(condition),
        "word_timestamps": word_timestamps,
        "hallucination_silence_threshold": hallu,
        "compression_ratio_threshold": _optional_float(settings.get("compression_ratio_threshold")),
        "no_speech_threshold": _optional_float(settings.get("no_speech_threshold")),
        "log_prob_threshold": _optional_float(settings.get("log_prob_threshold")),
    }


def segment_time_bounds(segment: Any) -> tuple[float, float]:
    """Prefer word-level first/last times when available."""
    start = float(getattr(segment, "start", 0.0) or 0.0)
    end = float(getattr(segment, "end", start) or start)
    words = getattr(segment, "words", None) or None
    if not words:
        return start, end
    word_starts: list[float] = []
    word_ends: list[float] = []
    for word in words:
        ws = getattr(word, "start", None)
        we = getattr(word, "end", None)
        if ws is not None:
            word_starts.append(float(ws))
        if we is not None:
            word_ends.append(float(we))
    if word_starts:
        start = min(word_starts)
    if word_ends:
        end = max(word_ends)
    if end < start:
        end = start
    return start, end


def resolve_prompt_for_track(
    track: int,
    settings: Mapping[str, Any],
    whisper_settings: Mapping[str, Any] | None = None,
) -> str | None:
    prompts = settings.get("track_initial_prompts") or {}
    track_prompt = prompts.get(track) or prompts.get(str(track))
    if track_prompt is not None and str(track_prompt).strip():
        return str(track_prompt).strip()
    whisper = whisper_settings if whisper_settings is not None else (settings.get("whisper") or {})
    shared = whisper.get("initial_prompt")
    if shared is not None and str(shared).strip():
        return str(shared).strip()
    return None


def cuda_device_available() -> bool:
    try:
        import ctranslate2  # type: ignore

        return int(ctranslate2.get_cuda_device_count()) > 0
    except Exception:  # noqa: BLE001
        try:
            import torch  # type: ignore

            return bool(torch.cuda.is_available())
        except Exception:  # noqa: BLE001
            return False


_CUDA_DLL_DIRS_READY = False
_CUDA_DLL_DIRS_ADDED: list[str] = []


def _iter_nvidia_package_roots() -> list[Path]:
    import sys
    import site

    roots: list[Path] = []
    try:
        for entry in list(sys.path) + list(site.getsitepackages()) + [site.getusersitepackages()]:
            if not entry:
                continue
            candidate = Path(entry) / "nvidia"
            if candidate.is_dir():
                roots.append(candidate)
    except Exception:  # noqa: BLE001
        pass
    try:
        exe = Path(os.environ.get("SO_HIGHLIGHT_PYTHON") or sys.executable)
        for base in (exe.parent, exe.parent.parent):
            candidate = base / "Lib" / "site-packages" / "nvidia"
            if candidate.is_dir():
                roots.append(candidate)
    except Exception:  # noqa: BLE001
        pass
    # 重複除去（順序維持）
    uniq: list[Path] = []
    seen: set[str] = set()
    for root in roots:
        key = str(root.resolve()) if root.exists() else str(root)
        if key in seen:
            continue
        seen.add(key)
        uniq.append(root)
    return uniq


def ensure_windows_cuda_dll_dirs() -> list[str]:
    """pip の nvidia-* にある DLL を Python/CTR から見えるようにする。

    PowerShell で cublas OK でも、Explorer 起動の Electron は古い PATH のまま
    になりがち。add_dll_directory + PATH 先頭追加で回避する。
    """
    global _CUDA_DLL_DIRS_READY, _CUDA_DLL_DIRS_ADDED
    if os.name != "nt":
        return []
    if _CUDA_DLL_DIRS_READY:
        return list(_CUDA_DLL_DIRS_ADDED)

    import sys

    dll_names = (
        "cublas64_12.dll",
        "cublas64_11.dll",
        "cudnn_ops64_9.dll",
        "cudnn64_9.dll",
        "cudart64_12.dll",
    )
    dirs: list[str] = []
    for root in _iter_nvidia_package_roots():
        try:
            for name in dll_names:
                for hit in root.rglob(name):
                    parent = str(hit.parent)
                    if parent not in dirs:
                        dirs.append(parent)
        except Exception:  # noqa: BLE001
            continue

    added: list[str] = []
    path_prefix: list[str] = []
    for directory in dirs:
        try:
            if hasattr(os, "add_dll_directory"):
                os.add_dll_directory(directory)
            path_prefix.append(directory)
            added.append(directory)
        except Exception:  # noqa: BLE001
            continue
    if path_prefix:
        current = os.environ.get("PATH", "")
        os.environ["PATH"] = os.pathsep.join(path_prefix + [current]) if current else os.pathsep.join(path_prefix)

    _CUDA_DLL_DIRS_ADDED = added
    _CUDA_DLL_DIRS_READY = True
    return list(added)


def windows_cublas_loadable() -> tuple[bool, str]:
    """Windows では compute_types が出ても cublas DLL が無いと推論で落ちる。"""
    if os.name != "nt":
        return True, "non-windows"
    added = ensure_windows_cuda_dll_dirs()
    try:
        import ctypes
    except Exception as error:  # noqa: BLE001
        return False, f"ctypes 不可: {error}"

    # 名前解決（PATH / add_dll_directory 後）
    for name in ("cublas64_12.dll", "cublas64_11.dll"):
        try:
            ctypes.WinDLL(name)
            extra = f", dll_dirs={len(added)}" if added else ""
            return True, f"{name} OK{extra}"
        except OSError:
            continue

    # フルパスで再試行
    for root in _iter_nvidia_package_roots():
        for name in ("cublas64_12.dll", "cublas64_11.dll"):
            try:
                hits = list(root.rglob(name))
            except Exception:  # noqa: BLE001
                continue
            for hit in hits:
                try:
                    ctypes.WinDLL(str(hit))
                    return True, f"{hit.name} OK (fullpath)"
                except OSError:
                    continue

    return False, (
        "cublas64_12.dll をロードできません。"
        " pip の nvidia-cublas-cu12 をアプリと同じ Python に入れ、"
        " SO Highlight を再起動してください"
        + (f"（探索した dll_dirs={len(added)}）" if added else "（nvidia パッケージ未検出）")
    )


def is_cuda_library_error(error: BaseException | str) -> bool:
    text = str(error).lower()
    needles = (
        "cublas",
        "cudnn",
        "cublas64",
        "cudnn_",
        "cuda_error",
        "nvrtc",
        "cannot be loaded",
        "not found or cannot be loaded",
    )
    return any(item in text for item in needles)


def cuda_runtime_detail() -> dict[str, Any]:
    """Probe CUDA readiness beyond device count (cuDNN/cuBLAS matter on Windows)."""
    ensure_windows_cuda_dll_dirs()
    detail: dict[str, Any] = {
        "cuda_device_count": 0,
        "supported_compute_types": [],
        "ok": False,
        "message": "CUDA 未検出",
        "cublas_ok": None,
        "cublas_detail": None,
        "cuda_dll_dirs": list(_CUDA_DLL_DIRS_ADDED),
    }
    try:
        import ctranslate2  # type: ignore

        count = int(ctranslate2.get_cuda_device_count())
        detail["cuda_device_count"] = count
        if count <= 0:
            detail["message"] = "CUDA デバイスなし"
            return detail
        try:
            types = sorted(ctranslate2.get_supported_compute_types("cuda"))
        except Exception as error:  # noqa: BLE001
            detail["message"] = f"compute_types 取得失敗: {error}"
            return detail
        detail["supported_compute_types"] = [str(item) for item in types]
        if not types:
            detail["message"] = (
                "CUDA デバイスはあるが compute_types が空です。"
                " Windows では cuBLAS / cuDNN が PATH に無いことが多いです。"
            )
            return detail
        cublas_ok, cublas_detail = windows_cublas_loadable()
        detail["cublas_ok"] = cublas_ok
        detail["cublas_detail"] = cublas_detail
        if not cublas_ok:
            detail["message"] = (
                f"CUDA デバイスはあるが cuBLAS 不可: {cublas_detail}"
            )
            return detail
        detail["ok"] = True
        detail["message"] = (
            f"CUDA OK ({count} device, types={','.join(detail['supported_compute_types'])}"
            f", {cublas_detail})"
        )
        return detail
    except Exception as error:  # noqa: BLE001
        detail["message"] = f"CUDA プローブ失敗: {error}"
        return detail


def actual_whisper_device(model: Any) -> str | None:
    inner = getattr(model, "model", None)
    if inner is None:
        return None
    device = getattr(inner, "device", None)
    return str(device) if device is not None else None


def resolve_device_and_compute(
    settings: Mapping[str, Any],
) -> tuple[str, str, bool]:
    """Return (device, compute_type, fallback_used)."""
    preferred = str(settings.get("device") or "auto").strip().lower()
    compute_pref = str(settings.get("compute_type") or "auto").strip().lower()
    runtime = cuda_runtime_detail()
    cuda_ok = bool(runtime.get("ok"))

    fallback = False
    if preferred == "cpu":
        device = "cpu"
    elif preferred == "cuda":
        if cuda_ok:
            device = "cuda"
        else:
            device = "cpu"
            fallback = True
    else:
        device = "cuda" if cuda_ok else "cpu"
        if not cuda_ok and runtime.get("cuda_device_count", 0) > 0:
            # デバイスはあるが runtime 不完全 → CPU。呼び出し側で message を見られるよう fallback
            fallback = True

    if compute_pref in {"", "auto"}:
        compute_type = "float16" if device == "cuda" else "int8"
        supported = runtime.get("supported_compute_types") or []
        if device == "cuda" and supported and "float16" not in supported:
            if "int8_float16" in supported:
                compute_type = "int8_float16"
            elif "float32" in supported:
                compute_type = "float32"
            elif "int8" in supported:
                compute_type = "int8"
    else:
        compute_type = compute_pref
    return device, compute_type, fallback


class WhisperBackend(Protocol):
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
        ...


class StubWhisper:
    """Deterministic stub used when models are unavailable or in tests."""

    def __init__(self, reason: str = "stub"):
        self.reason = reason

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
        del language, wav_path, vad_filter, vad_threshold, initial_prompt
        del condition_on_previous_text, word_timestamps
        del hallucination_silence_threshold, compression_ratio_threshold
        del no_speech_threshold, log_prob_threshold
        del speaker, enrollment_wav, vocabulary, mode
        results = [
            {
                "start_sec": 0.0,
                "end_sec": 1.0,
                "text": f"[stub] {self.reason}",
            }
        ]
        if on_segment is not None:
            on_segment(1.0)
        return results


class FasterWhisperBackend:
    def __init__(
        self,
        model_name: str = "base",
        model_path: str | None = None,
        *,
        device: str = "cpu",
        compute_type: str = "int8",
    ):
        from faster_whisper import WhisperModel  # type: ignore

        kwargs: dict[str, Any] = {
            "device": device,
            "compute_type": compute_type,
        }
        if model_path:
            root = Path(model_path)
            if root.is_dir():
                kwargs["download_root"] = str(root)
        self.device = device
        self.compute_type = compute_type
        self._model = WhisperModel(model_name, **kwargs)
        actual = actual_whisper_device(self._model)
        if actual:
            self.device = actual
        # device=cuda 指定なのに実体が cpu なら明示（モニタで分かる）
        self.device_mismatch = (
            str(device).lower().startswith("cuda")
            and str(self.device).lower() == "cpu"
        )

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
        del speaker, enrollment_wav, vocabulary, mode
        options = build_transcribe_kwargs(
            language,
            vad_filter=vad_filter,
            vad_threshold=vad_threshold,
            initial_prompt=initial_prompt,
            condition_on_previous_text=condition_on_previous_text,
            word_timestamps=word_timestamps,
            hallucination_silence_threshold=hallucination_silence_threshold,
            compression_ratio_threshold=compression_ratio_threshold,
            no_speech_threshold=no_speech_threshold,
            log_prob_threshold=log_prob_threshold,
        )
        from .subtitle_timing import words_to_segments

        segments, _info = self._model.transcribe(wav_path, **options)
        results: list[dict[str, Any]] = []
        last_emit = 0.0
        for segment in segments:
            text = (segment.text or "").strip()
            if not text:
                continue
            words = getattr(segment, "words", None) or None
            if word_timestamps and words:
                chunks = []
                for word in words:
                    wtext = (getattr(word, "word", None) or getattr(word, "text", None) or "").strip()
                    if not wtext:
                        continue
                    ws = getattr(word, "start", None)
                    we = getattr(word, "end", None)
                    if ws is None or we is None:
                        continue
                    chunks.append({"text": wtext, "timestamp": (float(ws), float(we))})
                pieces = words_to_segments(chunks) if chunks else []
                if not pieces:
                    start_sec, end_sec = segment_time_bounds(segment)
                    pieces = [{"start_sec": start_sec, "end_sec": end_sec, "text": text}]
            else:
                start_sec, end_sec = segment_time_bounds(segment)
                pieces = [{"start_sec": start_sec, "end_sec": end_sec, "text": text}]
            for item in pieces:
                end_sec = float(item["end_sec"])
                if on_segment is not None and (end_sec - last_emit) >= 2.0:
                    on_segment(end_sec)
                    last_emit = end_sec
                results.append(
                    {
                        "start_sec": float(item["start_sec"]),
                        "end_sec": end_sec,
                        "text": item["text"],
                    }
                )
        if on_segment is not None and results:
            on_segment(float(results[-1]["end_sec"]))
        return results


def create_whisper_backend(
    settings: Mapping[str, Any],
    on_log: Callable[..., None] | None = None,
) -> tuple[WhisperBackend, dict[str, Any]]:
    """Return (backend, meta). meta includes backend name and stub_reason when stubbed."""
    def _emit(level: str, event: str, **data: Any) -> None:
        if on_log is None:
            return
        try:
            on_log(level, event, **data)
        except Exception:  # noqa: BLE001
            return

    if os.environ.get("SO_HIGHLIGHT_WHISPER_STUB") == "1":
        reason = "SO_HIGHLIGHT_WHISPER_STUB=1（テスト用スタブ）"
        device, compute_type, fallback = resolve_device_and_compute(settings)
        return StubWhisper(reason), {
            "backend": "StubWhisper",
            "stub_reason": reason,
            "device": device,
            "compute_type": compute_type,
            "device_fallback": fallback,
        }

    model_name = str(settings.get("model") or "base")
    model_path = settings.get("model_path")
    device, compute_type, fallback = resolve_device_and_compute(settings)

    # Haas-ja-v1.5（実験オプション）
    from .haas_runner import HaasBackend, is_haas_model

    if is_haas_model(model_name):
        # NeMo 直結はシステム Python 汚染リスクあり。ONNX 再有効化までスタブ。
        # 環境変数 SO_HIGHLIGHT_HAAS_ENABLE=1 は開発用の明示オプトインのみ。
        haas_enabled = os.environ.get("SO_HIGHLIGHT_HAAS_ENABLE") == "1"
        if not haas_enabled:
            reason = (
                "Haas は一時無効（ONNX+専用venv 実装待ち）。"
                "Cohere / Whisper に切り替えてください。"
            )
            _emit("warn", "haas_disabled", model=model_name)
            return StubWhisper(reason), {
                "backend": "StubWhisper",
                "stub_reason": reason,
                "device": "cpu",
                "compute_type": "float32",
                "device_fallback": True,
                "device_fallback_reason": reason,
            }
        try:
            device_pref = str(settings.get("device") or "auto").lower()
            haas_device = "auto" if device_pref in {"", "auto"} else device
            _emit("info", "haas_model_load_start", model=model_name, device=haas_device)
            haas_mode = settings.get("haas_mode")
            backend = HaasBackend(
                model_id=model_name,
                model_path=str(model_path) if model_path else None,
                device=haas_device,
                vocabulary=settings.get("haas_vocabulary"),
                mode=None if haas_mode in (None, "", "default") else str(haas_mode),
            )
            _emit(
                "info",
                "haas_model_load_end",
                model=model_name,
                device=backend.device,
                compute_type=backend.compute_type,
            )
            return backend, {
                "backend": "HaasBackend",
                "stub_reason": None,
                "device": backend.device,
                "compute_type": backend.compute_type,
                "device_fallback": fallback or bool(getattr(backend, "device_mismatch", False)),
                "device_fallback_reason": (
                    "CUDA 指定だが利用不可のため別デバイス"
                    if device == "cuda" and not str(backend.device).startswith("cuda")
                    else None
                ),
                "cuda_runtime": None,
                "cuda_compute_types": [],
            }
        except Exception as haas_error:  # noqa: BLE001
            reason = f"Haas 初期化失敗: {haas_error}"
            _emit("warn", "haas_model_load_failed", error=str(haas_error))
            return StubWhisper(reason), {
                "backend": "StubWhisper",
                "stub_reason": reason,
                "device": "cpu",
                "compute_type": "float32",
                "device_fallback": True,
                "device_fallback_reason": str(haas_error),
            }

    # Cohere Transcribe 2（実験オプション）
    from .cohere_runner import CohereBackend, is_cohere_model

    if is_cohere_model(model_name):
        try:
            _emit("info", "cohere_model_load_start", model=model_name, device=device)
            backend = CohereBackend(
                model_id=model_name,
                model_path=str(model_path) if model_path else None,
                device=device,
            )
            _emit(
                "info",
                "cohere_model_load_end",
                model=model_name,
                device=backend.device,
                compute_type=backend.compute_type,
            )
            return backend, {
                "backend": "CohereBackend",
                "stub_reason": None,
                "device": backend.device,
                "compute_type": backend.compute_type,
                "device_fallback": fallback or (device == "cuda" and backend.device != "cuda"),
                "device_fallback_reason": (
                    "CUDA 指定だが torch.cuda 不可のため CPU"
                    if device == "cuda" and backend.device != "cuda"
                    else None
                ),
                "cuda_runtime": None,
                "cuda_compute_types": [],
            }
        except Exception as cohere_error:  # noqa: BLE001
            reason = f"Cohere 初期化失敗: {cohere_error}"
            _emit("warn", "cohere_model_load_failed", error=str(cohere_error))
            return StubWhisper(reason), {
                "backend": "StubWhisper",
                "stub_reason": reason,
                "device": "cpu",
                "compute_type": "float32",
                "device_fallback": True,
                "device_fallback_reason": str(cohere_error),
            }

    runtime = cuda_runtime_detail()
    _emit(
        "info",
        "cuda_runtime",
        ok=bool(runtime.get("ok")),
        device_count=runtime.get("cuda_device_count"),
        compute_types=runtime.get("supported_compute_types") or [],
        message=runtime.get("message"),
        cublas_ok=runtime.get("cublas_ok"),
        cublas_detail=runtime.get("cublas_detail"),
        cuda_dll_dirs=runtime.get("cuda_dll_dirs") or [],
        resolved_device=device,
        resolved_compute_type=compute_type,
        fallback=fallback,
    )

    def _try_create(dev: str, ctype: str) -> FasterWhisperBackend:
        return FasterWhisperBackend(
            model_name=model_name,
            model_path=model_path,
            device=dev,
            compute_type=ctype,
        )

    def _meta(backend: FasterWhisperBackend, *, fallback_flag: bool, reason: str | None = None) -> dict[str, Any]:
        return {
            "backend": "FasterWhisperBackend",
            "stub_reason": None,
            "device": backend.device,
            "compute_type": backend.compute_type,
            "device_fallback": fallback_flag or bool(getattr(backend, "device_mismatch", False)),
            "device_fallback_reason": reason,
            "cuda_runtime": runtime.get("message"),
            "cuda_compute_types": runtime.get("supported_compute_types") or [],
        }

    try:
        _emit("info", "whisper_model_load_start", model=model_name, device=device, compute_type=compute_type)
        backend = _try_create(device, compute_type)
        reason = None
        if getattr(backend, "device_mismatch", False):
            reason = "WhisperModel が cuda 指定でも cpu で初期化された（cuDNN/cuBLAS 不足の可能性）"
            _emit("warn", "whisper_device_mismatch", requested=device, actual=backend.device)
        _emit(
            "info",
            "whisper_model_load_end",
            model=model_name,
            device=backend.device,
            compute_type=backend.compute_type,
        )
        return backend, _meta(backend, fallback_flag=fallback, reason=reason)
    except Exception as first_error:  # noqa: BLE001
        _emit("warn", "whisper_model_load_failed", error=str(first_error), device=device)
        if device == "cuda":
            try:
                backend = _try_create("cpu", "int8")
                return backend, _meta(
                    backend,
                    fallback_flag=True,
                    reason=str(first_error),
                )
            except Exception as second_error:  # noqa: BLE001
                reason = f"Whisper初期化失敗: {second_error}"
                return StubWhisper(reason), {
                    "backend": "StubWhisper",
                    "stub_reason": reason,
                    "device": "cpu",
                    "compute_type": "int8",
                    "device_fallback": True,
                    "cuda_runtime": runtime.get("message"),
                }
        reason = f"Whisper初期化失敗: {first_error}"
        return StubWhisper(reason), {
            "backend": "StubWhisper",
            "stub_reason": reason,
            "device": device,
            "compute_type": compute_type,
            "device_fallback": fallback,
            "cuda_runtime": runtime.get("message"),
        }


def attach_transcripts(
    candidates: Sequence[Mapping[str, Any]],
    track_segments: Mapping[int, Sequence[Mapping[str, Any]]],
    track_labels: Mapping[str, str] | Mapping[int, str],
) -> list[dict[str, Any]]:
    enriched: list[dict[str, Any]] = []
    for candidate in candidates:
        start = float(candidate["start_sec"])
        end = float(candidate["end_sec"])
        transcripts: list[dict[str, Any]] = []
        for track, segments in track_segments.items():
            label = (
                track_labels.get(str(track))
                or track_labels.get(track)
                or f"トラック{track}"
            )
            for segment in segments:
                seg_start = start + float(segment["start_sec"])
                seg_end = start + float(segment["end_sec"])
                if seg_end < start or seg_start > end:
                    continue
                transcripts.append(
                    {
                        "track": int(track),
                        "label": label,
                        "start_sec": round(max(start, seg_start), 3),
                        "end_sec": round(min(end, seg_end), 3),
                        "text": segment["text"],
                    }
                )
        transcripts.sort(key=lambda item: float(item["start_sec"]))
        next_candidate = dict(candidate)
        next_candidate["transcripts"] = transcripts
        enriched.append(next_candidate)
    return enriched
