# Заметки и замеры

## Замеры разделения Demucs (`htdemucs`)

| Трек | Длительность | CPU, время | GPU, время | Пиковая VRAM | Примечание |
|---|---|---|---|---|---|
| `9mice - your love.mp3` | 2:00 | ~68 с (1-й запуск с загрузкой модели), ~64–66 с (повторные) | — *(добавить после прогона на Windows GPU)* | — | Python API (`demucs 4.1.0`), Celery `--pool=solo` |
| `tone.wav` (тест) | 0:05 | ~11 с | — | — | `pytest -m slow` |

## Найденные проблемы и решения

1. **`Connection reset by peer` при подключении Celery к Redis в Docker на CachyOS/Arch**
   - Причина: активный `ufw` резал пакеты на интерфейсе `docker0` (`172.17.0.0/16`), из-за чего `docker-proxy` не мог установить соединение с контейнером Redis и рвал сокет по SYN-таймауту (~2 мин).
   - Решение: `sudo ufw allow in on docker0` (или `--network host` для локального Redis).

2. **`ModuleNotFoundError: No module named 'numpy'` в Docker-образе `worker`**
   - Причина: `demucs 4.1.0` импортирует `numpy` в `demucs/transformer.py`, но не указывает `numpy` в метаданных зависимостей wheel.
   - Решение: явно добавили `numpy>=1.26` в `backend/requirements-worker.txt`.

3. **`docker-buildx: permission denied` при сборке на Linux**
   - Причина: у пользовательского плагина `~/.docker/cli-plugins/docker-buildx` отсутствовал флаг `+x`.
   - Решение: `chmod +x ~/.docker/cli-plugins/docker-buildx` либо сборка с `DOCKER_BUILDKIT=0`.

4. **Случайная обложка у скачанных стемов в локальном плеере**
   - Причина: MP3-стемы не содержат встроенной обложки (`APIC`), и десктопные плееры подхватывают картинку из папки `~/Downloads`.
   - Решение: хранить скачанные стемы в отдельной папке (сами файлы чистые).
