# LTX-2.5 RunPod Serverless pilot — isolated implementation

Status: CODE PREPARED / DOCKER BUILD VERIFIED / NOT DEPLOYED / NO GPU STARTED

## Current authorization and spend guardrails
- The user authorized proceeding with a controlled RunPod Serverless pilot and discussed an initial USD 10 credit top-up.
- This is not authorization for unlimited spending, automatic recharge, recurring payments, or unbounded retries. Do not enable auto-recharge or add further credits without new approval.
- No RunPod credits have been purchased, no endpoint has been created, and no GPU worker has been started.
- Wait until R2 storage and endpoint configuration are ready before asking the user to top up or creating a paid endpoint.

## Cost and scale-to-zero design
- Use RunPod Serverless Flex workers with minimum workers = 0.
- Begin with maximum workers = 1 and one GPU per worker.
- Use idle timeout 5 seconds where supported, conservative execution timeout, and no automatic retries.
- Submit only one manual test job at a time.
- Cold start/model loading, execution, and billed idle time are part of usage; per-second billing does not mean only rendered-video duration is billed.
- Flex scale-to-zero avoids an always-running GPU, but it does not guarantee a fixed cost per generated clip.
- Check actual account billing after each test. No further top-ups or auto-pay without explicit approval.

## Implementation prepared
- Isolated worker path: `workers/ltx25/`.
- RunPod Serverless entrypoint: `runpod_entrypoint.py`.
- Python handler validates input and invokes the official `ltx_pipelines.distilled` CLI.
- Accepted duration values: 6, 8, 10 seconds at 24 fps; frame counts are 145, 193, 241 respectively. Each count is on the LTX temporal 8k+1 grid.
- Aspect ratio profiles: 16:9 = 1024x576; 9:16 = 576x1024; 1:1 = 512x512.
- First pilot supports standard profile only; high quality is not enabled until measured separately.
- Worker validates MP4 with ffprobe and uploads it to Cloudflare R2, returning a time-limited signed URL.
- The worker performs an authenticated R2 bucket-access preflight before inference and fails closed if the bucket cannot be reached.
- Default `LTX25_PILOT_ENABLED=false`; worker fails closed until deliberately enabled.
- `preflight.py` checks software wiring without loading weights or running inference.
- Model-pack checker verifies the six official distilled components without loading them into GPU memory.

## Official source and CLI compatibility check
- Official source: `Lightricks/LTX-2`, pinned at commit `c3a7efb18256cba2d76cc32f5b47811d7c9ad642`.
- Native inference module: `ltx_pipelines.distilled`.
- The pinned source's CLI parser was inspected directly and contains the split component path flags and generation flags currently passed by `handler.py`, including `--offload`.
- The official quick-start model files and worker's six model component paths match. The current official quick-start describes the full model pack as approximately 66 GiB; check cache allowance before downloading.
- The worker uses `--offload cpu` by default to reduce GPU-memory pressure; this may increase generation time and therefore billed worker time.
- Python 3.12+, official repository CUDA/PyTorch dependency configuration, and split distilled model pack.
- Dockerfile uses NVIDIA CUDA 13.2 cuDNN runtime and installs the pinned LTX pipeline package plus RunPod and boto3 SDKs. Model weights are not included in the image.
- LTX model weights are under the LTX-2.x Community License, separate from the Apache 2.0 code license. Accept Hugging Face model terms before downloading.
- Official docs: https://docs.ltx.io/open-source-model/integration-tools/pytorch-api/ and https://docs.ltx.io/open-source-model/getting-started/quick-start.

## Output storage — still to configure
- Worker uses Cloudflare R2 S3-compatible API with `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY`.
- R2 bucket and credentials have not yet been confirmed as configured for this pilot.
- Store credentials only as RunPod secrets/environment variables; never commit them to Git or paste them into chat.
- Use RunPod Cached Models for the single Hugging Face repository `Lightricks/LTX-2.5`; worker resolves the cached snapshot under `/runpod-volume/huggingface-cache/hub/models--Lightricks--LTX-2.5/snapshots/`.
- Add an authorized Hugging Face token as a RunPod secret if the repository requires it.
- Avoid a separate Network Volume for the first pilot; it has separate storage billing and is not needed if the cache works.

## Existing system protection
- Keep existing Agnes/fal.ai Film Worker and production routes untouched.
- No silent fallback to Agnes, fal.ai, or another paid model.
- No customer traffic or wallet charging during the pilot.
- LTX is for short AI Video clips first; do not route Long Film jobs to LTX yet.
- Do not merge this branch or deploy to production as part of this preparation.

## Tests and build status
- CPU-only GitHub Actions workflow: `.github/workflows/ltx25-cpu-tests.yml`.
- All 13 CPU-only unit tests passed in run #11.
- Docker container build without model weights or GPU inference succeeded in run #11.
- Run #11: https://github.com/Francrichy/AINEW/actions/runs/46577708175
- This validates unit tests and container construction only. It does not validate model loading, GPU memory, video generation, audio quality, R2 upload, or real billing.
- No model weights have been downloaded by this pilot; no RunPod endpoint exists; no GPU inference has been run; no credits have been purchased.

## Next steps
1. Confirm the Cloudflare R2 bucket exists and create a dedicated restricted access key for this pilot; keep credentials private.
2. Confirm Hugging Face model terms are accepted and the required access token is available.
3. Review the current RunPod cached-model and GPU options/rates before endpoint creation.
4. Once R2 and secrets are ready, ask the user to complete the initial credit top-up in their own RunPod account; do not enable auto-recharge.
5. Create one Flex endpoint with min workers 0, max workers 1, one GPU, short idle timeout, and retries disabled.
6. Run one controlled manual test, then measure cold-start time, generation time, worker seconds, storage delivery, video/audio quality, and actual cost before enabling customer usage.
