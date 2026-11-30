import unittest
from unittest.mock import patch

from handler import handler, validate_job


class LTX25ContractTests(unittest.TestCase):
    def test_valid_request_defaults(self):
        result = validate_job({"prompt": "A calm sunrise over the ocean"})
        self.assertEqual(result["duration_seconds"], 6)
        self.assertEqual(result["aspect_ratio"], "16:9")
        self.assertEqual(result["quality"], "standard")

    def test_rejects_unsupported_duration(self):
        with self.assertRaises(ValueError):
            validate_job({"prompt": "Test", "duration_seconds": 5})

    def test_rejects_empty_prompt(self):
        with self.assertRaises(ValueError):
            validate_job({"prompt": "  "})

    def test_rejects_invalid_aspect_ratio(self):
        with self.assertRaises(ValueError):
            validate_job({"prompt": "Test", "aspect_ratio": "4:3"})

    def test_handler_fails_closed_by_default(self):
        with patch.dict("os.environ", {}, clear=True):
            result = handler({"input": {"prompt": "Test"}})
        self.assertEqual(result["status"], "blocked")
        self.assertEqual(result["code"], "PILOT_DISABLED")

    def test_enabled_flag_does_not_fake_inference(self):
        with patch.dict("os.environ", {"LTX25_PILOT_ENABLED": "true"}):
            result = handler({"input": {"prompt": "Test"}})
        self.assertEqual(result["status"], "not_ready")
        self.assertEqual(result["code"], "INFERENCE_NOT_IMPLEMENTED")


if __name__ == "__main__":
    unittest.main()
