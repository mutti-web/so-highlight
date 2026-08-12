"""Optional smoke for bench harness (enable with SO_HIGHLIGHT_BENCH=1)."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.slow
def test_bench_full_transcript_stub_smoke():
    if os.environ.get("SO_HIGHLIGHT_BENCH") != "1":
        pytest.skip("SO_HIGHLIGHT_BENCH=1 のときだけ実行")
    py = ROOT / "sidecar" / ".venv" / "bin" / "python"
    if not py.is_file():
        py = Path(sys.executable)
    cmd = [
        str(py),
        str(ROOT / "scripts" / "bench_full_transcript.py"),
        "--stub",
        "--force-reextract",
        "--out-dir",
        str(ROOT / ".bench" / "full_transcript_pytest"),
    ]
    env = {**os.environ, "PYTHONPATH": str(ROOT / "sidecar")}
    result = subprocess.run(cmd, cwd=str(ROOT), env=env, capture_output=True, text=True)
    assert result.returncode == 0, result.stdout + "\n" + result.stderr
