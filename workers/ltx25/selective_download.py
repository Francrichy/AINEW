"""Download only the five LTX-2.5 distilled files used by this pilot.

Safe by default: this script only prints a plan. A download requires both
--execute and the exact --confirm-download phrase. It never downloads a repo
snapshot or any alternative model variants.
"""
from __future__ import annotations

import argparse
import os
import re
import shutil
import sys
from pathlib import Path

REPO_ID = "Lightricks/LTX-2.5"
CONFIRM_PHRASE = "LTX25-FIVE-FILES"
GIB = 1024 ** 3
HEADROOM_BYTES = 20 * GIB

# Sizes are planning estimates based on the Hugging Face file listing reviewed
# for this pilot; they are not integrity hashes and are not used as checksums.
FILES = (
    ("diffusion_models/ltx-2.5-22b-distilled-transformer-bf16.safetensors", 42_000_000_000),
    ("text_encoders/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors", 26_300_000_000),
    ("vae/ltx-2.5-video-vae-bf16.safetensors", 1_470_000_000),
    ("vae/ltx-2.5-audio-vae-bf16.safetensors", 365_000_000),
    ("latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors", 996_000_000),
)
ESTIMATED_BYTES = sum(size for _, size in FILES)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision", required=True,
                        help="Immutable Hugging Face commit SHA for Lightricks/LTX-2.5.")
    parser.add_argument("--target", default=os.getenv("LTX25_DOWNLOAD_DIR", "/runpod-volume/ltx25-models"),
                        help="Destination directory (default: /runpod-volume/ltx25-models).")
    parser.add_argument("--execute", action="store_true",
                        help="Actually download. Without this flag the script is dry-run only.")
    parser.add_argument("--confirm-download", default="",
                        help=f"Must exactly equal {CONFIRM_PHRASE} to permit downloading.")
    return parser


def is_immutable_revision(revision: str) -> bool:
    return bool(re.fullmatch(r"[0-9a-fA-F]{40}", revision.strip()))


def plan(target: str | Path, revision: str) -> dict:
    return {
        "repo_id": REPO_ID,
        "revision": revision,
        "target": str(target),
        "files": [name for name, _ in FILES],
        "file_count": len(FILES),
        "estimated_bytes": ESTIMATED_BYTES,
        "estimated_gib": round(ESTIMATED_BYTES / GIB, 2),
    }


def download_selected(revision: str, target: str | Path, token: str) -> list[str]:
    """Download each exact filename sequentially; no snapshot_download/globs."""
    from huggingface_hub import hf_hub_download

    destination = Path(target).expanduser()
    destination.mkdir(parents=True, exist_ok=True)
    free_bytes = shutil.disk_usage(destination).free
    required_free = ESTIMATED_BYTES + HEADROOM_BYTES
    if free_bytes < required_free:
        raise RuntimeError(
            f"Insufficient free storage: need at least {required_free / GIB:.1f} GiB "
            f"including headroom; found {free_bytes / GIB:.1f} GiB."
        )

    downloaded = []
    for filename, _expected_size in FILES:
        local_path = hf_hub_download(
            repo_id=REPO_ID,
            filename=filename,
            revision=revision,
            token=token,
            local_dir=str(destination),
        )
        path = Path(local_path)
        if not path.is_file() or path.stat().st_size <= 0:
            raise RuntimeError(f"Downloaded file failed validation: {filename}")
        downloaded.append(str(path))
        print(f"Verified file: {filename} ({path.stat().st_size} bytes)")
    return downloaded


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if not is_immutable_revision(args.revision):
        print("ERROR: revision must be a 40-character immutable Hugging Face commit SHA.", file=sys.stderr)
        return 2

    summary = plan(args.target, args.revision)
    print(f"Repository: {summary['repo_id']}")
    print(f"Revision: {summary['revision']}")
    print(f"Destination: {summary['target']}")
    print(f"Exact files selected ({summary['file_count']}):")
    for name in summary["files"]:
        print(f"  - {name}")
    print(f"Estimated total: {summary['estimated_gib']} GiB (plus 20 GiB free-space headroom)")

    if not args.execute:
        print("DRY RUN ONLY: no network request and no files downloaded.")
        print(f"To download later, add --execute --confirm-download {CONFIRM_PHRASE}.")
        return 0

    if args.confirm_download != CONFIRM_PHRASE:
        print("ERROR: download confirmation phrase is missing or incorrect.", file=sys.stderr)
        return 2

    token = os.getenv("HF_TOKEN", "").strip()
    if not token:
        print("ERROR: HF_TOKEN is not set. Add it as a secret in the execution environment; never pass it on the command line.", file=sys.stderr)
        return 2

    try:
        paths = download_selected(args.revision, args.target, token)
    except Exception as exc:
        print(f"ERROR: selective download failed: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1

    print(f"SUCCESS: downloaded and checked {len(paths)} selected files.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
