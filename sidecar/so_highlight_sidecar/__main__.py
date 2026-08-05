import json
import sys
from collections.abc import Mapping
from typing import Any

from . import __version__
from .pipeline import analyze_job, transcribe_full_job
from .whisper_runner import ensure_windows_cuda_dll_dirs


# Electron 経由の Python は User PATH 更新を拾えないことがあるため、起動時に DLL 探索パスを足す
ensure_windows_cuda_dll_dirs()


def handle_message(message: Mapping[str, Any]) -> dict[str, Any]:
    request_id = message.get("id")
    command = message.get("cmd")

    if command == "ping":
        return {
            "id": request_id,
            "ok": True,
            "version": __version__,
        }

    if command in {"analyze", "transcribe_full"}:
        try:
            def on_progress(progress: Mapping[str, Any]) -> None:
                write_response(
                    {
                        "id": request_id,
                        "type": "progress",
                        "progress": dict(progress),
                    }
                )

            def on_log(level: str, event: str, **data: Any) -> None:
                write_response(
                    {
                        "id": request_id,
                        "type": "log",
                        "level": level or "info",
                        "event": event or "sidecar_log",
                        "data": data,
                    }
                )

            runner = analyze_job if command == "analyze" else transcribe_full_job
            result = runner(message, on_progress=on_progress, on_log=on_log)
            return {
                "id": request_id,
                "ok": True,
                **result,
            }
        except Exception as error:  # noqa: BLE001 - surface to Electron
            return {
                "id": request_id,
                "ok": False,
                "error": {
                    "code": "analyze_failed" if command == "analyze" else "transcribe_full_failed",
                    "message": str(error),
                },
            }

    return {
        "id": request_id,
        "ok": False,
        "error": {
            "code": "unknown_command",
            "message": f"Unsupported command: {command}",
        },
    }


def write_response(response: Mapping[str, Any]) -> None:
    sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main() -> None:
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue

        try:
            message = json.loads(line)
            if not isinstance(message, dict):
                raise ValueError("Request must be a JSON object")
            response = handle_message(message)
        except (json.JSONDecodeError, ValueError) as error:
            response = {
                "id": None,
                "ok": False,
                "error": {
                    "code": "invalid_request",
                    "message": str(error),
                },
            }
        write_response(response)


if __name__ == "__main__":
    main()
