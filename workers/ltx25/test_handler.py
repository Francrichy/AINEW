import unittest
from unittest.mock import MagicMock, patch

from handler import _optimization_args, handler, validate_job


class LTX25ContractTests(unittest.TestCase):
    def test_default_optimization_uses_fp8_cast_and_cpu_offload(self):
        with patch.dict("os.environ", {}, clear=True):
            self.assertEqual(
                _optimization_args(),
                ["--quantization", "fp8-cast", "--offload", "cpu"],
            )

    def test_quantization_can_be_disabled_for_diagnostics(self):
        with patch.dict("os.environ", {"LTX25_QUANTIZATION": "none"}, clear=True):
            self.assertEqual(_optimization_args(), ["--offload", "cpu"])

    def test_unsupported_quantization_is_rejected(self):
        with patch.dict("os.environ", {"LTX25_QUANTIZATION": "nvfp4-cast"}, clear=True):
            with self.assertRaisesRegex(ValueError, "must be fp8-cast or none"):
                _optimization_args()

    def test_unsupported_offload_is_rejected(self):
        with patch.dict("os.environ", {"LTX25_OFFLOAD": "gpu"}, clear=True):
            with self.assertRaisesRegex(ValueError, "must be cpu, disk, or none"):
                _optimization_args()
    def test_rejects_non_object_runpod_event(self):
        result = handler("invalid")
        self.assertEqual(result["status"], "error")
        self.assertIn("RunPod event must be a JSON object", result["message"])

    def test_rejects_non_object_runpod_input(self):
        result = handler({"input": ["invalid"]})
        self.assertEqual(result["status"], "error")
        self.assertIn("RunPod input must be a JSON object", result["message"])

    def test_valid_request_defaults(self):
        result = validate_job({"prompt": "A calm sunrise over the ocean"})
        self.assertEqual(result["duration_seconds"], 6)
        self.assertEqual(result["aspect_ratio"], "16:9")
        self.assertEqual(result["quality"], "standard")

    def test_client_cannot_choose_storage_owner_namespace(self):
        result = validate_job({"prompt": "Test", "owner_id": "another-company"})
        self.assertEqual(result["owner_id"], "pilot")

    def test_live_job_requires_server_assigned_owner_and_uuid(self):
        with self.assertRaisesRegex(ValueError, "server-assigned user ID"):
            validate_job({"prompt": "Test", "job_id": "123e4567-e89b-12d3-a456-426614174000"}, require_identity=True)
        with self.assertRaisesRegex(ValueError, "server-assigned UUID"):
            validate_job({"prompt": "Test", "owner_id": "123", "job_id": "not-a-uuid"}, require_identity=True)
        result = validate_job({
            "prompt": "Test",
            "owner_id": "123",
            "job_id": "123e4567-e89b-12d3-a456-426614174000",
        }, require_identity=True)
        self.assertEqual(result["owner_id"], "123")
        self.assertEqual(result["job_id"], "123e4567-e89b-12d3-a456-426614174000")

    def test_optional_image_conditioning_requires_owner_scoped_object(self):
        with self.assertRaisesRegex(ValueError, "image_object_key"):
            validate_job({
                "prompt": "A person walking",
                "image_url": "https://example.r2.cloudflarestorage.com/signed",
                "image_object_key": "studio/ltx25-input/999/job/file.jpg",
                "owner_id": "123",
                "job_id": "123e4567-e89b-12d3-a456-426614174000",
            }, require_identity=True)
        valid = validate_job({
            "prompt": "A person walking",
            "image_url": "https://example.r2.cloudflarestorage.com/signed",
            "image_object_key": "studio/ltx25-input/123/123e4567-e89b-12d3-a456-426614174000/file.jpg",
            "owner_id": "123",
            "job_id": "123e4567-e89b-12d3-a456-426614174000",
        }, require_identity=True)
        self.assertTrue(valid["image_url"].startswith("https://"))
        self.assertIn("/123/", valid["image_object_key"])

    def test_image_object_key_without_image_url_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "requires image_url"):
            validate_job({
                "prompt": "A person walking",
                "image_object_key": "studio/ltx25-input/123/file.jpg",
                "owner_id": "123",
                "job_id": "123e4567-e89b-12d3-a456-426614174000",
            }, require_identity=True)

    def test_frame_count_contract(self):
        self.assertEqual(6 * 24 + 1, 145)
        self.assertEqual(8 * 24 + 1, 193)
        self.assertEqual(10 * 24 + 1, 241)

    def test_accepts_director_clip_durations(self):
        for duration in (5, 7, 8, 10):
            with self.subTest(duration=duration):
                self.assertEqual(validate_job({"prompt": "Test", "duration_seconds": duration})["duration_seconds"], duration)

    def test_rejects_unsupported_duration(self):
        with self.assertRaises(ValueError):
            validate_job({"prompt": "Test", "duration_seconds": 4})

    def test_rejects_empty_prompt(self):
        with self.assertRaises(ValueError):
            validate_job({"prompt": "  "})

    def test_rejects_invalid_seed_values(self):
        for seed in (-1, 2147483648, True, 1.5, "12"):
            with self.subTest(seed=seed):
                with self.assertRaises(ValueError):
                    validate_job({"prompt": "Test", "seed": seed})

    def test_accepts_seed_bounds(self):
        self.assertEqual(validate_job({"prompt": "Test", "seed": 0})["seed"], 0)
        self.assertEqual(validate_job({"prompt": "Test", "seed": 2147483647})["seed"], 2147483647)

    def test_invalid_timeout_is_rejected_before_storage_or_inference(self):
        with patch.dict("os.environ", {
            "LTX25_PILOT_ENABLED": "true",
            "LTX25_EXECUTION_TIMEOUT_SECONDS": "0",
        }, clear=True), patch("handler._check_r2_access") as check_storage:
            result = handler({"input": {"prompt": "Test", "owner_id": "123", "job_id": "123e4567-e89b-12d3-a456-426614174000"}})
        self.assertEqual(result["status"], "error")
        self.assertIn("must be between 60 and 360", result["message"])
        check_storage.assert_not_called()

    def test_execution_timeout_cannot_exceed_runpod_inference_budget(self):
        with patch.dict("os.environ", {
            "LTX25_PILOT_ENABLED": "true",
            "LTX25_EXECUTION_TIMEOUT_SECONDS": "361",
        }, clear=True), patch("handler._check_r2_access") as check_storage:
            result = handler({"input": {"prompt": "Test", "owner_id": "123", "job_id": "123e4567-e89b-12d3-a456-426614174000"}})
        self.assertEqual(result["status"], "error")
        self.assertIn("between 60 and 360", result["message"])
        check_storage.assert_not_called()

    def test_invalid_signed_url_ttl_is_rejected_before_storage_or_inference(self):
        with patch.dict("os.environ", {
            "LTX25_PILOT_ENABLED": "true",
            "R2_URL_TTL_SECONDS": "999999",
        }, clear=True), patch("handler._check_r2_access") as check_storage:
            result = handler({"input": {"prompt": "Test", "owner_id": "123", "job_id": "123e4567-e89b-12d3-a456-426614174000"}})
        self.assertEqual(result["status"], "error")
        self.assertIn("must be between 60 and 86400", result["message"])
        check_storage.assert_not_called()

    def test_mp4_probe_requires_video_and_audio_streams(self):
        from handler import _probe_video
        probe_result = MagicMock(returncode=0, stdout='{"format":{"duration":"6.0"},"streams":[{"codec_type":"video"},{"codec_type":"audio"}]}')
        with patch("handler.subprocess.run", return_value=probe_result):
            duration, has_audio = _probe_video(__import__("pathlib").Path("sample.mp4"))
        self.assertEqual(duration, 6.0)
        self.assertTrue(has_audio)

    def test_mp4_probe_rejects_missing_audio(self):
        from handler import _probe_video
        probe_result = MagicMock(returncode=0, stdout='{"format":{"duration":"6.0"},"streams":[{"codec_type":"video"}]}')
        with patch("handler.subprocess.run", return_value=probe_result):
            with self.assertRaisesRegex(ValueError, "both video and audio"):
                _probe_video(__import__("pathlib").Path("sample.mp4"))

    def test_mp4_probe_rejects_non_finite_duration(self):
        from handler import _probe_video
        probe_result = MagicMock(returncode=0, stdout='{"format":{"duration":"NaN"},"streams":[{"codec_type":"video"},{"codec_type":"audio"}]}')
        with patch("handler.subprocess.run", return_value=probe_result):
            with self.assertRaisesRegex(ValueError, "invalid duration"):
                _probe_video(__import__("pathlib").Path("sample.mp4"))

    def test_r2_signing_happens_before_upload(self):
        from handler import _upload_to_r2
        client = MagicMock()
        client.generate_presigned_url.return_value = "https://signed.example/video"
        calls = MagicMock()
        calls.attach_mock(client.generate_presigned_url, "sign")
        calls.attach_mock(client.upload_file, "upload")
        with patch.dict("os.environ", {
            "R2_ENDPOINT": "https://example.r2.cloudflarestorage.com",
            "R2_BUCKET": "mlimani-ai-videos",
            "R2_ACCESS_KEY_ID": "test-access-key",
            "R2_SECRET_ACCESS_KEY": "test-secret-key",
        }, clear=True), patch("handler._r2_client", return_value=client):
            key, url = _upload_to_r2(__import__("pathlib").Path("sample.mp4"), "pilot", "job-1", 3600)
        self.assertEqual(url, "https://signed.example/video")
        self.assertTrue(key.endswith("job-1.mp4"))
        self.assertEqual([call[0] for call in calls.mock_calls], ["sign", "upload"])
        self.assertEqual(client.generate_presigned_url.call_args.kwargs["ExpiresIn"], 3600)

    def test_rejects_invalid_aspect_ratio(self):
        with self.assertRaises(ValueError):
            validate_job({"prompt": "Test", "aspect_ratio": "4:3"})

    def test_finalizer_crops_to_exact_output_size_and_keeps_audio_encoding(self):
        import tempfile
        from pathlib import Path
        from handler import _finalize_video
        with tempfile.TemporaryDirectory() as temp_dir:
            source = Path(temp_dir) / "raw.mp4"
            target = Path(temp_dir) / "final.mp4"
            source.write_bytes(b"raw-video")
            def fake_ffmpeg(command, **kwargs):
                Path(command[-1]).write_bytes(b"x" * 2048)
                return MagicMock(returncode=0, stdout="", stderr="")
            with patch("handler.subprocess.run", side_effect=fake_ffmpeg) as run:
                _finalize_video(source, target, 1280, 720)
            self.assertTrue(target.is_file())
            command = run.call_args.args[0]
            self.assertIn("crop=1280:720:(in_w-out_w)/2:(in_h-out_h)/2", command)
            self.assertIn("libx264", command)
            self.assertIn("aac", command)

    def test_model_canvas_dimensions_align_to_64px_grid_and_final_dimensions(self):
        from handler import RESOLUTIONS, _model_canvas_dimensions
        for tier in ("720p", "1080p"):
            for ratio, (target_width, target_height) in RESOLUTIONS[tier].items():
                width, height = _model_canvas_dimensions(tier, ratio)
                self.assertEqual(width % 64, 0)
                self.assertEqual(height % 64, 0)
                self.assertGreaterEqual(width, target_width)
                self.assertGreaterEqual(height, target_height)
                self.assertLess(width - target_width, 64)
                self.assertLess(height - target_height, 64)

    def test_720p_and_1080p_resolution_profiles(self):
        from handler import RESOLUTIONS
        for resolution, expected in {
            "720p": {"16:9": (1280, 720), "9:16": (720, 1280), "1:1": (720, 720)},
            "1080p": {"16:9": (1920, 1080), "9:16": (1080, 1920), "1:1": (1080, 1080)},
        }.items():
            with self.subTest(resolution=resolution):
                result = validate_job({"prompt": "Test", "resolution": resolution})
                self.assertEqual(result["resolution"], resolution)
                self.assertEqual(RESOLUTIONS[resolution], expected)

    def test_rejects_unsupported_resolution(self):
        with self.assertRaisesRegex(ValueError, "720p or 1080p"):
            validate_job({"prompt": "Test", "resolution": "4K"})

    def test_high_quality_not_enabled_in_first_pilot(self):
        with self.assertRaises(ValueError):
            validate_job({"prompt": "Test", "quality": "high"})

    def test_handler_refuses_overlapping_jobs_on_single_gpu_worker(self):
        from handler import _INFERENCE_LOCK
        self.assertTrue(_INFERENCE_LOCK.acquire(blocking=False))
        try:
            result = handler({"input": {"prompt": "Test", "owner_id": "123", "job_id": "123e4567-e89b-12d3-a456-426614174000"}})
        finally:
            _INFERENCE_LOCK.release()
        self.assertEqual(result["status"], "busy")
        self.assertEqual(result["code"], "WORKER_BUSY")
        self.assertTrue(result["retryable"])

    def test_handler_fails_closed_by_default(self):
        with patch.dict("os.environ", {}, clear=True):
            result = handler({"input": {"prompt": "Test", "owner_id": "123", "job_id": "123e4567-e89b-12d3-a456-426614174000"}})
        self.assertEqual(result["status"], "blocked")
        self.assertEqual(result["code"], "PILOT_DISABLED")

    def test_enabled_flag_requires_storage_before_inference(self):
        with patch.dict("os.environ", {"LTX25_PILOT_ENABLED": "true"}, clear=True):
            result = handler({"input": {"prompt": "Test", "owner_id": "123", "job_id": "123e4567-e89b-12d3-a456-426614174000"}})
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["code"], "WORKER_ERROR")
        self.assertIn("Output storage is not configured", result["message"])

    def test_r2_endpoint_must_be_https_cloudflare_endpoint(self):
        for endpoint in ("http://abc.r2.cloudflarestorage.com", "https://example.com"):
            with self.subTest(endpoint=endpoint), patch.dict("os.environ", {
                "R2_ENDPOINT": endpoint,
                "R2_BUCKET": "mlimani-ai-videos",
                "R2_ACCESS_KEY_ID": "test-access-key",
                "R2_SECRET_ACCESS_KEY": "test-secret-key",
            }, clear=True):
                from handler import _required_env
                with self.assertRaisesRegex(RuntimeError, "valid HTTPS Cloudflare R2"):
                    _required_env()

    def test_r2_preflight_checks_bucket_access(self):
        from handler import _check_r2_access

        client = MagicMock()
        with patch.dict("os.environ", {
            "R2_ENDPOINT": "https://example.r2.cloudflarestorage.com",
            "R2_BUCKET": "mlimani-ai-videos",
            "R2_ACCESS_KEY_ID": "test-access-key",
            "R2_SECRET_ACCESS_KEY": "test-secret-key",
        }, clear=True), patch("handler._r2_client", return_value=client):
            _check_r2_access()

        client.head_bucket.assert_called_once_with(Bucket="mlimani-ai-videos")

    def test_r2_preflight_fails_closed_when_bucket_is_unreachable(self):
        from handler import _check_r2_access

        client = MagicMock()
        client.head_bucket.side_effect = PermissionError("denied")
        with patch.dict("os.environ", {
            "R2_ENDPOINT": "https://example.r2.cloudflarestorage.com",
            "R2_BUCKET": "mlimani-ai-videos",
            "R2_ACCESS_KEY_ID": "test-access-key",
            "R2_SECRET_ACCESS_KEY": "test-secret-key",
        }, clear=True), patch("handler._r2_client", return_value=client):
            with self.assertRaisesRegex(RuntimeError, "R2 bucket preflight failed"):
                _check_r2_access()


if __name__ == "__main__":
    unittest.main()
