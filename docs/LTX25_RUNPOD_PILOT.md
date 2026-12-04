# LTX-2.5 RunPod Serverless pilot — isolated implementation

Status: CODE PREPARED / CPU TESTS PASS / DOCKER BUILD + GHCR PUBLISH VERIFIED / NOT DEPLOYED / NO GPU STARTED

## Current authorization and spend guardrails
- The user has not authorized a current credit top-up or paid resource creation in this stage.
- No RunPod credits have been purchased; no endpoint has been created; no GPU worker has been started.
- No auto-recharge, recurring payment, storage purchase, model download, or inference is authorized without a fresh explicit approval.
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
- Direct Studio LTX jobs accept 6, 8, 10 seconds; the Director Film Worker additionally uses 5 and 7-second parts to compose 5/10/15-second scenes. At 24 fps, frame counts are 121/145/169/193/241 for 5/6/7/8/10 seconds; each is on the LTX temporal 8k+1 grid.
- Aspect ratio profiles: 16:9 = 1024x576; 9:16 = 576x1024; 1:1 = 512x512.
- First pilot supports standard profile only; high quality is not enabled until measured separately.
- Worker validates MP4 with ffprobe and uploads it to Cloudflare R2, returning a time-limited signed URL.
- The worker performs an authenticated R2 bucket-access preflight before inference and fails closed if the bucket cannot be reached.
- Default `LTX25_PILOT_ENABLED=false`; worker fails closed until deliberately enabled.
- `preflight.py` checks software wiring without loading weights or running inference.
- Model-pack checker verifies five required official distilled components and detects the optional duration head without loading weights into GPU memory.

## Official source and CLI compatibility check
- Official source: `Lightricks/LTX-2`, pinned at commit `c3a7efb18256cba2d76cc32f5b47811d7c9ad642`.
- Native inference module: `ltx_pipelines.distilled`.
- The pinned source's CLI parser was inspected directly and contains the split component path flags and generation flags currently passed by `handler.py`, including `--offload`.
- The official quick-start model files and worker's five required model component paths match; the duration head is optional when explicit frame counts are supplied. The current official quick-start describes the full model pack as approximately 66 GiB; check cache allowance before downloading.
- The worker uses `--offload cpu` by default to reduce GPU-memory pressure; this may increase generation time and therefore billed worker time.
- Python 3.12+, official repository CUDA/PyTorch dependency configuration, and split distilled model pack.
- Dockerfile uses NVIDIA CUDA 13.2 cuDNN runtime and installs the pinned LTX pipeline package plus RunPod and boto3 SDKs. Model weights are not included in the image.
- LTX model weights are under the LTX-2.x Community License, separate from the Apache 2.0 code license. Accept Hugging Face model terms before downloading.
- Official docs: https://docs.ltx.io/open-source-model/integration-tools/pytorch-api/ and https://docs.ltx.io/open-source-model/getting-started/quick-start.

## Output storage — R2 prepared; connectivity not yet tested
- User created the private Cloudflare R2 bucket `mlimani-ai-videos` and entered its endpoint, region, URL TTL, and scoped access credentials in the RunPod template.
- Worker uses the R2 S3-compatible API with `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY`.
- Store credentials only as RunPod secrets; never commit them to Git or paste them into chat.
- R2 bucket reachability has not yet been tested by a live worker.
- Keep RunPod Cached Models unselected because the model repository is about 201 GB and cache behavior may fetch multiple variants.
- The prepared selective downloader targets `/runpod-volume/ltx25-models` and downloads five required files only. It has not been executed.
- A separate Network Volume has not been confirmed as created. Before creation, confirm same-data-center attachment compatibility and the displayed monthly cost.

## Mlimani customer adapter — code staged, still fail-closed

