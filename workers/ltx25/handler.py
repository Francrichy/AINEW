"""Isolated LTX-2.5 RunPod worker.

No provider fallback is performed. Inference is blocked unless the model pack and
Cloudflare R2 output storage are configured. A single request runs one local CLI
process; the endpoint should be configured with max workers=1 for the pilot.
"""
from __future__ import annotations

import json
import math
import os
import re
import subprocess
import tempfile
import threading
import urllib.request
import uuid
from pathlib import Path
from urllib.parse import urlparse
from typing import Any


from model_loader import inspect_model_pack, resolve_model_paths

FPS = 24
# Protect the single-GPU pilot from overlapping inference if the host invokes
# this handler concurrently. RunPod is also configured for one worker/GPU.
_INFERENCE_LOCK = threading.Lock()
RESOLUTIONS = {
    "720p": {
        "16:9": (1280, 720),
        "9:16": (720, 1280),
        "1:1": (720, 720),
    },
    "1080p": {
        "16:9": (1920, 1080),
        "9:16": (1080, 1920),
        "1:1": (1080, 1080),
    },
}

def _optimization_args() -> list[str]:
    """Build only optimization flags supported by the pinned BF16 LTX-2.5 pipeline."""
    quantization = os.getenv("LTX25_QUANTIZATION", "fp8-cast").strip().lower()
    offload = os.getenv("LTX25_OFFLOAD", "cpu").strip().lower()
    if quantization not in {"fp8-cast", "none"}:
        raise ValueError("LTX25_QUANTIZATION must be fp8-cast or none for the BF16 pilot.")
    if offload not in {"cpu", "disk", "none"}:
        raise ValueError("LTX25_OFFLOAD must be cpu, disk, or none.")

    args: list[str] = []
    if quantization != "none":
        args.extend(["--quantization", quantization])
    args.extend(["--offload", offload])
    return args


def validate_job(job: dict[str, Any], *, require_identity: bool = False) -> dict[str, Any]:
    if not isinstance(job, dict):
        raise ValueError("Job payload must be a JSON object.")

    prompt = job.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        raise ValueError("A non-empty prompt is required.")
    if len(prompt) > 4000:
        raise ValueError("Prompt must be 4000 characters or fewer.")

    duration = job.get("duration_seconds", job.get("durationSeconds", 6))
    if isinstance(duration, bool) or not isinstance(duration, int) or duration not in {5, 6, 7, 8, 10}:
        raise ValueError("duration_seconds must be 5, 6, 7, 8, or 10 for this pilot.")

    aspect_ratio = job.get("aspect_ratio", job.get("aspectRatio", "16:9"))
    if aspect_ratio not in {"16:9", "9:16", "1:1"}:
        raise ValueError("aspect_ratio must be 16:9, 9:16, or 1:1.")

    resolution = job.get("resolution", "720p")
    if resolution not in RESOLUTIONS:
        raise ValueError("resolution must be 720p or 1080p.")

    quality = job.get("quality", "standard")
    if quality != "standard":
        raise ValueError("Only the standard quality profile is enabled in this first pilot.")

    seed = job.get("seed", 42)
    if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed <= 2147483647:
        raise ValueError("seed must be an integer between 0 and 2147483647.")

    owner_id = job.get("owner_id")
    job_id = job.get("job_id")
    if require_identity:
        if isinstance(owner_id, bool) or not str(owner_id or "").isdigit() or int(owner_id) < 1:
            raise ValueError("owner_id must be a positive server-assigned user ID.")
        try:
            job_id = str(uuid.UUID(str(job_id)))
        except (ValueError, TypeError, AttributeError):
            raise ValueError("job_id must be a valid server-assigned UUID.") from None
    else:
        # Unit-test/backward-compatibility validation only. The live handler always
        # requires the trusted identity fields supplied by the authenticated app.
        owner_id = "pilot"
        job_id = str(uuid.UUID(int=0))

    image_url = job.get("image_url")
    image_object_key = job.get("image_object_key")
    if image_url is not None:
        if not isinstance(image_url, str) or len(image_url) > 4096 or not image_url.startswith("https://"):
            raise ValueError("image_url must be a valid HTTPS signed URL.")
        expected_owner = str(int(owner_id)) if require_identity else "pilot"
        if not isinstance(image_object_key, str) or not image_object_key.startswith("studio/ltx25-input/" + expected_owner + "/"):
            raise ValueError("image_object_key is missing or outside the assigned owner namespace.")
    elif image_object_key is not None:
        raise ValueError("image_object_key requires image_url.")

    return {
        "prompt": prompt.strip(),
        "image_url": image_url,
        "image_object_key": image_object_key,
        "duration_seconds": duration,
        "aspect_ratio": aspect_ratio,
        "resolution": resolution,
        "quality": quality,
        "seed": seed,
        "owner_id": str(int(owner_id)) if require_identity else "pilot",
        "job_id": job_id,
    }


