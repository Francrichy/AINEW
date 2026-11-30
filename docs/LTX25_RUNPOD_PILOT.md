# LTX-2.5 RunPod Serverless pilot — preparation / controlled pilot

Status: PREPARED / NOT DEPLOYED / NO GPU STARTED

## Current authorization
The user has explicitly replaced the former USD 3 pilot ceiling and authorized proceeding with RunPod Serverless, accepting the initial USD 10 credit top-up requirement. This is authorization for a controlled pilot, not unlimited spending or automatic recurring payments. Do not enable auto-recharge, recurring top-ups, or unbounded retries. Confirm the live console's minimum top-up and current rates before any purchase. No payment or endpoint creation has been performed by this repository update.

## Cost and scale-to-zero design
- Use RunPod Serverless Flex workers with minimum workers = 0 so the GPU scales to zero when idle.
- Begin with maximum workers = 1 and one GPU per worker.
- Use a short idle timeout (5 seconds where supported), a conservative execution timeout, and no automatic application retries.
- Submit only one manual test job at a time.
- Cold start/model loading, execution, and billed idle time are all part of usage; per-second billing does not mean only the rendered-video duration is billed.
- Scale-to-zero avoids an always-running GPU, but it does not guarantee a fixed cost per generated clip.
- Check actual account billing after each test. Do not add further credits or enable auto-pay without a new explicit approval.

## Proposed architecture
- Keep the existing Agnes/fal.ai Film Worker and production routes untouched.
- Add LTX-2.5 as a separate Python-based RunPod Serverless worker/adapter.
- Initially target short AI Video clips only; do not route Long Film jobs to LTX.
- Do not enable customer traffic or wallet charging during the pilot.
- No silent fallback to Agnes, fal.ai, or another paid model.
- Return a clear provider-specific error if LTX is unavailable or the pilot is disabled.

## Endpoint safety settings
- Flex workers only; minimum workers = 0.
- Maximum workers = 1; GPUs per worker = 1.
- Idle timeout = 5 seconds where supported.
- Keep execution timeout enabled and conservative.
- Disable client-side automatic retries and platform retry loops for pilot requests.
- Only one manually submitted test job at a time.
- Restrict GPU type to the exact tested SKU; no higher-priced fallback GPU.
- Do not create an always-on Pod for this Serverless pilot.

These settings reduce cost exposure; they are not a guaranteed per-job price ceiling.

## Preflight
1. Confirm the live RunPod billing balance, top-up minimum, GPU SKU, and current rate.
2. Add only the initial amount explicitly accepted by the user; do not enable auto-recharge.
3. Validate the Python worker locally before creating a paid endpoint.
4. Verify LTX-2.5 model license and runtime requirements for the intended commercial deployment.
5. Check the account billing after the first job before deciding whether to run another.

## Acceptance tests
- One short text-to-video request.
- Validate returned MP4, duration, resolution, aspect ratio, and job cleanup.
- Check native audio synchronization and intelligible Swahili/English speech separately; do not assume native audio guarantees controllable spoken language.
- Record actual billed worker seconds, cold-start time, generation time, and total charge.
- Do not enable customer traffic or wallet charging until quality and actual unit economics are reviewed.

## Current repository findings
The current Node Film Worker is Agnes-only and uses FFmpeg to concatenate clips. Its existing film plan accepts 5/15-second scenes, which does not match the LTX-2.5 short-clip duration options. LTX must be isolated as a separate provider and must not modify the current Agnes worker until its API contract and test output are verified.

## Billing and runtime notes (checked 2026-12-01)
- RunPod bills Serverless worker time per second, including cold start/model loading, execution, and idle timeout.
- Flex workers can scale to zero when idle; min workers = 0 is the key setting to avoid an always-running GPU.
- RunPod's published account spend limit is an account-level hourly guardrail, not a per-job price guarantee.
- Credits are prepaid and may be non-refundable. Confirm the exact minimum and payment terms in the live Billing console before top-up.
- Official LTX-2.5 documentation recommends ComfyUI templates for quickest visual workflow, or the native Python `ltx-pipelines` package for automated integration.
- Official Python stack specifies Python >=3.12, CUDA >=12.7, PyTorch ~=2.7. The model is split into multiple component weights; first-time Hugging Face access requires accepting model terms.
- LTX-2.5 text-to-video can generate synchronized video and audio, but intelligible controlled Swahili/English speech requires a separate acceptance test.
- Use the official LTX-2.5 repository and current documentation, not the older LTX-Video v0.9 repository.

## Current state
This branch contains preparation code/documentation only. No RunPod endpoint has been created, no GPU worker has been launched, no inference request has been sent, no credits have been purchased, and no production code has been changed. The user has authorized the initial USD 10 credit amount, but no payment tool/action is available in this workflow; the user must complete any billing-console payment directly.
