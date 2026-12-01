import tempfile
import unittest
from pathlib import Path

from model_loader import OPTIONAL, REQUIRED, inspect_model_pack, resolve_model_paths


class ModelPackTests(unittest.TestCase):
    def _create_required_pack(self, root):
        for candidates in REQUIRED.values():
            target = root / candidates[0]
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"test")

    def test_empty_directory_reports_required_components_missing(self):
        with tempfile.TemporaryDirectory() as directory:
            result = inspect_model_pack(directory)
        self.assertFalse(result["ready"])
        self.assertEqual(len(result["missing_components"]), len(REQUIRED))

    def test_complete_required_pack_is_ready_without_optional_duration_head(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self._create_required_pack(root)
            result = inspect_model_pack(root)
            paths = resolve_model_paths(root)
        self.assertTrue(result["ready"])
        self.assertEqual(result["missing_components"], [])
        self.assertEqual(set(paths), set(REQUIRED))
        self.assertEqual(result["optional_components_present"], [])

    def test_optional_duration_head_is_resolved_when_present(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self._create_required_pack(root)
            target = root / OPTIONAL["duration_head"][0]
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"test")
            paths = resolve_model_paths(root)
        self.assertIn("duration_head", paths)
        self.assertTrue(paths["duration_head"].endswith("ltx-2.5-duration-head-bf16.safetensors"))

    def test_duration_head_alternate_layout_is_supported(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self._create_required_pack(root)
            target = root / OPTIONAL["duration_head"][-1]
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"test")
            paths = resolve_model_paths(root)
        self.assertIn("duration_head", paths)
        self.assertIn("duration_head", paths["duration_head"])

    def test_runpod_huggingface_snapshot_directory_is_found(self):
        with tempfile.TemporaryDirectory() as directory:
            cache_root = Path(directory) / "snapshots"
            snapshot = cache_root / "abc123"
            self._create_required_pack(snapshot)
            paths = resolve_model_paths(cache_root)
        self.assertEqual(set(paths), set(REQUIRED))
        self.assertIn("abc123", paths["transformer"])

    def test_zero_byte_required_file_is_missing(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / REQUIRED["transformer"][0]
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"")
            result = inspect_model_pack(root)
        self.assertIn("transformer", result["missing_components"])


if __name__ == "__main__":
    unittest.main()
