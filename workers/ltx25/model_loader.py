"""Validate the mounted LTX-2.5 model pack without loading it into GPU memory."""
from pathlib import Path

REQUIRED_MODEL_FILES = (
    "diffusion_models/ltx-2.5-22b-distilled-transformer-bf16.safetensors",
    "text_encoders/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors",
    "vae/ltx-2.5-video-vae-bf16.safetensors",
    "vae/ltx-2.5-audio-vae-bf16.safetensors",
    "model_patches/ltx-2.5-duration-head-bf16.safetensors",
    "latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors",
)


def inspect_model_pack(model_dir: str | Path) -> dict:
    """Return readiness and missing paths; never downloads or loads model weights."""
    root = Path(model_dir)
    missing = []
    for relative_path in REQUIRED_MODEL_FILES:
        candidate = root / relative_path
        if not candidate.is_file() or candidate.stat().st_size == 0:
            missing.append(relative_path)
    return {
        "ready": not missing,
        "model_dir": str(root),
        "required_file_count": len(REQUIRED_MODEL_FILES),
        "missing_files": missing,
    }
