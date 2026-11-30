"""CPU-safe request contract for the isolated LTX-2.5 Serverless adapter.

This is deliberately a preflight stub: it does not import RunPod, CUDA, PyTorch,
download model weights, or submit inference. Replace the final NotImplementedError
only after the real LTX pipeline has been integrated and tested.
"""
from __future__ import annotations

import os
from typing import Any

ALLOWED_DURATIONS = {6, 8, 10}
MAX_PROMPT_CHARS = 4000


def validate_job(job: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(job, dict):
        raise ValueError("Job payload must be a JSON object.")

    prompt = job.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        raise ValueError("A non-empty prompt is required.")
    if len(prompt) > MAX_PROMPT_CHARS:
        raise ValueError(f"Prompt must be {MAX_PROMPT_CHARS} characters or fewer.")

    duration = job.get("duration_seconds", 6)
    if isinstance(duration, bool) or not isinstance(duration, int):
        raise ValueError("duration_seconds must be an integer.")
    if duration not in ALLOWED_DURATIONS:
        raise ValueError("duration_seconds must be 6, 8, or 10 for this pilot.")

    aspect_ratio = job.get("aspect_ratio", "16:9")
    if aspect_ratio not in {"16:9", "9:16", "1:1"}:
        raise ValueError("aspect_ratio must be 16:9, 9:16, or 1:1.")

    quality = job.get("quality", "standard")
    if quality not in {"standard", "high"}:
        raise ValueError("quality must be standard or high.")

    return {
        "prompt": prompt.strip(),
        "duration_seconds": duration,
        "aspect_ratio": aspect_ratio,
        "quality": quality,
    }


def handler(event: dict[str, Any]) -> dict[str, Any]:
    """RunPod-compatible handler shape; inference intentionally remains disabled."""
    try:
        job = validate_job(event.get("input", event))
    except (AttributeError, ValueError) as exc:
        return {"status": "error", "code": "INVALID_INPUT", "message": str(exc)}

    if os.getenv("LTX25_PILOT_ENABLED", "false").lower() != "true":
        return {
            "status": "blocked",
            "code": "PILOT_DISABLED",
            "message": "LTX-2.5 pilot inference is disabled until endpoint and billing checks are complete.",
        }

    return {
        "status": "not_ready",
        "code": "INFERENCE_NOT_IMPLEMENTED",
        "message": "Request validated. The LTX-2.5 model pipeline is not connected yet.",
        "validated_input": job,
    }
