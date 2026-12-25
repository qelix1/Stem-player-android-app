# syntax=docker/dockerfile:1

FROM python:3.11-slim AS api-base

WORKDIR /app

COPY requirements-api.txt ./
RUN pip install --no-cache-dir -r requirements-api.txt


FROM api-base AS api

COPY app ./app

RUN useradd -m appuser && mkdir -p /data && chown appuser:appuser /data
USER appuser

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]


FROM api-base AS worker

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

ARG TORCH_INDEX=https://download.pytorch.org/whl/cpu
RUN pip install --no-cache-dir torch --index-url ${TORCH_INDEX}

COPY requirements-worker.txt ./
RUN pip install --no-cache-dir -r requirements-worker.txt

COPY app ./app

# Веса моделей кладём в том, чтобы не скачивать их при каждом пересоздании контейнера
ENV TORCH_HOME=/models
RUN useradd -m appuser && mkdir -p /data /models && chown appuser:appuser /data /models
USER appuser

CMD ["celery", "-A", "app.worker.celery_app", "worker", "--pool=solo", "--loglevel=info"]
