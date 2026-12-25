from __future__ import annotations

import logging
from collections.abc import Callable
from pathlib import Path
from typing import Any

from app.storage import STEM_NAMES

logger = logging.getLogger(__name__)

_separator = None
_separator_key: tuple[str, str, int | None] | None = None


def compute_progress(info: dict[str, Any]) -> int:
    """Вычисляет прогресс разделения (0..99) из callback-словаря Demucs."""
    audio_length = int(info.get("audio_length") or 0)
    if audio_length <= 0:
        return 0
    models = max(int(info.get("models") or 1), 1)
    model_idx = max(int(info.get("model_idx_in_bag") or 0), 0)
    segment_offset = max(int(info.get("segment_offset") or 0), 0)

    frac = min(segment_offset / audio_length, 1.0)
    percent = int(((model_idx + frac) / models) * 100)
    return max(0, min(percent, 99))


class ProgressTracker:
    """Отслеживает монотонный прогресс и ограничивает частоту обновлений."""

    def __init__(
        self,
        on_progress: Callable[[int], None] | None,
        min_step: int = 3,
    ) -> None:
        self._on_progress = on_progress
        self._min_step = max(1, min_step)
        self._max_progress = 0
        self._last_reported = -1

    @property
    def current(self) -> int:
        return self._max_progress

    def __call__(self, info: dict[str, Any]) -> None:
        if self._on_progress is None:
            return
        value = compute_progress(info)
        if value <= self._max_progress:
            return
        self._max_progress = value
        if self._last_reported < 0 or (value - self._last_reported) >= self._min_step:
            self._last_reported = value
            self._on_progress(value)


def verify_device(device: str) -> tuple[bool, str | None]:
    """Проверяет доступность CUDA и логирует устройство воркера."""
    import torch

    cuda_available = torch.cuda.is_available()
    gpu_name = torch.cuda.get_device_name(0) if cuda_available else None
    logger.info(
        "Worker device check: demucs_device=%s, cuda_available=%s, gpu=%s",
        device,
        cuda_available,
        gpu_name or "none",
    )
    if device.startswith("cuda") and not cuda_available:
        raise RuntimeError(
            f"Requested DEMUCS_DEVICE={device!r}, but CUDA is not available"
        )
    return cuda_available, gpu_name


def get_separator(model: str, device: str, segment: int | None = None):
    """Ленивая загрузка модели: один экземпляр на процесс воркера.

    Импорты torch и demucs выполняются внутри функции, чтобы процесс API
    никогда не импортировал torch.
    """
    global _separator, _separator_key

    import demucs.api

    cuda_available, gpu_name = verify_device(device)

    key = (model, device, segment)
    if _separator is None or _separator_key != key:
        if cuda_available and device.startswith("cuda"):
            logger.info(
                "Loading Demucs model=%s on %s (%s), segment=%s",
                model,
                device,
                gpu_name,
                segment,
            )
        else:
            logger.info(
                "Loading Demucs model=%s on %s (cuda_available=%s), segment=%s",
                model,
                device,
                cuda_available,
                segment,
            )
        _separator = demucs.api.Separator(
            model=model,
            device=device,
            segment=segment,
            progress=False,
        )
        _separator_key = key

    return _separator


def separate_file(
    input_path: str | Path,
    out_dir: str | Path,
    model: str,
    device: str,
    segment: int | None = None,
    on_progress: Callable[[int], None] | None = None,
    min_progress_step: int = 3,
) -> list[str]:
    """Разделяет аудиофайл на стемы и сохраняет их в out_dir как MP3."""
    import demucs.api

    in_file = Path(input_path)
    target_dir = Path(out_dir)
    if not in_file.is_file():
        raise FileNotFoundError(f"Input file not found: {in_file}")
    target_dir.mkdir(parents=True, exist_ok=True)

    sep = get_separator(model=model, device=device, segment=segment)
    tracker = ProgressTracker(on_progress=on_progress, min_step=min_progress_step)
    sep.update_parameter(callback=tracker, callback_arg={})

    try:
        _, stems = sep.separate_audio_file(in_file)
    finally:
        sep.update_parameter(callback=None, callback_arg=None)

    missing = [name for name in STEM_NAMES if name not in stems]
    if missing:
        raise RuntimeError(f"Model {model!r} did not produce expected stems: {', '.join(missing)}")

    tmp_files: list[Path] = []
    try:
        for name in STEM_NAMES:
            tmp_path = target_dir / f".{name}.tmp.mp3"
            tmp_files.append(tmp_path)
            demucs.api.save_audio(stems[name], tmp_path, samplerate=sep.samplerate)
            tmp_path.replace(target_dir / f"{name}.mp3")
    except Exception:
        for tmp_path in tmp_files:
            if tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
        raise

    return list(STEM_NAMES)
