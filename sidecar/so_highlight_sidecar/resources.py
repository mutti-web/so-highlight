"""Release GPU / interpreter resources after analysis (F20)."""

from __future__ import annotations

import gc
from typing import Any


def release_compute_resources() -> dict[str, Any]:
    """Best-effort cleanup. Never raises to callers."""
    result: dict[str, Any] = {"gc": False, "cuda_empty_cache": False}
    try:
        gc.collect()
        result["gc"] = True
    except Exception:  # noqa: BLE001
        return result

    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            result["cuda_empty_cache"] = True
    except Exception:  # noqa: BLE001
        # torch 未導入・CUDA 不可は正常
        pass
    return result
