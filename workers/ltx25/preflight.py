"""No-inference container preflight for the LTX-2.5 worker.

This script checks software/runtime wiring and optional mounted model files.
It does not load model weights, contact Hugging Face, access R2, or run inference.
"""
from __future__ import annotations

import importlib
import os
import shutil
import sys
from pathlib import Path


def main() -> int:
    checks = {}

    checks["python_3_12_plus"] = sys.version_info >= (3, 12)
    for module in ("torch", "ltx_pipelines", "runpod", "boto3"):
        try:
            importlib.import_module(module)
            checks[f"import_{module}"] = True
        except Exception as exc:
            checks[f"import_{module}"] = f"FAILED: {type(exc).__name__}: {exc}"

    checks["ffmpeg"] = bool(shutil.which("ffmpeg"))
    checks["ffprobe"] = bool(shutil.which("ffprobe"))

    model_dir = Path(os.getenv("LTX25_MODEL_DIR", "/runpod-volume/huggingface-cache/hub/models--Lightricks--LTX-2.5/snapshots"))
    checks["model_directory_exists"] = model_dir.is_dir()
    try:
        from model_loader import inspect_model_pack
        checks["model_pack_ready"] = inspect_model_pack(model_dir)["ready"]
    except Exception as exc:
        checks["model_pack_ready"] = f"FAILED: {type(exc).__name__}: {exc}"
    checks["pilot_switch_default_off"] = os.getenv("LTX25_PILOT_ENABLED", "false").lower() != "true"

    for name, value in checks.items():
        print(f"{name}: {value}")

    # Missing weights are expected before the gated Hugging Face download.
    # A missing module/binary is a software-preflight failure.
    software_failures = [
        name for name, value in checks.items()
        if isinstance(value, str) and value.startswith("FAILED")
    ]
    software_failures += [name for name in ("ffmpeg", "ffprobe") if not checks[name]]
    return 1 if software_failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
