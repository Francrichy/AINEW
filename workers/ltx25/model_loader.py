"""Validate and resolve the official LTX-2.5 distilled split model pack."""
from pathlib import Path

REQUIRED = {
    "transformer": ("diffusion_models/ltx-2.5-22b-distilled-transformer-bf16.safetensors",),
    "text_encoder": ("text_encoders/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors",),
    "video_vae": ("vae/ltx-2.5-video-vae-bf16.safetensors",),
    "audio_vae": ("vae/ltx-2.5-audio-vae-bf16.safetensors",),
    "duration_head": (
        "model_patches/ltx-2.5-duration-head-bf16.safetensors",
        "duration_head/ltx-2.5-duration-head-bf16.safetensors",
    ),
    "spatial_upsampler": (
        "latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors",
    ),
}


def resolve_model_paths(model_dir: str | Path) -> dict[str, str]:
    root = Path(model_dir)
    resolved = {}
    for component, candidates in REQUIRED.items():
        match = next(
            (root / item for item in candidates
             if (root / item).is_file() and (root / item).stat().st_size > 0),
            None,
        )
        if match is None:
            raise FileNotFoundError(f"Required LTX model component missing: {component}")
        resolved[component] = str(match)
    return resolved


def inspect_model_pack(model_dir: str | Path) -> dict:
    root = Path(model_dir)
    missing = [
        component for component, candidates in REQUIRED.items()
        if not any(
            (root / item).is_file() and (root / item).stat().st_size > 0
            for item in candidates
        )
    ]
    return {
        "ready": not missing,
        "model_dir": str(root),
        "required_component_count": len(REQUIRED),
        "missing_components": missing,
        "missing_files": missing,
    }
