# LTX-2.5 RunPod Serverless worker

This directory contains an isolated LTX-2.5 text-to-video pilot worker. It does not change the existing Agnes/fal.ai worker, Mlimani customer routes, or wallet billing.

## Current implementation

- RunPod Serverless entrypoint: `runpod_entrypoint.py`.
- Input validation: prompt, 6/8/10-second duration, aspect ratio, seed, and standard quality profile.
- Model-pack validation: checks the six official distilled split components without loading them into GPU memory.
- Inference adapter: invokes the official `ltx_pipelines.distilled` Python CLI.
- Output validation: checks the MP4 with ffprobe.
- Output delivery: uploads the result to Cloudflare R2 and returns a short-lived signed URL.
- Fail-closed switch: `LTX25_PILOT_ENABLED=false` by default.
- Standard profile only: high quality is deliberately not exposed until a measured second profile is implemented.

The worker does not download model weights automatically and does not silently fall back to Agnes or fal.ai.

## Official LTX source and environment

Pinned source repository: `Lightricks/LTX-2` at commit `c3a7efb18256cba2d76cc32f5b47811d7c9ad642`.

The official PyTorch API uses the `ltx-pipelines` package and the `ltx_pipelines.distilled` module for the distilled text-to-video workflow. The official docs specify Python 3.12+, CUDA 12.7+, and PyTorch 2.7 compatibility. The pinned repository currently resolves its own CUDA/PyTorch dependencies through its `uv` project configuration.

Official references:
- https://docs.ltx.io/open-source-model/integration-tools/pytorch-api/
- https://docs.ltx.io/open-source-model/getting-started/quick-start
- https://github.com/Lightricks/LTX-2/tree/c3a7efb18256cba2d76cc32f5b47811d7c9ad642

## Model pack

The official distilled split pack requires:
- Distilled transformer
- Gemma 4 12B text encoder with LTX projection
- Video VAE
- Audio VAE
- Duration head
- Spatial latent upscaler

Accept the model terms on Hugging Face before downloading from `Lightricks/LTX-2.5`. Use RunPod Cached Models for the single Hugging Face repository `Lightricks/LTX-2.5`; the worker resolves the selected snapshot under RunPod's Hugging Face cache. Do not create a separate Network Volume unless cache testing proves it necessary. The checker accepts the documented duration-head folder layouts.

## Build (not run yet)

From the repository root:

    docker build -f workers/ltx25/Dockerfile -t mlimani-ltx25-pilot:preflight workers/ltx25

This downloads the official Python environment and worker SDKs but does not download model weights or run inference. Do not use a paid cloud builder without checking its charges first. The image build has not yet been run or verified.

## Required worker environment

- `LTX25_PILOT_ENABLED=false` until the endpoint and billing configuration are reviewed.
- `LTX25_MODEL_DIR=/runpod-volume/huggingface-cache/hub/models--Lightricks--LTX-2.5/snapshots` (default)
- `LTX25_OFFLOAD=cpu` (default; reduces GPU memory pressure but may increase generation time)
- `LTX25_EXECUTION_TIMEOUT_SECONDS=2700`
- `R2_ENDPOINT`
- `R2_BUCKET`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- Optional: `R2_REGION=auto`, `R2_URL_TTL_SECONDS=3600`

R2 credentials must be stored as RunPod secrets/environment variables, never committed to Git. The worker checks output-storage configuration before it starts inference, so it will not spend GPU time rendering a clip that cannot be delivered.

## Request example

    {
      "input": {
        "prompt": "A cinematic sunrise over the Indian Ocean, gentle waves and warm light",
        "duration_seconds": 6,
        "aspect_ratio": "16:9",
        "quality": "standard",
        "seed": 42,
        "owner_id": "pilot"
      }
    }

The worker currently targets 24 fps and 6/8/10-second clips. The aspect-ratio profiles use dimensions divisible by 64: 1024x576, 576x1024, or 512x512. These profiles still require a real GPU generation test for quality and memory validation.

## RunPod endpoint configuration after preflight

- In the endpoint Model/Cached Model field, select `Lightricks/LTX-2.5`.
- Add a Hugging Face access token with accepted model terms as a RunPod secret if the gated repository requires it.
- The worker searches `/runpod-volume/huggingface-cache/hub/models--Lightricks--LTX-2.5/snapshots/` and resolves a complete snapshot.
- RunPod currently supports one cached model per endpoint; the LTX-2.5 component weights are all in this one repository.

- Serverless Flex workers.
- Minimum workers = 0.
- Maximum workers = 1 for the first test.
- One GPU per worker.
- Idle timeout = 5 seconds where supported.
- Conservative endpoint execution timeout.
- Disable automatic retries for the pilot.
- No more expensive GPU fallback.
- No customer traffic and no wallet charging during testing.

Flex workers scale to zero when idle. Billing still includes worker startup/model loading, inference, and idle timeout. Cached models avoid a separate Network Volume purchase for this initial setup; verify the cache appears in the worker before any inference request.

## Test status

A CPU-only GitHub Actions workflow is defined at `.github/workflows/ltx25-cpu-tests.yml`; it runs the standard-library unit tests on pushes/PRs touching this worker. No completed workflow run has been confirmed yet.


Unit tests are authored for request validation, fail-closed behavior, and model-pack inspection. They have not yet been executed in a local Python runtime. The Docker image has not been built. No GPU inference has been run.

## Next steps

1. Execute the Python unit tests in a CPU-only environment.
2. Review/pin the Docker base image and build the container in a no-GPU environment.
3. Configure the RunPod Cached Model for `Lightricks/LTX-2.5`; avoid a separate Network Volume unless required.
4. Confirm R2 bucket/secret availability and the RunPod environment configuration.
5. Only then add the accepted initial credits, create a Flex endpoint, and run one controlled test.
6. Measure actual cold-start time, generation time, worker seconds, storage cost, and video/audio quality before enabling customer use.
