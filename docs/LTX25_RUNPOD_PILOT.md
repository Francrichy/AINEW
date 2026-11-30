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


## Billing verification (checked 2026-12-01)
- RunPod billing documentation says credits are prepaid and deducted as resources are used; the account spend limit is USD 80/hour across resources by default, not a USD 3 lifetime or per-endpoint cap.
- RunPod billing documentation says new users can start with as little as USD 10; credits are non-refundable. The exact minimum and permitted custom amount must be confirmed in the live Billing console before any payment.
- Serverless billing includes worker cold start/model loading, execution, and idle timeout. A failed request can still incur worker charges.
- Max workers = 1, Flex min workers = 0, idle timeout = 5 seconds, execution timeout, and disabled retries reduce exposure but do NOT create a hard USD 3 cap.
- A zero account balance may stop compute, but it is not a reliable USD 3 cap because charges can be accrued before billing settles, and other resources/storage may also consume balance.
- Therefore RunPod cannot currently be safely authorized under this USD 3 cap using only the documented standard account controls. Do not top up USD 10, do not enable auto-pay, and do not create or invoke a paid endpoint.

## Model implementation findings
- Official LTX-2.5 documentation recommends ComfyUI templates for quickest visual workflow, or the native Python `ltx-pipelines` package for automated integration.
- Official Python stack currently specifies Python >=3.12, CUDA >=12.7, PyTorch ~=2.7. The LTX-2.5 model is split into multiple component weights; first-time Hugging Face access requires accepting the model terms.
- The official LTX-2.5 text-to-video workflow generates synchronized video and audio, but intelligible controlled Swahili/English speech still requires a separate acceptance test. Native audio is not a promise of specific spoken words.
- Do not use the older LTX-Video v0.9 repository as the implementation target; use the official LTX-2.5 repository and current docs.

## Safer next step
Continue only with no-cost work: draft and validate the Python worker/container and API contract locally, without downloading large model weights, connecting a paid GPU, or making any hosted inference call. Keep production disabled. Revisit RunPod inference only if the provider offers a genuine per-pilot hard cap at or below USD 3, or the user separately approves a different budget.