def _required_env() -> tuple[str, str, str, str]:
    names = ("R2_ENDPOINT", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY")
    values = tuple(os.getenv(name, "").strip() for name in names)
    missing = [name for name, value in zip(names, values) if not value]
    if missing:
        raise RuntimeError("Output storage is not configured: " + ", ".join(missing))
    endpoint = urlparse(values[0])
    if (endpoint.scheme != "https" or not endpoint.hostname
            or not endpoint.hostname.endswith(".r2.cloudflarestorage.com")
            or endpoint.username or endpoint.password or endpoint.query or endpoint.fragment):
        raise RuntimeError("R2_ENDPOINT must be a valid HTTPS Cloudflare R2 S3 endpoint.")
    return values  # type: ignore[return-value]


def _r2_client():
    endpoint, _, access_key, secret_key = _required_env()
    import boto3

    return boto3.client(
        "s3",
        endpoint_url=endpoint,
        region_name=os.getenv("R2_REGION", "auto"),
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
    )


def _check_r2_access() -> None:
    """Verify the configured bucket is reachable before spending time on inference."""
    _, bucket, _, _ = _required_env()
    try:
        _r2_client().head_bucket(Bucket=bucket)
    except Exception as exc:
        raise RuntimeError(
            f"R2 bucket preflight failed ({type(exc).__name__}); "
            "verify the endpoint, bucket name, and bucket-scoped access credentials."
        ) from None


def _upload_to_r2(file_path: Path, owner_id: str, job_id: str, url_ttl_seconds: int) -> tuple[str, str]:
    _, bucket, _, _ = _required_env()
    client = _r2_client()
    safe_owner = re.sub(r"[^A-Za-z0-9_-]", "_", owner_id)[:80] or "pilot"
    safe_job = re.sub(r"[^A-Za-z0-9_-]", "_", job_id)[:80] or str(uuid.uuid4())
    key = f"studio/ltx25/{safe_owner}/{safe_job}.mp4"
    # Sign before upload so a signing failure cannot leave an orphaned object.
    url = client.generate_presigned_url(
        "get_object",
        Params={"Bucket": bucket, "Key": key},
        ExpiresIn=url_ttl_seconds,
    )
    try:
        client.upload_file(
            str(file_path),
            bucket,
            key,
            ExtraArgs={"ContentType": "video/mp4"},
        )
    except Exception as exc:
        raise RuntimeError(f"R2 upload failed ({type(exc).__name__}).") from None
    return key, url


def _model_canvas_dimensions(resolution: str, aspect_ratio: str) -> tuple[int, int]:
    """Return two-stage LTX canvas dimensions rounded up to the required 64px grid."""
    target_width, target_height = RESOLUTIONS[resolution][aspect_ratio]
    return (
        math.ceil(target_width / 64) * 64,
        math.ceil(target_height / 64) * 64,
    )


def _finalize_video(input_path: Path, output_path: Path, width: int, height: int) -> None:
    """Crop the padded model canvas to the exact requested output dimensions."""
    command = [
        "ffmpeg", "-y", "-i", str(input_path),
        "-vf", f"crop={width}:{height}:(in_w-out_w)/2:(in_h-out_h)/2",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
        "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart",
        str(output_path),
    ]
    result = subprocess.run(command, check=False, capture_output=True, text=True, timeout=120)
    if result.returncode != 0 or not output_path.is_file() or output_path.stat().st_size < 1024:
        raise RuntimeError("Video finalization failed; exact output resolution could not be created.")


def _probe_video(output_path: Path) -> tuple[float, bool]:
    """Require a readable MP4 containing both video and audio streams."""
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries",
         "format=duration:stream=codec_type", "-of", "json", str(output_path)],
        check=False, capture_output=True, text=True, timeout=30,
    )
    if probe.returncode != 0:
        raise ValueError("Generated file could not be validated as a video.")
    try:
        metadata = json.loads(probe.stdout)
        duration = float(metadata["format"]["duration"])
        stream_types = {
            stream.get("codec_type") for stream in metadata.get("streams", [])
        }
    except (ValueError, TypeError, KeyError, json.JSONDecodeError):
        raise ValueError("Generated MP4 metadata is incomplete or invalid.") from None
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError("Generated MP4 has an invalid duration.")
    if "video" not in stream_types or "audio" not in stream_types:
        raise ValueError("Generated MP4 must contain both video and audio streams.")
    return duration, True


