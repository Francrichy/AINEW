"""No-inference container and runtime preflight for the LTX-2.5 worker.

This script checks software/runtime wiring and optional mounted model files.
It does not load model weights, contact Hugging Face, access R2, or run inference.
"""
from __future__ import annotations

import importlib
import os
import shutil
import sys
from pathlib import Path


def _system_memory_gib() -> float | None:
    """Return Linux host memory in GiB when sysconf is available."""
    try:
        pages = os.sysconf("SC_PHYS_PAGES")
        page_size = os.sysconf("SC_PAGE_SIZE")
        return round((pages * page_size) / (1024 ** 3), 2)
    except (AttributeError, OSError, ValueError):
        return None


def main() -> int:
    checks = {}

    python_ok = sys.version_info >= (3, 12)
    checks["python_version"] = sys.version.split()[0]
    checks["python_3_12_plus"] = python_ok

    torch_module = None
    for module in ("torch", "ltx_pipelines", "runpod", "boto3"):
        try:
            imported = importlib.import_module(module)
            checks[f"import_{module}"] = True
            if module == "torch":
                torch_module = imported
        except Exception as exc:
            checks[f"import_{module}"] = f"FAILED: {type(exc).__name__}: {exc}"

    checks["system_memory_gib"] = _system_memory_gib()
    if torch_module is not None:
        try:
            cuda_available = bool(torch_module.cuda.is_available())
            checks["cuda_available"] = cuda_available
            if cuda_available:
                device = torch_module.cuda.get_device_properties(0)
                checks["gpu_name"] = device.name
                checks["gpu_vram_gib"] = round(device.total_memory / (1024 ** 3), 2)
            else:
                checks["gpu_name"] = "not detected (expected in CPU-only build checks)"
                checks["gpu_vram_gib"] = None
        except Exception as exc:
            checks["cuda_probe"] = f"FAILED: {type(exc).__name__}: {exc}"

    checks["ffmpeg"] = bool(shutil.which("ffmpeg"))
    checks["ffprobe"] = bool(shutil.which("ffprobe"))

    model_dir = Path(os.getenv("LTX25_MODEL_DIR", "/runpod-volume/huggingface-cache/hub/models--Lightricks--LTX-2.5/snapshots"))
    checks["model_directory_exists"] = model_dir.is_dir()
    try:
        from model_loader import inspect_model_pack
        checks["model_pack_ready"] = inspect_model_pack(model_dir)["ready"]
    except Exception as exc:
        checks["model_pack_ready"] = f"FAILED: {type(exc).__name__}: {exc}"

    cache_parent = model_dir.parent
    if cache_parent.exists():
        usage = shutil.disk_usage(cache_parent)
        checks["model_cache_free_gib"] = round(usage.free / (1024 ** 3), 2)
    else:
        checks["model_cache_free_gib"] = None

    checks["pilot_switch_default_off"] = os.getenv("LTX25_PILOT_ENABLED", "false").lower() != "true"

    for name, value in checks.items():
        print(f"{name}: {value}")

    # Missing weights/GPU are expected before the paid GPU pilot.
    # Python version, missing software imports, and missing media binaries are failures.
    software_failures = [
        name for name, value in checks.items()
        if isinstance(value, str) and value.startswith("FAILED")
    ]
    if not python_ok:
        software_failures.append("python_3_12_plus")
    software_failures += [name for name in ("ffmpeg", "ffprobe") if not checks[name]]
    return 1 if software_failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
