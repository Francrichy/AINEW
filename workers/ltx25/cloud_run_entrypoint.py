"""Cloud Run Jobs entrypoint for one isolated LTX-2.5 render.

The backend supplies an AES-256-GCM encrypted per-execution payload and callback URL
as Cloud Run container overrides. The decryption key, R2 credentials, and callback HMAC secret are configured
on the Job itself; neither is included in the override payload.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import sys
import time
import urllib.request

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from handler import handler


def _callback(event: dict) -> None:
    url = os.getenv("LTX25_CALLBACK_URL", "").strip()
    secret = os.getenv("LTX25_CALLBACK_SECRET", "").encode("utf-8")
    if not url.startswith("https://") or len(secret) < 32:
        raise RuntimeError("Secure LTX callback URL/secret is not configured.")

    body = json.dumps(event, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    timestamp = str(int(time.time()))
    digest = hmac.new(secret, timestamp.encode() + b"." + body, hashlib.sha256).hexdigest()
    headers = {
        "Content-Type": "application/json",
        "X-LTX-Timestamp": timestamp,
        "X-LTX-Signature": "sha256=" + digest,
    }
    last_error = None
    for attempt in range(3):
        request = urllib.request.Request(url, data=body, headers=headers, method="POST")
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
    encrypted = os.getenv("LTX25_JOB_PAYLOAD_ENC", "")
    if not encrypted or len(encrypted) > 20000:
        raise RuntimeError("Encrypted LTX job payload is missing or exceeds the allowed size.")
    key_text = os.getenv("LTX25_PAYLOAD_ENCRYPTION_KEY", "")
    try:
        key = bytes.fromhex(key_text) if re.fullmatch(r'[a-fA-F0-9]{64}', key_text) else base64.b64decode(key_text, validate=True)
        blob = base64.b64decode(encrypted, validate=True)
        if len(key) != 32 or len(blob) < 29:
            raise ValueError("invalid encrypted payload")
        raw = AESGCM(key).decrypt(blob[:12], blob[12:], None).decode("utf-8")
        payload = json.loads(raw)
    except Exception:
        raise RuntimeError("Encrypted LTX job payload could not be authenticated or decoded.") from None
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
