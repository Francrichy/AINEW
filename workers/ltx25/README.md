# LTX-2.5 RunPod Serverless worker

This directory is an isolated pilot adapter. It does not change the existing Agnes/fal.ai worker.

## Current status

- Request validation and fail-closed handler stub are present.
- RunPod Serverless entrypoint and CUDA runtime Dockerfile are prepared.
- Inference is intentionally not implemented yet.
- The Dockerfile does not download LTX model weights.
- Do not create a paid endpoint or run a GPU job until the image, model access, storage plan, and billing are reviewed.

## Official model environment

The official LTX-2 documentation currently specifies Python 3.12+, CUDA 12.7+, and PyTorch 2.7. The native Python integration is the ltx-pipelines package in the official Lightricks/LTX-2 repository. Its documented setup is uv sync; the LTX-2.5 distilled pipeline uses split component weights. See:

- https://docs.ltx.io/open-source-model/integration-tools/pytorch-api
- https://docs.ltx.io/open-source-model/getting-started/quick-start
- https://github.com/Lightricks/LTX-2

The Dockerfile uses a CUDA 12.8 runtime base and installs the official repository environment, plus the RunPod SDK. It deliberately does not fetch weights. The repository ref defaults to main; before a production image is built, pin this to a reviewed commit SHA so builds are reproducible.

## Build (not run yet)

From the repository root:

    docker build -f workers/ltx25/Dockerfile --build-arg LTX_REPO_REF=REVIEWED_COMMIT_SHA -t mlimani-ltx25-pilot:preflight workers/ltx25

The build may download Python packages and compile dependencies, but it does not start GPU inference or download model weights. Do not run this build on a paid cloud builder without checking its charges first.

## RunPod configuration reference

When integration is complete and approved:

- Serverless Flex worker
- Minimum workers: 0
- Maximum workers: 1 for first test
- One GPU per worker
- Idle timeout: 5 seconds where supported
- Conservative execution timeout
- No automatic retries during the pilot
- No higher-priced GPU fallback
- No customer traffic or wallet charging during testing

Scale-to-zero avoids an always-on GPU, but cold start/model loading, execution, and idle time can still be billed.

## Model files

The official distilled LTX-2.5 workflow uses split files. Model access and license acceptance must be completed on Hugging Face before downloading. Store weights on an appropriate persistent volume; do not bake the large weights into the container image or commit them to Git.

## Next engineering tasks

1. Pin the official LTX-2 source repository to a reviewed commit.
2. Verify the actual dependency lock and Docker build in a non-production environment.
3. Implement model loading from the mounted volume and validate all required component paths.
4. Implement one controlled text-to-video call and MP4 output validation.
5. Add output upload/callback handling compatible with the existing Mlimani job contract.
6. Measure cold-start and generation time before enabling customer usage.
