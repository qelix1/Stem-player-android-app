import json
import pathlib
import uuid
from typing import Any

from app.config import settings

STEM_NAMES: tuple[str, ...] = ("vocals", "drums", "bass", "other")
VALID_STEMS: frozenset[str] = frozenset(STEM_NAMES)


def jobs_root() -> pathlib.Path:
    return pathlib.Path(settings.data_dir) / "jobs"


def validate_job_id(job_id: str) -> str:
    try:
        valid_uuid = uuid.UUID(job_id)
    except ValueError:
        raise ValueError(f"Invalid job_id: {job_id}") from None
    return str(valid_uuid)


def job_dir(job_id: str) -> pathlib.Path:
    return jobs_root() / validate_job_id(job_id)


def input_path(job_id: str) -> pathlib.Path:
    return job_dir(job_id) / "input.mp3"


def meta_path(job_id: str) -> pathlib.Path:
    return job_dir(job_id) / "meta.json"


def stem_path(job_id: str, stem: str) -> pathlib.Path:
    if stem not in VALID_STEMS:
        raise ValueError(f"Incorrect stem: {stem}")
    return job_dir(job_id) / "stems" / f"{stem}.mp3"


def job_exists(job_id: str) -> bool:
    try:
        return meta_path(job_id).is_file()
    except ValueError:
        return False


def all_stems_exist(job_id: str) -> bool:
    try:
        return all(stem_path(job_id, stem).is_file() for stem in STEM_NAMES)
    except ValueError:
        return False


def stem_url(job_id: str, stem: str) -> str:
    valid_id = validate_job_id(job_id)
    if stem not in VALID_STEMS:
        raise ValueError(f"Incorrect stem: {stem}")
    base = settings.public_base_url.rstrip("/")
    return f"{base}/api/v1/jobs/{valid_id}/stems/{stem}"


def all_stem_urls(job_id: str) -> dict[str, str]:
    return {stem: stem_url(job_id, stem) for stem in STEM_NAMES}


def update_meta(job_id: str, **fields: Any) -> None:
    path = meta_path(job_id)
    data: dict[str, Any] = {}
    if path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            data = {}
    data.update(fields)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


class FileTooLargeError(Exception):
    """Кастомное исключение для превышения размера файла."""


def save_upload_file_stream(
    file,
    destination: pathlib.Path,
    max_bytes: int,
    chunk_size: int = 1024 * 1024,
) -> int:
    """
    Потоково сохраняет UploadFile на диск.
    Возвращает реальный размер сохранённого файла.
    """
    total_size = 0
    try:
        with open(destination, "wb") as buffer:
            while chunk := file.file.read(chunk_size):
                total_size += len(chunk)
                if total_size > max_bytes:
                    raise FileTooLargeError(f"Превышен лимит в {max_bytes} байт")
                buffer.write(chunk)
        return total_size
    except Exception:
        if destination.exists():
            destination.unlink()
        raise
