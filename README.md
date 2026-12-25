# Stem Player

Мобильный стем-плеер (вокал, ударные, бас, остальные инструменты) с асинхронным бэкендом разделения аудио на **Demucs**.

**Стек:** FastAPI + Celery + Redis + Demucs (`htdemucs`, Python API) + Docker Compose (CPU / NVIDIA GPU) + React Native (Expo, `react-native-audio-api`).

## Структура проекта

```text
├── backend/
│   ├── app/
│   │   ├── main.py              # FastAPI + /health
│   │   ├── config.py            # Настройки из env (pydantic-settings)
│   │   ├── schemas.py           # Pydantic-контракты API
│   │   ├── storage.py           # Локальное хранилище задач и стемов
│   │   ├── api/jobs.py          # POST /api/v1/jobs, GET status, GET stem
│   │   └── worker/
│   │       ├── celery_app.py    # Celery + Redis
│   │       ├── separation.py    # Ленивый Demucs Separator + callback прогресса
│   │       └── tasks.py         # Задача separate + проверка GPU на worker_ready
│   ├── tests/                   # pytest-тесты API и разделения
│   ├── requirements-api.txt
│   ├── requirements-worker.txt
│   └── Dockerfile               # Multi-stage: лёгкий api и worker с torch/demucs/ffmpeg
├── mobile/                      # Expo TypeScript-приложение
│   ├── app.json                 # react-native-audio-api + usesCleartextTraffic (Android)
│   ├── App.tsx
│   ├── src/
│   │   ├── api/client.ts
│   │   ├── audio/StemEngine.ts  # Синхронный старт 4 стемов, Mute/Solo, AnalyserNode
│   │   ├── hooks/useJobPolling.ts
│   │   └── screens/{UploadScreen,PlayerScreen}.tsx
│   └── tests/
├── docker-compose.yml           # redis, api, worker (CPU), flower
├── docker-compose.gpu.yml       # override для NVIDIA GPU (CUDA)
├── .env.example
└── NOTES.md
```

## Контракт API

| Метод и путь | Описание |
|---|---|
| `GET /health` | Проверка доступности (`200 {"status": "ok"}`) |
| `POST /api/v1/jobs` | Загрузка аудио (`multipart/form-data`, поле `file`) → `202 {"job_id"}` |
| `GET /api/v1/jobs/{job_id}` | Статус (`queued` / `processing` / `done` / `failed`), `progress` (0–100), `stems` |
| `GET /api/v1/jobs/{job_id}/stems/{stem}` | Скачивание MP3 (`vocals`, `drums`, `bass`, `other`) |

Swagger UI доступен по адресу `http://localhost:8000/docs`, мониторинг Celery Flower — `http://localhost:5555`.

## Запуск бэкенда в Docker

1. Скопируйте переменные окружения и при необходимости укажите IP компьютера в локальной сети в `PUBLIC_BASE_URL`:
   ```bash
   cp .env.example .env
   ```
2. **CPU-режим:**
   ```bash
   docker compose up --build
   ```
3. **NVIDIA GPU (Linux с NVIDIA Container Toolkit или Windows через WSL2 + Docker Desktop):**
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.gpu.yml up --build
   ```
   Проверка GPU внутри контейнера:
   ```bash
   docker compose exec worker python -c "import torch; print(torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'no gpu')"
   ```
   *(Если у видеокарты 4–6 ГБ VRAM и возникает `CUDA out of memory`, раскомментируйте `DEMUCS_SEGMENT=7` в `.env`.)*

## Локальный запуск бэкенда (без Docker)

```bash
# Терминал 1: Redis
docker run --rm --network host redis:7-alpine

# Терминал 2: FastAPI
cd backend && DATA_DIR=./data ../.venv/bin/uvicorn app.main:app --reload

# Терминал 3: Celery worker (--pool=solo обязателен для CUDA)
cd backend && DATA_DIR=./data ../.venv/bin/celery -A app.worker.celery_app worker --pool=solo --loglevel=info
```

## Мобильное приложение (Android)

`react-native-audio-api` содержит нативный код и **не работает в Expo Go** — нужна development build:

```bash
cd mobile
npm install
npx expo run:android
```

Настройки сети:
- **Android-эмулятор**: `http://10.0.2.2:8000` (подставляется по умолчанию).
- **Телефон в одной Wi-Fi сети с ПК**: укажите `http://<IP_ПК_в_LAN>:8000` в поле адреса на экране загрузки **и** в `PUBLIC_BASE_URL` на сервере (откройте порт `8000` в брандмауэре).
- **Телефон по USB**: выполните `adb reverse tcp:8000 tcp:8000` и используйте `http://localhost:8000`.

## Тесты

```bash
# Бэкенд (быстрые тесты API и прогресса)
cd backend && ../.venv/bin/pytest -v -m "not slow"

# Бэкенд (включая реальное разделение 5-секундного WAV через Demucs)
cd backend && ../.venv/bin/pytest -v

# Мобильное приложение (TypeScript + юнит-тесты StemEngine и API-клиента)
cd mobile && npm run typecheck && npm test
```
