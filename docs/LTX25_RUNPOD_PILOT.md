# LTX-2.5 RunPod Serverless pilot — isolated implementation

Status: CODE PREPARED / NOT BUILT / NOT DEPLOYED / NO GPU STARTED

## Current authorization
The user replaced the former USD 3 pilot ceiling and authorized proceeding with RunPod Serverless, accepting the initial USD 10 credit top-up requirement. This is authorization for a controlled pilot, not unlimited spending or automatic recurring payments. Do not enable auto-recharge, recurring top-ups, or unbounded retries. Confirm the live console's minimum top-up and current rates before any purchase. No payment or endpoint creation has been performed.

## Cost and scale-to-zero design
- Use RunPod Serverless Flex workers with minimum workers = 0 so the GPU scales to zero when idle.
- Begin with maximum workers = 1 and one GPU per worker.
- Use idle timeout 5 seconds where supported, conservative execution timeout, and no automatic application retries.
- Submit only one manual test job at a time.
- Cold start/model loading, execution, and billed idle time are part of usage; per-second billing does not mean only rendered-video duration is billed.
- Flex scale-to-zero avoids an always-running GPU, but it does not guarantee a fixed cost per generated clip.
- Check actual account billing after each test. Do not add further credits or enable auto-pay without a new explicit approval.

## Implementation now prepared
- Isolated worker path: `workers/ltx25/`.
- RunPod Serverless entrypoint: `runpod_entrypoint.py`.
- Python handler validates input and invokes the official `ltx_pipelines.distilled` CLI.
- Accepted duration values: 6, 8, 10 seconds at 24 fps; frame counts are 145, 193, 241 respectively (causal 8k+1 frame grid).
- Aspect ratio profiles: 16:9 = 1024x576; 9:16 = 576x1024; 1:1 = 512x512. Dimensions are divisible by 64.
- First pilot supports standard profile only; high quality is not enabled until measured separately.
- Worker validates MP4 with ffprobe and uploads it to Cloudflare R2, returning a time-limited signed URL.
- R2 configuration is checked before inference so the GPU is not used if output delivery is unavailable.
- Default `LTX25_PILOT_ENABLED=false`; worker fails closed until deliberately enabled.
- `preflight.py` checks software wiring without loading weights or running inference.
- Model-pack checker verifies the six official distilled components without loading them into GPU memory.

## Official LTX source and environment
- Official source: `Lightricks/LTX-2`, pinned at commit `c3a7efb18256cba2d76cc32f5b47811d7c9ad642`.
- Native inference module: `ltx_pipelines.distilled`.
- Python 3.12+, official repository CUDA/PyTorch dependency configuration, and split distilled model pack.
- The Dockerfile uses NVIDIA CUDA 13.2 cuDNN runtime and installs only the pinned ltx-pipelines workspace package plus RunPod and boto3 SDKs. It does not download model weights.
- The LTX model weights are under the LTX-2.x Community License, separate from the Apache 2.0 code license. Accept Hugging Face model terms before downloading.
- Official docs: https://docs.ltx.io/open-source-model/integration-tools/pytorch-api/ and https://docs.ltx.io/open-source-model/getting-started/quick-start.

## Output storage
- Worker uses Cloudflare R2 S3-compatible API with `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY`.
- Store these only as RunPod secrets/environment variables; never commit them to Git.
- Use RunPod Cached Models for the single Hugging Face repository `Lightricks/LTX-2.5`; the worker resolves the cached snapshot under `/runpod-volume/huggingface-cache/hub/models--Lightricks--LTX-2.5/snapshots/`.
- Add an authorized Hugging Face token as a RunPod secret if the gated repository requires it.
- Avoid a separate Network Volume for the first pilot; it has separate storage billing and is not needed if the cache is available.

## Existing system protection
- Keep the existing Agnes/fal.ai Film Worker and production routes untouched.
- No silent fallback to Agnes, fal.ai, or another paid model.
- No customer traffic or wallet charging during the pilot.
- LTX is for short AI Video clips first; do not route Long Film jobs to LTX yet.
- Do not merge this branch or deploy to production as part of this preparation.

## Tests and build status
- CPU-only GitHub Actions workflow: `.github/workflows/ltx25-cpu-tests.yml` (added on the pilot branch).
- Unit tests have been authored for input validation, disabled-by-default behavior, R2 preflight gate, and model-pack path checks.
- GitHub Actions run #9 passed all 13 CPU-only unit tests on the latest code commit `41adec6`.
- Docker image has NOT yet been built or verified.
- No model weights have been downloaded.
- No RunPod endpoint has been created, no GPU worker has been launched, no inference request has been sent, and no credits have been purchased.

## Next steps
1. Execute Python unit tests in a CPU-only environment.
2. Run `preflight.py` and build the Docker image in a no-GPU environment.
3. Configure RunPod Cached Model `Lightricks/LTX-2.5` and verify the cached snapshot is visible to the worker.
4. Confirm R2 bucket and secret availability.
5. After the software preflight, use the already-authorized initial credits, create a Flex endpoint, and run one controlled test.
6. Measure cold-start time, generation time, worker seconds, storage cost, and video/audio quality before enabling customer usage.
