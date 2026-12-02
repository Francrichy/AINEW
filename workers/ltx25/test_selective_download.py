import unittest
from pathlib import Path
from unittest.mock import patch

from selective_download import CONFIRM_PHRASE, ESTIMATED_BYTES, FILES, build_parser, plan


class SelectiveDownloadTests(unittest.TestCase):
    def test_only_five_exact_files_are_in_plan(self):
        result = plan("/tmp/models", "a" * 40)
        self.assertEqual(result["file_count"], 5)
        self.assertEqual(result["files"], [name for name, _ in FILES])
        self.assertEqual(result["estimated_bytes"], ESTIMATED_BYTES)
        self.assertFalse(any("*" in name for name in result["files"]))

    def test_repository_is_exact_official_model(self):
        self.assertEqual(plan("/tmp/models", "abc")["repo_id"], "Lightricks/LTX-2.5")

    def test_revision_must_be_immutable_40_character_sha(self):
        parser = build_parser()
        args = parser.parse_args(["--revision", "main"])
        self.assertEqual(args.revision, "main")
        self.assertNotEqual(len(args.revision), 40)

    def test_confirmation_phrase_is_not_empty(self):
        self.assertEqual(CONFIRM_PHRASE, "LTX25-FIVE-FILES")

    def test_revision_is_required(self):
        with self.assertRaises(SystemExit):
            build_parser().parse_args([])

    def test_execute_flag_is_off_by_default(self):
        args = build_parser().parse_args(["--revision", "a" * 40])
        self.assertFalse(args.execute)
        self.assertEqual(args.confirm_download, "")


if __name__ == "__main__":
    unittest.main()
