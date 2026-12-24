import base64
import hashlib
import hmac
import json
import os
import unittest
from unittest.mock import MagicMock, patch

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

import cloud_run_entrypoint


def encrypted_payload(payload):
    key = b"k" * 32
    nonce = b"n" * 12
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    encrypted = AESGCM(key).encrypt(nonce, raw, None)
    return base64.b64encode(nonce + encrypted).decode("ascii"), base64.b64encode(key).decode("ascii")


class CloudRunEntrypointTests(unittest.TestCase):
    def test_callback_signs_exact_json_body(self):
        secret = "s" * 48
        response = MagicMock()
        response.status = 200
        response.__enter__.return_value = response
        with patch.dict(os.environ, {
            "LTX25_CALLBACK_URL": "https://www.mlimani.net/api/studio/ltx25/internal/callback",
            "LTX25_CALLBACK_SECRET": secret,
        }, clear=True), patch("cloud_run_entrypoint.urllib.request.urlopen", return_value=response) as send:
            cloud_run_entrypoint._callback({"job_id": "abc", "phase": "generating"})
        request = send.call_args.args[0]
        body = request.data
        timestamp = request.headers["X-ltx-timestamp"]
        supplied = request.headers["X-ltx-signature"].removeprefix("sha256=")
        expected = hmac.new(secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256).hexdigest()
        self.assertEqual(supplied, expected)
        self.assertEqual(json.loads(body), {"job_id": "abc", "phase": "generating"})

    def test_main_reports_progress_then_completion(self):
        payload = {
            "prompt": "A cinematic sunrise",
            "owner_id": "12",
            "job_id": "123e4567-e89b-12d3-a456-426614174000",
        }
        encrypted, key = encrypted_payload(payload)
        result = {
            "status": "completed",
            "job_id": payload["job_id"],
            "output": {"storage_key": "studio/ltx25/12/" + payload["job_id"] + ".mp4"},
        }
        with patch.dict(os.environ, {
            "LTX25_JOB_PAYLOAD_ENC": encrypted,
            "LTX25_PAYLOAD_ENCRYPTION_KEY": key,
            "CLOUD_RUN_EXECUTION": "ltx-job-abc",
        }, clear=True), patch("cloud_run_entrypoint.handler", return_value=result), patch("cloud_run_entrypoint._callback") as callback:
            self.assertEqual(cloud_run_entrypoint.main(), 0)
        self.assertEqual(callback.call_count, 2)
        self.assertEqual(callback.call_args_list[0].args[0]["phase"], "generating")
        self.assertEqual(callback.call_args_list[1].args[0]["phase"], "completed")
        self.assertEqual(callback.call_args_list[1].args[0]["result"], result)

    def test_main_returns_nonzero_for_failed_render(self):
        payload = {"prompt": "Test", "job_id": "job-1"}
        encrypted, key = encrypted_payload(payload)
        with patch.dict(os.environ, {
            "LTX25_JOB_PAYLOAD_ENC": encrypted,
            "LTX25_PAYLOAD_ENCRYPTION_KEY": key,
        }, clear=True), \
             patch("cloud_run_entrypoint.handler", return_value={"status": "error", "message": "failed"}), \
             patch("cloud_run_entrypoint._callback") as callback:
            self.assertEqual(cloud_run_entrypoint.main(), 1)
        self.assertEqual(callback.call_args_list[-1].args[0]["phase"], "failed")

    def test_main_rejects_invalid_payload_before_callback(self):
        encrypted, key = encrypted_payload([])
        with patch.dict(os.environ, {
            "LTX25_JOB_PAYLOAD_ENC": encrypted,
            "LTX25_PAYLOAD_ENCRYPTION_KEY": key,
        }, clear=True), \
             patch("cloud_run_entrypoint._callback") as callback:
            with self.assertRaisesRegex(RuntimeError, "must be a JSON object"):
                cloud_run_entrypoint.main()
        callback.assert_not_called()


if __name__ == "__main__":
    unittest.main()
