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

The official PyTorch API uses the `ltx-pipelines` package and the `ltx_pipelines.distilled` module for the distilled text-to-video workflow. The pinned source was checked directly: it contains the split-model CLI arguments used by this worker, including transformer/text-encoder/video-VAE/audio-VAE/duration-head/spatial-upsampler paths, `--prompt`, `--seed`, `--height`, `--width`, `--frame-rate`, `--num-frames`, `--output-path`, and `--offload`.

Official references:
- https://docs.ltx.io/open-source-model/integration-tools/pytorch-api/
- https://docs.ltx.io/open-source-model/getting-started/quick-start
- https://github.com/Lightricks/LTX-2/tree/c3a7efb18256cba2d76cc32f5b47811d7c9ad642

## Model pack

The official distilled split pack requires the transformer, Gemma text encoder with LTX projection, video VAE, audio VAE, duration head, and spatial latent upscaler. The current official quick-start describes the complete LTX-2.5 model pack as approximately 66 GiB; confirm the actual cache/storage allowance before downloading it.

Accept the model terms on Hugging Face before downloading from `Lightricks/LTX-2.5`. Use a Hugging Face read token with access to gated repositories if required. Use RunPod Cached Models for this single Hugging Face repository; the worker resolves the selected snapshot under RunPod's Hugging Face cache. Avoid a separate Network Volume unless cache testing proves it necessary.

## Build status

The latest Docker image build and CPU-only unit tests both passed in GitHub Actions run #27 on commit `258fe78655b55df5be9a04749a48ba0059ee87a8`:
https://github.com/Francrichy/AINEW/actions/runs/46636479730

The workflow builds the container without model weights or GPU inference. This does not prove GPU inference, model loading, output quality, R2 delivery, or actual runtime costs.

For a local build from the repository root:

    docker build -f workers/ltx25/Dockerfile -t mlimani-ltx25-pilot:preflight workers/ltx25

The image does not contain the model weights.

## Request timing and frame grid

The pilot accepts 6/8/10 seconds at 24 fps. The resulting frame counts are 145/193/241, each satisfying the model's 8k+1 temporal frame grid. The encoded playback duration may differ slightly from the nominal whole-second request; validate the actual MP4 duration after the first real inference.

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

R2 bucket and credentials still need to be confirmed/configured for this pilot. Store credentials only as RunPod secrets/environment variables, never in Git or chat. The worker performs an authenticated R2 bucket-access check before inference and fails closed if the bucket cannot be reached.

## RunPod endpoint configuration — after storage preflight

- Select cached model `Lightricks/LTX-2.5`.
- Add an authorized Hugging Face token as a RunPod secret if required by the model repository.
- Verify the worker can see the cached snapshot before submitting inference.
- Use Serverless Flex workers, minimum workers 0, maximum workers 1, one GPU per worker.
- Use idle timeout 5 seconds where supported, conservative execution timeout, and disable automatic retries for the pilot.
- No expensive GPU fallback, no customer traffic, and no wallet charging during testing.

Flex workers scale to zero when idle. Billing still includes worker startup/model loading, inference, and idle timeout. Do not assume the cost per clip until measured.

## Spend guardrails

The user discussed an initial USD 10 RunPod credit top-up for the controlled pilot. No credits have been purchased and no endpoint has been created. This is not authorization for unlimited spend or auto-recharge. Confirm current rates and console minimums before proceeding. Do not add further credits without explicit approval.

## Next steps

1. Confirm a Cloudflare R2 bucket and create a restricted access key; keep secrets private.
2. Confirm Hugging Face model terms and token availability.
3. Review current RunPod cached-model and GPU rates.
4. Only after storage preflight, have the user top up credits in their own RunPod account.
5. Create one Flex endpoint and run one controlled manual test.
6. Measure worker runtime, actual cost, output delivery, video/audio quality, and VRAM before enabling customer usage.
## Pilot isolation and tenant safety

- Until Mlimani's backend supplies an authenticated, server-verified tenant identity, every output is written under the fixed `pilot` storage namespace. A caller-provided `owner_id` is ignored; it cannot select another company's storage path.
- This worker is not a customer-facing endpoint and must not receive customer jobs during the pilot. Do not treat the storage namespace as tenant authorization. Before production integration, the backend must authenticate the user, resolve company membership server-side, inject a trusted tenant identifier, and enforce per-tenant authorization and quotas.
- Keep the RunPod endpoint credential server-side. Never place it in browser code or expose it in the Mlimani frontend.
