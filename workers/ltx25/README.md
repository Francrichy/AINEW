# LTX-2.5 Cloud Run Jobs worker

This directory contains an isolated LTX-2.5 text-to-video and image-to-video pilot worker. It does not change the existing Agnes/fal.ai worker, Mlimani customer routes, or wallet billing.

## Cloud Run Jobs implementation (current on this branch)

- Container entrypoint: `cloud_run_entrypoint.py`; the legacy RunPod entrypoint is not used by this image.
- The Render backend starts one Cloud Run Job execution through the Cloud Run v2 API, passing a per-job JSON payload and callback URL as execution overrides.
- The worker reports progress and its final result to `/api/studio/ltx25/internal/callback`. Callbacks are authenticated with an HMAC-SHA256 signature and a five-minute timestamp window. The callback secret is a Cloud Run Job secret and a Render secret; it is never placed in the per-execution payload. Customer prompt/image payloads are AES-256-GCM encrypted before being passed as execution overrides, using a separate shared `LTX25_PAYLOAD_ENCRYPTION_KEY`; plaintext prompts are not stored in the Cloud Run execution override.
- The worker continues to validate the owner/job namespace, render with the pinned LTX-2.5 CLI, validate the MP4, and upload the result to the existing private R2 bucket. Customer Wallet charging/refunds and job records remain in the backend.
- Model directory: `/mnt/ltx25-models`. Mount a dedicated Cloud Storage bucket read-only at this path. Upload only the five required distilled model files; do not download the entire 201 GB repository and do not download weights at container startup.
- Cloud Storage FUSE volume mounts are provided by Cloud Run; no FUSE package is required in the image. The mount must be ready before the container starts. Cloud Run documents a 30-second mount startup limit, so verify the bucket/region/network path before the first GPU execution.
- The Cloud Run Job must run one task at a time (`taskCount=1`, parallelism 1), set `maxRetries=0` to prevent an automatic second paid render after an ambiguous failure, and use a task timeout of at least 4200 seconds. The worker's inference subprocess timeout is 3600 seconds, leaving ten minutes for container startup, preflight, and signed callbacks.
- Planned GPU profile: one NVIDIA RTX PRO 6000 Blackwell GPU in `asia-southeast1` (Singapore), with at least 20 vCPU and 80 GiB memory. Configure non-zonal GPU redundancy. GPU availability/quota, actual CUDA driver compatibility, model loading, inference, and real cost remain unverified until a separately approved GPU test.
- The Render caller needs `run.jobs.runWithOverrides` and `run.operations.get` on the named job (Cloud Run Developer is the documented starting role). The Job execution service account needs `storage.objects.get` on the model bucket and Secret Manager access to the R2 and callback secrets. Mount the model bucket in the same region where possible. The initial five-file model upload is a separate one-time transfer step; it is not automated by this PR.
- Required Render secrets/config: `GOOGLE_SERVICE_ACCOUNT_JSON` (or `GCP_SERVICE_ACCOUNT_JSON`), `LTX25_CLOUD_RUN_PROJECT_ID`, `LTX25_CLOUD_RUN_REGION`, `LTX25_CLOUD_RUN_JOB`, `LTX25_CALLBACK_URL`, `LTX25_CALLBACK_SECRET`, `LTX25_PAYLOAD_ENCRYPTION_KEY` (32-byte base64 or hex), and `LTX25_CUSTOMER_ENABLED`. Configure `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `LTX25_PILOT_ENABLED=true` on the Cloud Run Job itself.
- No Cloud Run Job, bucket, GPU, model download, or deployment is created by this source-code branch.

Cloud Run references:
- https://docs.cloud.google.com/run/docs/execute/jobs
- https://docs.cloud.google.com/run/docs/configuring/jobs/cloud-storage-volume-mounts
- https://docs.cloud.google.com/run/docs/configuring/jobs/gpu

## Legacy RunPod design reference

The following section documents the previous RunPod pilot and is retained only as historical reference. It is not the active entrypoint or backend provider on this branch.

## Legacy worker behavior

- RunPod Serverless entrypoint: `runpod_entrypoint.py`.
- Input validation: prompt, optional private R2 conditioning image, 6/8/10-second duration, 720p/1080p resolution, aspect ratio, seed, and standard quality profile.
- Image-to-video: accepts one JPEG, PNG, or WebP reference image uploaded to the private R2 bucket; the worker downloads it using a short-lived signed URL, checks the owner/job object namespace and image signature, deletes the private input object, then invokes the official CLI with the image as frame 0 at strength 1.0. No image is required for text-to-video.
- Output dimensions: 720p uses 1280×720 landscape, 720×1280 portrait, or 720×720 square; 1080p uses 1920×1080 landscape, 1080×1920 portrait, or 1080×1080 square. The model canvas is rounded up to the nearest 64-pixel two-stage VAE grid and FFmpeg center-crops the padded edge to the exact requested dimensions.
- Model-pack validation: checks the five required official distilled split components without loading them into GPU memory; the duration head is optional because this worker supplies an explicit frame count.
- Inference adapter: invokes the official `ltx_pipelines.distilled` Python CLI.
- Memory optimization: defaults to official `--quantization fp8-cast` for the BF16 transformer, plus `--offload cpu` to stream weights from host RAM; the CUDA allocator uses expandable segments.
- Model lifecycle: the current worker intentionally invokes the official LTX CLI in a subprocess per job. A persistent `DistilledPipeline` object alone is not a warm-model solution: the pinned upstream blocks build and release the text encoder, transformer, upsampler, and decoders around their individual operations. Any future warm-cache optimization must change and test those lifecycle boundaries deliberately; do not claim that keeping the pipeline object alive keeps all weights resident on the GPU.
- Output finalization: crops the padded model canvas to exact 720p/1080p dimensions and re-encodes video/audio with FFmpeg.
- Output validation: checks the finalized MP4 with ffprobe and requires both video and audio streams.
- Output delivery: uploads the result to Cloudflare R2 and returns a short-lived signed URL.
- Fail-closed switch: `LTX25_PILOT_ENABLED=false` by default.
- Standard generation profile only. The 1080p path requests larger native output dimensions than 720p; its peak VRAM, latency, and cost must be measured on the selected RunPod GPU before customer enablement.

The worker does not download model weights automatically and does not silently fall back to Agnes or fal.ai.

## Queueing, concurrency, and scaling

- The first pilot is deliberately configured as RunPod Serverless Flex with minimum workers 0, maximum workers 1, and one GPU per worker.
- Requests from every customer/location (for example Mwanza and Dar es Salaam) reach the same cloud endpoint. The RunPod endpoint queue holds pending requests; a single available worker processes one GPU inference at a time. A customer can submit a job while another is rendering; their job waits in the endpoint queue rather than requiring the customer to stay online.
- The in-process lock is a final safety guard: if two invocations are delivered to the same Python worker simultaneously, the second receives a retryable `WORKER_BUSY` response instead of competing for VRAM. Normal pilot operation relies on RunPod's queue dispatching one job to the single worker at a time.
- To render two videos simultaneously, raise the endpoint maximum to 2 workers and provide capacity for two GPUs. Each worker has its own process/model memory; each active GPU worker incurs its own compute charges. More workers reduce queue waiting under load but increase cost. Do not raise this setting until per-job cold/warm timings, memory use, and cost are measured and the user approves the additional spend.
- Minimum workers 0 allows scale-to-zero after the idle timeout. A new request may wait for worker startup and model initialization (cold start). Keeping a worker warm can reduce waiting but incurs ongoing compute charges; do not enable minimum warm workers by default for the cost-conscious pilot.

This is cloud-side concurrency: customer geography does not select a separate GPU. Scaling is controlled by the endpoint's worker count, not by Mwanza/Dar es Salaam location.

## Official LTX source and environment

Pinned source repository: `Lightricks/LTX-2` at commit `c3a7efb18256cba2d76cc32f5b47811d7c9ad642`.

The official PyTorch API uses the `ltx-pipelines` package and the `ltx_pipelines.distilled` module for the distilled text-to-video workflow. The pinned source was checked directly: it contains the split-model CLI arguments used by this worker, including transformer/text-encoder/video-VAE/audio-VAE/duration-head/spatial-upsampler paths, `--prompt`, `--seed`, `--height`, `--width`, `--frame-rate`, `--num-frames`, `--output-path`, `--offload`, and `--quantization`. The pinned CLI exposes `fp8-cast`; the official factory converts the BF16 transformer checkpoint to FP8 on load. This does not require a separate FP8 checkpoint or a new model download.

Official references:
- https://docs.ltx.io/open-source-model/integration-tools/pytorch-api/
- https://docs.ltx.io/open-source-model/getting-started/quick-start
- https://github.com/Lightricks/LTX-2/tree/c3a7efb18256cba2d76cc32f5b47811d7c9ad642

## Memory optimization plan

The pilot now defaults to:
- LTX25_QUANTIZATION=fp8-cast: official online BF16-to-FP8 casting for the transformer. It targets transformer weight memory; it does not halve every component or guarantee a specific VRAM requirement.
- LTX25_OFFLOAD=cpu: the official pipeline streams transformer weights from host RAM to the GPU in layers. This can reduce peak VRAM but increases host-RAM requirements and may slow generation.
- PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True: enables PyTorch's expandable CUDA allocator segments to help reduce allocator fragmentation.

Only fp8-cast and none are accepted for LTX25_QUANTIZATION in this BF16 pilot. fp8-scaled-mm is intentionally not enabled because it expects an FP8 checkpoint; NVFP4 is not enabled because it requires Blackwell-compatible hardware and additional kernel dependencies not installed in this image. Do not select a GPU based on VRAM size alone: the exact GPU model, FP8 support, host RAM, and the whole pipeline's peak memory must be measured.

The user's selected first pilot tier is RunPod's 96 GB GPU group, with RTX PRO 6000 Workstation Edition selected in the console at the displayed rate of USD 3.69/GPU-hour. RunPod may pool multiple 96 GB GPU models under this group, so the physical GPU must be verified from worker logs at runtime. This is a selection, not a measured benchmark. No inference, model download, or GPU charge has been performed by this code change.

## Model pack and storage caution

The official LTX-2.5 model card lists these split components for its distilled workflow:

- `diffusion_models/ltx-2.5-22b-distilled-transformer-bf16.safetensors`
- `text_encoders/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors`
- `vae/ltx-2.5-video-vae-bf16.safetensors`
- `vae/ltx-2.5-audio-vae-bf16.safetensors`
- `latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors`

The duration head (`model_patches/ltx-2.5-duration-head-bf16.safetensors`) is optional when `--num-frames` is supplied. This worker always supplies an explicit frame count for its 6/8/10-second presets, so the duration head is not part of the required download set. If it is present, the worker passes it to the CLI; if absent, generation still uses the explicit frame count.

Using the file sizes visible in the Hugging Face listing, the five required files total approximately **71.1 GB decimal (about 66 GiB)**. Plan additional volume space for cache metadata, temporary video output, and operational headroom. The optional duration head adds only about 3.84 MB.

**Why Hugging Face shows 201 GB:** that is the size of the whole repository, which contains multiple alternative transformer variants and other files. It is not the amount we intend to download for this distilled pilot. We must still verify the exact selected files, their current sizes, and RunPod's cache/billing behavior before downloading anything.

Do not download the repository to the user's computer.

**Important RunPod cache limitation:** RunPod's current Model Store documentation says that when a Hugging Face repository contains multiple quantization/model variants, the cache may download all variants rather than only the files used by this pipeline. LTX-2.5's repository is shown as approximately 201 GB and contains multiple folders/variants. Therefore, do not attach this repository as a RunPod cached model until the exact cache behavior and resulting storage footprint are confirmed. A safer alternative is downloading only the five required files to a controlled storage location. The user has prepared a selective downloader for this purpose; it remains a dry run until storage cost, mount compatibility, gated access, and budget are approved.

RunPod references:
- https://www.runpod.io/blog/building-runpods-model-store
- https://github.com/runpod/runpod-plugins-official/blob/main/plugins/runpod/skills/runpodctl/reference/model-caching.md

**Hugging Face access verification:** seeing the repository tree/folder names alone does not prove gated weight access; Hugging Face can show a file listing preview while still restricting file contents/downloads. Before creating a token, open one of the actual required `.safetensors` files and confirm that the page permits access/download rather than showing a gated-access prompt. Do not download it yet.

Accept the model terms on Hugging Face before downloading from `Lightricks/LTX-2.5`. Use a Hugging Face read token with access to the gated repository if required. Avoid a separate Network Volume unless cache testing proves it necessary.

## Hugging Face token handling

The user has confirmed that the model files page is visible and that the Hugging Face account has an Access Tokens settings page. No token has been created or shared yet.

When a token is needed:
1. Create a **fine-grained, read-only** token, not a write token.
2. Enable the Hugging Face **read access to contents of gated public repositories** permission (the “read gated repos” scope). If the UI also offers repository-level restriction, limit it to `Lightricks/LTX-2.5`.
3. Do not grant write, organization, billing, or unrelated repository permissions.
4. Store the token only in the RunPod secret/environment-variable manager when the endpoint is ready.
5. Never paste the token into ChatGPT, GitHub, source code, logs, screenshots, or a public issue. If it is exposed, revoke it in Hugging Face and create a replacement.

Do not create the token until the RunPod setup step is ready; the user should retain control of the secret.

## Build status

Latest verified GitHub Actions on 2026-12-02, commit `e45a712f8d02cd8be260a8d3079689c4742452b0`:
- CPU-only test workflow run #57: success, including unit tests and a container build without model weights/GPU.
- Private GHCR image publish workflow run #14: success, including Docker build and push.
These checks prove code tests and image construction only. They do not prove GPU inference, model loading, output quality, R2 delivery, or actual runtime costs.

For a local build from the repository root:

    docker build -f workers/ltx25/Dockerfile -t mlimani-ltx25-pilot:preflight workers/ltx25

The image does not contain the model weights.

## Request timing and frame grid

The pilot accepts 6/8/10 seconds at 24 fps. The resulting frame counts are 145/193/241, each satisfying the model's 8k+1 temporal frame grid. The encoded playback duration may differ slightly from the nominal whole-second request; validate the actual MP4 duration after the first real inference.

## Required worker environment

- `LTX25_PILOT_ENABLED=false` until the endpoint and billing configuration are reviewed.
- `LTX25_MODEL_DIR=/runpod-volume/ltx25-models` (default; matches the selective downloader destination on the mounted volume)
- `LTX25_OFFLOAD=cpu` (default; reduces GPU memory pressure but may increase generation time)
- `LTX25_QUANTIZATION=fp8-cast` (default; BF16 transformer is cast to FP8 at load time)
- `LTX25_EXECUTION_TIMEOUT_SECONDS=360` (keeps the inference subprocess below the RunPod 420-second execution limit, leaving time for validation and R2 upload)
- `R2_ENDPOINT`
- `R2_BUCKET`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- Optional: `R2_REGION=auto`, `R2_URL_TTL_SECONDS=3600`

Cloudflare R2 bucket `mlimani-ai-videos`, endpoint, region, URL TTL, and the two R2 credentials have been entered in the RunPod template by the user. Actual bucket reachability has not yet been tested by the worker. Store credentials only as RunPod secrets, never in Git or chat. The worker performs an authenticated R2 bucket-access check before inference and fails closed if the bucket cannot be reached.

## RunPod endpoint configuration — after storage preflight

- Keep RunPod Cached Model unselected for this pilot; it may fetch unwanted variants from the 201 GB repository.
- Use a dedicated persistent volume only after confirming it can attach to the selected Serverless GPU data center and reviewing its monthly charge.
- Mount it at `/runpod-volume`; the selective downloader writes the five required files under `/runpod-volume/ltx25-models`.
- Add an authorized Hugging Face read token as a RunPod secret only when gated model access is verified and the download is approved.
- Use Serverless Flex workers, minimum workers 0, maximum workers 1, one GPU per worker.
- Use idle timeout 5 seconds where supported, conservative execution timeout, and disable automatic retries for the pilot.
- No expensive GPU fallback, no customer traffic, and no wallet charging during testing.

Flex workers scale to zero when idle. Billing still includes worker startup/model loading, inference, and idle timeout. Do not assume the cost per clip until measured.

## Spend guardrails

The previously discussed USD 3 pilot cap has been withdrawn by the user; there is no fixed pilot budget cap currently agreed. This is **not** authorization to add credits, enable auto-recharge, create paid storage, launch workers, download model weights, or run GPU inference. Review the exact storage and GPU charges with the user and obtain explicit approval before any paid resource is created or started. No endpoint has been created and no GPU inference or model download has been run.

## Next steps

1. Verify the five required model files for the pinned distilled pipeline and their sizes; the duration head is optional for this worker.
2. Confirm a Cloudflare R2 bucket and create a restricted access key; keep secrets private.
3. If required, create a fine-grained Hugging Face read token and add it directly as a RunPod secret.
4. Review current RunPod cached-model behavior, GPU rates, storage fees, and billing controls.
5. Only after storage preflight, have the user top up credits in their own RunPod account.
6. Create one Flex endpoint and run one controlled manual test only after explicit user approval.
7. Measure worker runtime, actual cost, output delivery, video/audio quality, and VRAM before considering customer usage.

## Pilot isolation and tenant safety

- Until Mlimani's backend supplies an authenticated, server-verified tenant identity, every output is written under the fixed `pilot` storage namespace. A caller-provided `owner_id` is ignored; it cannot select another company's storage path.
- This worker is not a customer-facing endpoint and must not receive customer jobs during the pilot. Do not treat the storage namespace as tenant authorization. Before production integration, the backend must authenticate the user, resolve company membership server-side, inject a trusted tenant identifier, and enforce per-tenant authorization and quotas.
- Keep the RunPod endpoint credential server-side. Never place it in browser code or expose it in the Mlimani frontend.


## Selective model downloader (prepared; not executed)

```bash
python workers/ltx25/selective_download.py --revision <IMMUTABLE_HF_COMMIT_SHA>
```

The command above is a **dry run**. It prints the exact five filenames and an estimated size of about 66 GiB; it makes no Hugging Face request and downloads nothing.

The downloader uses five individual `hf_hub_download` calls. It does **not** use `snapshot_download`, wildcards, or a full-repository clone. It requires an immutable Hugging Face commit SHA, downloads sequentially, checks free space for the estimated files plus 20 GiB headroom, and validates that each returned file exists and is non-empty. It never prints the Hugging Face token.

Only when storage, gated access, and budget are ready, run it in the secured execution environment with `HF_TOKEN` stored as a secret:

```bash
HF_TOKEN is supplied through the secret manager; do not type it into this command.
python workers/ltx25/selective_download.py \
  --revision <IMMUTABLE_HF_COMMIT_SHA> \
  --execute \
  --confirm-download LTX25-FIVE-FILES
```

Do not run this download yet. The exact immutable model revision must first be recorded from the official Hugging Face repository. The estimated sizes are planning values, not cryptographic checksums. The script does not upload model weights to R2; it downloads them to the selected RunPod volume. R2 remains for generated video outputs.


## Pinned LTX-2.5 model revision

The Hugging Face model API reported repository commit `69ecadd4932572caf956135d41cbcdbd697aa442` (last modified 2026-11-26). The downloader requires this immutable 40-character revision rather than the moving `main` branch. This revision was read from public repository metadata; it does **not** prove that gated weight access has been granted to the user's account. Confirm access in the logged-in Hugging Face account before any download.
