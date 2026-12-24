# LTX-2.5 Cloud Run Jobs worker; model weights are mounted from Cloud Storage.
FROM nvidia/cuda:13.2.0-cudnn-runtime-ubuntu24.04

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_PROJECT_ENVIRONMENT=/opt/LTX-2/.venv \
    LTX25_MODEL_DIR=/mnt/ltx25-models \
    LTX25_PILOT_ENABLED=false \
    LTX25_QUANTIZATION=fp8-cast \
    LTX25_OFFLOAD=cpu \
    LTX25_EXECUTION_TIMEOUT_SECONDS=3600 \
    PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True

# Use HTTPS for Ubuntu mirrors: the CI runner cannot reach the base image's
# default HTTP mirror URLs. Ubuntu 24.04 supplies Python 3.12.
RUN find /etc/apt -type f \( -name '*.sources' -o -name 'sources.list' \) \
      -exec sed -i 's|http://|https://|g' {} + \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
      python3.12 python3.12-venv python3-pip git curl ca-certificates ffmpeg \
    && rm -rf /var/lib/apt/lists/*

RUN curl -LsSf https://astral.sh/uv/install.sh | sh
ENV PATH="/root/.local/bin:/opt/LTX-2/.venv/bin:$PATH"

WORKDIR /opt
ARG LTX_REPO_REF=c3a7efb18256cba2d76cc32f5b47811d7c9ad642
RUN git clone https://github.com/Lightricks/LTX-2.git \
    && cd LTX-2 \
    && git checkout "${LTX_REPO_REF}" \
    # NATTEN's optional wheel index currently returns HTTP 404 at its root. \
    # This worker uses LTX's supported Triton/eager fallback, not the optional natten extra. \
    && python3 - <<'PY' \
from pathlib import Path \
p = Path("packages/ltx-core/pyproject.toml") \
s = p.read_text() \
s = s.replace('natten = { index = "natten" }\\n', '') \
start = s.find('[[tool.uv.index]]\\nname = "natten"\\n') \
if start >= 0: \
    end = s.find('\\n[[tool.uv.index]]', start + 1) \
    if end < 0: end = len(s) \
    s = s[:start] + s[end + 1:] \
p.write_text(s) \
PY \
    && uv sync --package ltx-pipelines --no-dev \
    && uv pip install boto3 huggingface_hub cryptography

WORKDIR /app
COPY handler.py /app/handler.py
COPY model_loader.py /app/model_loader.py
COPY cloud_run_entrypoint.py /app/cloud_run_entrypoint.py
COPY preflight.py /app/preflight.py
COPY selective_download.py /app/selective_download.py

CMD ["python", "-u", "cloud_run_entrypoint.py"]