- Video Creator accepts an optional Ngina or Ethan avatar reference, or one customer-uploaded JPEG/PNG/WebP image (maximum 5 MB). The server validates the file, uploads it to private R2 under a user/job-scoped key, and sends a one-hour signed read URL to RunPod. The worker downloads the image, checks its owner/job namespace and file signature, deletes the source object, and supplies the official image-conditioning CLI arguments for frame 0 at strength 1.0. Without an image, the job remains text-to-video.
- This image-conditioning path is code-wired but not GPU-tested. It uses the image as the first-frame condition; it does not guarantee perfect character identity, lip sync, or exact preservation across the full clip.
- Added `studio-ltx25-adapter.js` and registered its routes in the Mlimani app.
- Customer endpoints are `/api/studio/ltx25/estimate`, `/api/studio/ltx25/jobs`, `/api/studio/ltx25/jobs/:id`, and the owner-checked download route.
- The app requires `RUNPOD_API_KEY`, `RUNPOD_LTX25_ENDPOINT_ID`, `LTX25_CUSTOMER_ENABLED=true`, an approved non-zero `studio_ltx25_second_tzs` price, and its own configured R2 credentials before generation is allowed.
- The new retail price is seeded at zero; customer generation therefore remains disabled by default.
- The authenticated app supplies the customer's numeric user ID and a server-generated UUID. The worker rejects live jobs without both values and writes output to `studio/ltx25/{userId}/{jobId}.mp4`.
- The app checks job ownership and the exact expected R2 object key before generating a fresh one-hour download URL.
- Customer-visible states intentionally map RunPod queue activity to a neutral “Video inatayarishwa” label; the UI does not expose queue position.
- LTX worker supports standard-quality 5/6/7/8/10-second clips. Director Mode maps 5s and 10s scenes to one clip and 15s scenes to 7s + 8s. The Director Film Worker integration is in a feature branch; the RunPod endpoint and end-to-end GPU/R2 validation are not complete. Do not enable customer generation yet.

## Video Creator UI and resolution profiles
- The Studio Video Creator now targets the LTX-2.5 customer API instead of the legacy `/api/video` routes.
- Customer choices: 720p or 1080p; 6, 8, or 10 seconds; landscape, portrait, or square.
- 720p and 1080p have separate Admin pricing keys. Both seed at TZS 0, so neither tier can charge or start a job until Admin approves its price.
- The worker targets 720p at 1280×720 / 720×1280 / 720×720 and 1080p at 1920×1080 / 1080×1920 / 1080×1080. It rounds the internal canvas up to the nearest 64-pixel two-stage VAE grid and uses FFmpeg to center-crop to the exact requested dimensions.
- These are requested output dimensions, not a performance guarantee. 1080p GPU memory, runtime, and cost still require a real test on the selected GPU.
- The customer UI uses neutral preparation/generation wording and never displays RunPod queue position. Audio remains mandatory: the worker rejects MP4 output without both audio and video streams.
- A same-origin authenticated video streaming route was added so preview/download does not depend on browser CORS rules for R2.
- The legacy fal.ai routes and provider settings are intentionally still present for rollback protection. They are not used by the new Video Creator UI; remove them only after a successful end-to-end LTX GPU/R2 test and a review of any other legacy callers.

## Legacy provider retirement
- Removed the fal.ai adapter, PostgreSQL/SQLite fal configuration store, fal Admin controls, fal queue routes, and old fal setup guide.
- Removed the old Pollinations/OpenRouter avatar-style video API and the standalone Runway/Luma Motion and HeyGen Talking Avatar endpoints/pages.
- Pollinations remains registered for image generation only. ElevenLabs Music Generator, Cartesia Voice Studio, Deepgram speech recognition, Stability image generation, Replicate Animation, Live Talk, Wallet, and AI Chat remain separate services.
- Old bookmarked fal and Motion/Avatar pages redirect to the LTX-2.5 Video Creator; the landing page now sends new customers directly to LTX.
- Historical in-flight Runway/Luma/HeyGen jobs are detected by the retained async-job status route and refunded instead of being polled through a removed provider adapter.

## Existing system protection
- Director Mode's Film Worker is being switched to the LTX-2.5 RunPod endpoint. Existing fal.ai routes remain separate; no silent provider fallback is allowed.
- No silent fallback to Agnes, fal.ai, or another paid model.
- No customer traffic or wallet charging during the pilot.
- Director Mode's Film Worker can orchestrate LTX-2.5 mini-clips into films up to 30 minutes. This is code-only until the RunPod endpoint, R2 delivery, final MP4 assembly, and refund path pass live tests.
- Do not merge this branch or deploy to production as part of this preparation.

