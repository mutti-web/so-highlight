"""Haas ONNX worker (dedicated venv). Invoked as a subprocess — never touches Cohere Python.

Usage:
  python -m so_highlight_sidecar.haas_onnx_worker transcribe \\
    --model-dir DIR --wav PATH [--enroll PATH] [--vocab-json PATH] [--mode MODE]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def _ensure_haas_repo_on_path(repo_root: Path) -> None:
    root = repo_root.resolve()
    if not (root / "ondevice").is_dir():
        raise SystemExit(f"Haas ondevice が見つかりません: {root}")
    text = str(root)
    if text not in sys.path:
        sys.path.insert(0, text)


def _load_wav_mono_16k(path: Path, sample_rate: int = 16000):
    import numpy as np
    import soundfile as sf

    data, sr = sf.read(str(path), dtype="float32")
    if getattr(data, "ndim", 1) > 1:
        data = data.mean(axis=1)
    data = np.ascontiguousarray(data, dtype=np.float32)
    if int(sr) == int(sample_rate):
        return data
    # 線形リサンプル（依存追加を避ける）
    if data.size == 0:
        return data
    duration = data.size / float(sr)
    n_out = max(1, int(round(duration * sample_rate)))
    x_old = np.linspace(0.0, 1.0, num=data.size, endpoint=False, dtype=np.float64)
    x_new = np.linspace(0.0, 1.0, num=n_out, endpoint=False, dtype=np.float64)
    return np.ascontiguousarray(np.interp(x_new, x_old, data).astype(np.float32))


def _build_vocabulary(raw):
    from ondevice.onnx.boosting import Vocabulary

    if not raw:
        return None
    if isinstance(raw, dict):
        words = {
            str(k): (v if isinstance(v, (list, tuple)) else [v])
            for k, v in raw.items()
            if str(k).strip()
        }
        return Vocabulary(words) if words else None
    if isinstance(raw, list):
        entries: list[str] = []
        words: dict[str, list[str]] = {}
        for item in raw:
            if isinstance(item, str):
                entries.append(item)
            elif isinstance(item, dict) and item.get("text"):
                text = str(item["text"]).strip()
                readings = item.get("readings") or []
                if isinstance(readings, str):
                    readings = [readings]
                words[text] = [str(r).strip() for r in readings if str(r).strip()]
        if words:
            return Vocabulary(words)
        if entries:
            return Vocabulary.parse(entries)
    return None


def cmd_transcribe(args: argparse.Namespace) -> int:
    _ensure_haas_repo_on_path(Path(args.haas_repo))
    from ondevice.common.live import LiveSession, PhraseConfig
    from ondevice.onnx.run import OnnxTranscriber

    model_dir = Path(args.model_dir)
    if not (model_dir / "config.json").is_file():
        # models/haas-ja-v1.5/Haas-ja-v1.5-int8
        candidates = sorted(model_dir.glob("Haas-ja-v1.5-*"))
        picked = None
        for cand in candidates:
            if (cand / "config.json").is_file():
                picked = cand
                if "int8" in cand.name:
                    break
        if picked is None:
            raise SystemExit(f"ONNX モデルディレクトリが見つかりません: {model_dir}")
        model_dir = picked

    provider = args.provider or "auto"
    asr = OnnxTranscriber(model_dir, provider=provider)
    sample_rate = int(asr.config.get("sample_rate") or 16000)
    audio = _load_wav_mono_16k(Path(args.wav), sample_rate)

    speaker = None
    if args.enroll:
        enroll = _load_wav_mono_16k(Path(args.enroll), sample_rate)
        speaker = asr.voiceprint(enroll)

    vocabulary = None
    if args.vocab_json:
        vocabulary = _build_vocabulary(json.loads(Path(args.vocab_json).read_text(encoding="utf-8")))

    mode = (args.mode or "").strip() or None
    pause = float(args.pause_seconds)

    def read_phrase(phrase_audio):
        return asr.transcribe(
            phrase_audio,
            mode=mode,
            speaker=speaker,
            vocabulary=vocabulary,
        )

    live = LiveSession(
        read_phrase,
        method="draft",
        phrases=PhraseConfig(pause_seconds=pause),
        read_interval=None,
    )
    push = sample_rate  # 1 s
    for start in range(0, audio.size, push):
        live.push(audio[start : start + push])
        while live.step():
            pass
    live.flush()

    segments = []
    for phrase in live.phrases:
        text = str(phrase.text or "").strip()
        if not text:
            continue
        start = float(phrase.start_seconds)
        end = float(phrase.end_seconds)
        if end < start:
            end = start
        segments.append({"start_sec": start, "end_sec": end, "text": text})

    if not segments:
        text = str(live.text or "").strip()
        if text:
            duration = float(audio.size) / float(sample_rate)
            segments = [{"start_sec": 0.0, "end_sec": max(duration, 0.1), "text": text}]

    print(json.dumps({"ok": True, "segments": segments, "model_dir": str(model_dir)}, ensure_ascii=False))
    return 0


def cmd_ping(args: argparse.Namespace) -> int:
    _ensure_haas_repo_on_path(Path(args.haas_repo))
    import numpy  # noqa: F401
    import onnxruntime  # noqa: F401
    import soundfile  # noqa: F401
    from ondevice.onnx.run import OnnxTranscriber  # noqa: F401

    print(json.dumps({"ok": True, "onnxruntime": onnxruntime.__version__}, ensure_ascii=False))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Haas ONNX worker (isolated venv)")
    parser.add_argument("--haas-repo", required=True, help="Path to Haas-ASR checkout (has ondevice/)")
    sub = parser.add_subparsers(dest="cmd", required=True)

    ping = sub.add_parser("ping")
    ping.set_defaults(func=cmd_ping)

    tr = sub.add_parser("transcribe")
    tr.add_argument("--model-dir", required=True)
    tr.add_argument("--wav", required=True)
    tr.add_argument("--enroll", default=None)
    tr.add_argument("--vocab-json", default=None)
    tr.add_argument("--mode", default=None)
    tr.add_argument("--provider", default="auto")
    tr.add_argument("--pause-seconds", type=float, default=0.8)
    tr.set_defaults(func=cmd_transcribe)

    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except Exception as error:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
