# LTX-2.5 RunPod Serverless pilot — preparation only

Status: PREPARED / NOT DEPLOYED / NO GPU STARTED

## Non-negotiable budget rule
The approved total pilot spend ceiling is USD 3.00. Do not create a paid endpoint, launch a worker, add credits, or submit an inference job unless the USD 3 ceiling can be enforced for this pilot. RunPod Serverless bills worker time per second, including model-loading cold start, execution, and billed idle time. A failed or timed-out job can still incur charges.

RunPod's published Serverless A100 80GB rate is USD 2.99/hour. The platform documentation describes an account spend limit of USD 80/hour by default, not a USD 3 per-pilot hard cap. Therefore, an endpoint configured with one worker is only a blast-radius reduction; it is NOT a hard USD 3 spending cap. Manual monitoring alone is not sufficient to claim a guaranteed cap.

## Proposed architecture
- Keep the existing Agnes/fal.ai Film Worker and production routes untouched.
- Add LTX-2.5 as a separate Python-based RunPod Serverless worker/adapter.
- Initially target short AI Video clips only; do not route Long Film jobs to LTX.
- Do not enable customer traffic or wallet charging during the pilot.
- No silent fallback to Agnes, fal.ai, or another paid model.
- Return a clear provider-specific error if LTX is unavailable or the pilot budget gate is closed.

## RunPod endpoint safety settings (when a hard budget gate is available)
- Flex workers only; Active workers = 0.
- Max workers = 1; GPUs per worker = 1.
- Idle timeout = 5 seconds.
- Keep execution timeout enabled and conservative.
- Disable client-side automatic retries and platform retry loops for pilot requests.
- Only one manually submitted test job at a time.
- Purge queued jobs and set Max workers = 0 immediately after the approved test.
- Restrict GPU type to the exact tested SKU; no higher-priced fallback GPU.

These settings reduce risk but do not themselves guarantee the USD 3 ceiling.

## Preflight blockers
1. Confirm a pilot-specific hard spend cap or equivalent isolated balance control that cannot be exceeded by startup, execution, idle time, retries, or storage.
2. Confirm RunPod account access and current billing state. Do not add credits without separate user approval if the required top-up exceeds USD 3.
3. Confirm the exact available GPU SKU and live price before deployment.
4. Build and test the Python worker locally or in a non-GPU environment before any paid inference.
5. Verify LTX-2.5 model license and runtime requirements for the intended commercial deployment.

## Acceptance tests (only after budget protection is verified)
- One short text-to-video request.
- Validate returned MP4, duration, resolution, aspect ratio, and job cleanup.
- Check native audio synchronization and intelligible Swahili/English speech separately; do not assume native audio guarantees controllable spoken language.
- Record actual billed worker seconds, cold-start time, generation time, and total charge.
- Stop after the first test unless remaining budget is explicitly checked and still within the original USD 3 ceiling.

## Current repository findings
The current Node Film Worker is Agnes-only and uses FFmpeg to concatenate clips. Its existing film plan accepts 5/15-second scenes, which does not match the LTX-2.5 short-clip duration options. LTX must be isolated as a separate provider and must not modify the current Agnes worker until its API contract and test output are verified.

## Current state
This document is preparation only. No RunPod endpoint has been created, no GPU worker has been launched, no inference request has been sent, no RunPod credits have been purchased, and no production code has been changed.