## Tests and build status
- CPU-only GitHub Actions workflow: `.github/workflows/ltx25-cpu-tests.yml`.
- Latest CPU-only test workflow run #57 succeeded on commit `e45a712f8d02cd8be260a8d3079689c4742452b0`.
- Latest Docker build and private GHCR publish workflow run #14 succeeded on the same commit.
- CPU workflow: https://github.com/Francrichy/AINEW/actions/runs/46853841586
- Image build/publish: https://github.com/Francrichy/AINEW/actions/runs/46853841529
- This validates unit tests and container construction only. It does not validate model loading, GPU memory, video generation, audio quality, R2 upload, or real billing.
- No model weights have been downloaded by this pilot; no RunPod endpoint exists; no GPU inference has been run; no credits have been purchased.

## Next steps
1. Confirm the Cloudflare R2 bucket exists and create a dedicated restricted access key for this pilot; keep credentials private.
2. Confirm Hugging Face model terms are accepted and the required access token is available.
3. Review the current RunPod cached-model and GPU options/rates before endpoint creation.
4. Once R2 and secrets are ready, ask the user to complete the initial credit top-up in their own RunPod account; do not enable auto-recharge.
5. Create one Flex endpoint with min workers 0, max workers 1, one GPU, short idle timeout, and retries disabled.
6. Run one controlled manual test, then measure cold-start time, generation time, worker seconds, storage delivery, video/audio quality, and actual cost before enabling customer usage.

## GPU selection and planning estimate (not a measured benchmark)

Official LTX-2.5 requirements state a minimum NVIDIA GPU with 32GB+ VRAM, 32GB system RAM, and recommend A100 80GB or H100 with 64GB+ system RAM. See https://docs.ltx.io/open-source-model/getting-started/system-requirements/.

RunPod's currently published Serverless rates at the time of this review:
- A40 / A6000 class, 48GB VRAM: about USD 1.22 per GPU-hour.
- L40S / L40 / RTX 6000 Ada class, 48GB VRAM: about USD 1.89 per GPU-hour.
- A100 80GB: about USD 2.99 per GPU-hour.
- H100 80GB: about USD 5.89 per GPU-hour.
Source: https://www.runpod.io/product/serverless (verify the live endpoint price before creation; rates and availability can change).

Planning-only worker-time arithmetic, excluding any separate storage/network charges:
- A40 at USD 1.22/hour: 5 min ≈ USD 0.10; 10 min ≈ USD 0.20; 15 min ≈ USD 0.31; 30 min ≈ USD 0.61.
- L40S at USD 1.89/hour: 5 min ≈ USD 0.16; 10 min ≈ USD 0.32; 15 min ≈ USD 0.47; 30 min ≈ USD 0.95.
These are examples of billed worker duration, NOT predictions of the time needed to generate a clip. Model download/cache, worker boot, loading, CPU offload, inference and shutdown can change actual billed time.

Current selection recorded from the user's RunPod console: 96 GB GPU group, with RTX PRO 6000 Workstation Edition selected at USD 3.69/GPU-hour; maximum workers 1, active workers 0, one GPU per worker, initialization timeout 600 seconds, execution timeout 420 seconds. RunPod may pool multiple physical GPUs in the 96 GB group, so confirm the actual device from worker logs after an approved test. This is not a measured benchmark.

The user has not created a Serverless endpoint or started a GPU. Before any endpoint creation, confirm actual GPU/data-center availability, volume mount compatibility, storage/GPU prices, and billing controls in the live console.


## Model caching, queue and worker lifecycle
- The persistent volume caches the five model files on disk across worker scale-down/restarts; it avoids downloading the weights for every job once the download has been completed.
- This worker currently starts the official LTX CLI as a child process for each request. Therefore, model weights are loaded into host/GPU memory again for each job; this implementation does **not** yet provide a persistent in-GPU model cache between jobs.
- The safe pilot queue configuration is one active worker, one GPU per worker, max workers 1, min workers 0, and retries disabled. This prevents parallel jobs from multiplying GPU spend while the model is unbenchmarked.
- RunPod Serverless Flex handles scale-to-zero after the idle timeout. Do not add an in-container shutdown script; the platform owns worker lifecycle. A very short idle timeout reduces idle billing but can increase cold starts for closely spaced jobs.
- Next engineering milestone before claiming warm-cache performance: evaluate the pinned official Python pipeline API for an in-process singleton, with explicit GPU cleanup/reload behavior and concurrency lock. Do not implement a guessed API or enable it before CPU tests and a controlled GPU test.
- Current timeout plan: RunPod initialization 600 seconds, execution 420 seconds, child inference timeout 360 seconds, leaving a 60-second budget for post-inference validation and R2 upload. Revisit only after real measurements.
