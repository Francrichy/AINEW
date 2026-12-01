import tempfile
import unittest
from pathlib import Path

from model_loader import REQUIRED_MODEL_FILES, inspect_model_pack


class ModelPackTests(unittest.TestCase):
    def test_empty_directory_reports_all_files_missing(self):
        with tempfile.TemporaryDirectory() as directory:
            result = inspect_model_pack(directory)
        self.assertFalse(result["ready"])
        self.assertEqual(len(result["missing_files"]), len(REQUIRED_MODEL_FILES))

    def test_complete_pack_is_ready(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for relative_path in REQUIRED_MODEL_FILES:
                target = root / relative_path
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(b"test")
            result = inspect_model_pack(root)
        self.assertTrue(result["ready"])
        self.assertEqual(result["missing_files"], [])

    def test_zero_byte_file_is_missing(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / REQUIRED_MODEL_FILES[0]
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"")
            result = inspect_model_pack(root)
        self.assertIn(REQUIRED_MODEL_FILES[0], result["missing_files"])


if __name__ == "__main__":
    unittest.main()
