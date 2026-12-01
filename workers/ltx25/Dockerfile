# LTX-2.5 Serverless image skeleton; model weights are not downloaded here.
FROM nvidia/cuda:12.8.1-cudnn-runtime-ubuntu24.04

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_PROJECT_ENVIRONMENT=/opt/LTX-2/.venv \
    LTX25_MODEL_DIR=/runpod-volume/models/ltx-2.5 \
    LTX25_PILOT_ENABLED=false

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3.12 python3.12-venv python3-pip git curl ca-certificates ffmpeg \
    && rm -rf /var/lib/apt/lists/*

RUN curl -LsSf https://astral.sh/uv/install.sh | sh
ENV PATH="/root/.local/bin:/opt/LTX-2/.venv/bin:$PATH"

WORKDIR /opt
ARG LTX_REPO_REF=main
RUN git clone https://github.com/Lightricks/LTX-2.git \
    && cd LTX-2 \
    && git checkout "${LTX_REPO_REF}" \
    && uv sync --frozen --no-dev \
    && uv pip install runpod

WORKDIR /app
COPY handler.py /app/handler.py
COPY model_loader.py /app/model_loader.py
COPY runpod_entrypoint.py /app/runpod_entrypoint.py

CMD ["python", "-u", "runpod_entrypoint.py"]
