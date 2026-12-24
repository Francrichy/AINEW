"""Cloud Run Jobs entrypoint for one isolated LTX-2.5 render.

The backend supplies a per-execution JSON payload and callback URL as Cloud Run
container overrides. R2 credentials and the callback HMAC secret are configured
on the Job itself; neither is included in the override payload.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import sys
import time
import urllib.error
import urllib.request

from handler import handler


def _callback(event: dict) -> None:
    url = os.getenv("LTX25_CALLBACK_URL", "").strip()
    secret = os.getenv("LTX25_CALLBACK_SECRET", "").encode("utf-8")
    if not url.startswith("https://") or len(secret) < 32:
        raise RuntimeError("Secure LTX callback URL/secret is not configured.")

    body = json.dumps(event, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    timestamp = str(int(time.time()))
    digest = hmac.new(secret, timestamp.encode() + b"." + body, hashlib.sha256).hexdigest()
    request = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "X-LTX-Timestamp": timestamp,
            "X-LTX-Signature": "sha256=" + digest,
        },
        method="POST",
    )
    last_error = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=15) as response:
                if 200 <= response.status < 300:
                    return
                raise RuntimeError("LTX callback returned HTTP " + str(response.status))
        except Exception as exc:
            last_error = exc
            if attempt < 2:
                time.sleep(2 ** attempt)
    raise RuntimeError("LTX callback delivery failed after retries: " + type(last_error).__name__)


def main() -> int:
    raw = os.getenv("LTX25_JOB_PAYLOAD", "")
    if not raw or len(raw) > 12000:
        raise RuntimeError("LTX25_JOB_PAYLOAD is missing or exceeds the allowed size.")
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError:
        raise RuntimeError("LTX25_JOB_PAYLOAD is not valid JSON.") from None
    if not isinstance(payload, dict):
        raise RuntimeError("LTX25_JOB_PAYLOAD must be a JSON object.")

    job_id = payload.get("job_id")
    if not isinstance(job_id, str) or not job_id:
        raise RuntimeError("LTX job ID is missing.")

    execution = os.getenv("CLOUD_RUN_EXECUTION", "")
    _callback({
        "job_id": job_id,
        "phase": "generating",
        "execution": execution,
    })

    result = handler({"input": payload})
    status = "completed" if result.get("status") == "completed" else "failed"
    _callback({
        "job_id": job_id,
        "phase": status,
        "execution": execution,
        "result": result,
    })

    if status != "completed":
        print(json.dumps({"job_id": job_id, "status": status, "code": result.get("code")}), file=sys.stderr)
        return 1
    print(json.dumps({"job_id": job_id, "status": "completed", "execution": execution}))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print("LTX Cloud Run job failed: " + type(exc).__name__ + ": " + str(exc), file=sys.stderr)
        raise SystemExit(1)