def _download_conditioning_image(image_url: str, image_object_key: str, owner_id: str, job_id: str, target_dir: Path) -> Path:
    """Download one short-lived R2 image URL and remove its private source object."""
    endpoint_host = urlparse(os.getenv("R2_ENDPOINT", "")).hostname
    parsed = urlparse(image_url)
    if not endpoint_host or parsed.scheme != "https" or parsed.hostname != endpoint_host or parsed.username or parsed.password:
        raise ValueError("Conditioning image URL must use the configured private R2 endpoint.")
    expected_prefix = "studio/ltx25-input/" + owner_id + "/" + job_id + "/"
    if not image_object_key.startswith(expected_prefix):
        raise ValueError("Conditioning image object does not belong to this job.")
    target = target_dir / "conditioning-image"
    request = urllib.request.Request(image_url, headers={"User-Agent": "Mlimani-LTX25-Worker/1.0"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            data = response.read(10 * 1024 * 1024 + 1)
    except Exception as exc:
        raise RuntimeError("Conditioning image download failed (" + type(exc).__name__ + ").") from None
    if len(data) > 10 * 1024 * 1024:
        raise ValueError("Conditioning image exceeds the 10 MB worker limit.")
    if data.startswith(b"\xff\xd8\xff"):
        suffix = ".jpg"
    elif data.startswith(b"\x89PNG\r\n\x1a\n"):
        suffix = ".png"
    elif len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        suffix = ".webp"
    else:
        raise ValueError("Conditioning image must be a valid JPEG, PNG, or WebP file.")
    target = target.with_suffix(suffix)
    target.write_bytes(data)
    try:
        _r2_client().delete_object(Bucket=os.getenv("R2_BUCKET", ""), Key=image_object_key)
    except Exception as exc:
        target.unlink(missing_ok=True)
        raise RuntimeError("Conditioning image cleanup failed (" + type(exc).__name__ + ").") from None
    return target


def _handle_one(event: dict[str, Any]) -> dict[str, Any]:
    try:
        if not isinstance(event, dict):
            raise ValueError("RunPod event must be a JSON object.")
        payload = event.get("input", event)
        if not isinstance(payload, dict):
            raise ValueError("RunPod input must be a JSON object.")
        request = validate_job(payload, require_identity=True)
        if os.getenv("LTX25_PILOT_ENABLED", "false").lower() != "true":
            return {"status": "blocked", "code": "PILOT_DISABLED",
                    "message": "LTX-2.5 inference is disabled until the pilot endpoint is approved."}

        timeout_seconds = int(os.getenv("LTX25_EXECUTION_TIMEOUT_SECONDS", "360"))
        if not 60 <= timeout_seconds <= 360:
            raise ValueError("LTX25_EXECUTION_TIMEOUT_SECONDS must be between 60 and 360 for the 420-second RunPod endpoint.")
        url_ttl_seconds = int(os.getenv("R2_URL_TTL_SECONDS", "3600"))
        if not 60 <= url_ttl_seconds <= 86400:
            raise ValueError("R2_URL_TTL_SECONDS must be between 60 and 86400.")

        # Check storage before starting GPU inference, to avoid paying for a render
        # that cannot be delivered to Mlimani Studio.
        _check_r2_access()
        model_dir = Path(os.getenv("LTX25_MODEL_DIR", "/runpod-volume/ltx25-models"))
        model_status = inspect_model_pack(model_dir)
        if not model_status["ready"]:
            return {"status": "blocked", "code": "MODEL_PACK_INCOMPLETE",
                    "message": "LTX-2.5 model files are missing on the mounted volume.",
                    "missing_components": model_status["missing_components"]}

        model_paths = resolve_model_paths(model_dir)
        target_width, target_height = RESOLUTIONS[request["resolution"]][request["aspect_ratio"]]
        width, height = _model_canvas_dimensions(request["resolution"], request["aspect_ratio"])
        frames = request["duration_seconds"] * FPS + 1
        job_id = request["job_id"]

        with tempfile.TemporaryDirectory(prefix="ltx25-") as temp_dir:
            raw_output_path = Path(temp_dir) / "result-raw.mp4"
            output_path = Path(temp_dir) / "result.mp4"
            conditioning_image = None
            if request.get("image_url"):
                conditioning_image = _download_conditioning_image(
                    request["image_url"], request["image_object_key"],
                    request["owner_id"], job_id, Path(temp_dir)
                )
            command = [
                "python", "-m", "ltx_pipelines.distilled",
                "--transformer-path", model_paths["transformer"],
                "--text-encoder-path", model_paths["text_encoder"],
                "--video-vae-path", model_paths["video_vae"],
                "--audio-vae-path", model_paths["audio_vae"],
                "--spatial-upsampler-path", model_paths["spatial_upsampler"],
                "--prompt", request["prompt"],
                "--seed", str(request["seed"]),
                "--height", str(height),
                "--width", str(width),
                "--frame-rate", str(FPS),
                "--num-frames", str(frames),
                "--output-path", str(raw_output_path),
                *_optimization_args(),
            ]
            if "duration_head" in model_paths:
                command.extend(["--duration-head-path", model_paths["duration_head"]])
            if conditioning_image is not None:
                command.extend(["--image", str(conditioning_image), "0", "1.0"])
            inference_env = os.environ.copy()
            inference_env.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
            result = subprocess.run(
                command,
                check=False,
                capture_output=True,
                text=True,
                timeout=timeout_seconds,
                env=inference_env,
            )
            if result.returncode != 0:
                detail = (result.stderr or result.stdout or "LTX pipeline failed")[-3000:]
                return {"status": "error", "code": "INFERENCE_FAILED", "message": detail}
            if not raw_output_path.is_file() or raw_output_path.stat().st_size < 1024:
                return {"status": "error", "code": "OUTPUT_MISSING",
                        "message": "LTX pipeline did not create a valid MP4 file."}

            _finalize_video(raw_output_path, output_path, target_width, target_height)
            actual_duration, has_audio = _probe_video(output_path)
            key, url = _upload_to_r2(output_path, request["owner_id"], job_id, url_ttl_seconds)

        return {
            "status": "completed",
            "provider": "ltx-2.5-runpod",
            "job_id": job_id,
            "output": {"url": url, "storage_key": key, "content_type": "video/mp4"},
            "requested_duration_seconds": request["duration_seconds"],
            "actual_duration_seconds": round(actual_duration, 2),
            "resolution": f"{target_width}x{target_height}",
            "resolution_tier": request["resolution"],
            "aspect_ratio": request["aspect_ratio"],
            "quality_profile": "standard",
            "audio": "included" if has_audio else "missing",
        }
    except subprocess.TimeoutExpired:
        return {"status": "error", "code": "INFERENCE_TIMEOUT",
                "message": "LTX generation exceeded the configured execution timeout."}
    except (ValueError, RuntimeError, OSError) as exc:
        return {"status": "error", "code": "WORKER_ERROR", "message": str(exc)}
    except Exception as exc:
        return {"status": "error", "code": "WORKER_ERROR", "message": f"Unexpected worker failure: {type(exc).__name__}"}



def handler(event: dict[str, Any]) -> dict[str, Any]:
    """Serialize jobs per worker process; never run two GPU renders concurrently."""
    if not _INFERENCE_LOCK.acquire(blocking=False):
        return {
            "status": "busy",
            "code": "WORKER_BUSY",
            "retryable": True,
            "message": "This GPU worker is already processing another job; retry shortly.",
        }
    try:
        return _handle_one(event)
    finally:
        _INFERENCE_LOCK.release()
