import json
import pathlib
import shutil
import uuid
from datetime import datetime, timezone

from celery.result import AsyncResult
from fastapi import APIRouter, File, HTTPException, UploadFile, status
from fastapi.responses import FileResponse

from app.config import settings
from app.schemas import JobCreated, JobStatus, StemName
from app.storage import (
    FileTooLargeError,
    all_stem_urls,
    all_stems_exist,
    input_path,
    job_dir,
    job_exists,
    meta_path,
    save_upload_file_stream,
    stem_path,
    validate_job_id,
)
from app.worker.celery_app import celery_app
from app.worker.tasks import separate

router = APIRouter(prefix="/api/v1/jobs", tags=["jobs"])

ALLOWED_AUDIO_MIME_TYPES = {
    "audio/mpeg",
    "audio/mp3",
    "audio/wav",
    "audio/x-wav",
    "audio/wave",
    "audio/flac",
    "audio/x-flac",
    "audio/mp4",
    "audio/m4a",
    "audio/x-m4a",
    "audio/aac",
    "audio/ogg",
}


def _is_allowed_audio(file: UploadFile) -> bool:
    ext = pathlib.Path(file.filename or "").suffix.lower()
    allowed_exts = {e.lower() for e in settings.allowed_extensions}
    content_type = (file.content_type or "").lower()

    if ext:
        if ext not in allowed_exts:
            return False
        if content_type and content_type != "application/octet-stream":
            return content_type in ALLOWED_AUDIO_MIME_TYPES or content_type.startswith("audio/")
        return True

    return content_type in ALLOWED_AUDIO_MIME_TYPES


@router.post("", status_code=status.HTTP_202_ACCEPTED, response_model=JobCreated)
def create_job(file: UploadFile = File(...)) -> JobCreated:
    if not _is_allowed_audio(file):
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="Неподдерживаемый формат аудиофайла",
        )

    job_id = str(uuid.uuid4())
    task_dir = job_dir(job_id)
    task_dir.mkdir(parents=True, exist_ok=True)
    file_location = input_path(job_id)
    max_bytes = settings.max_upload_mb * 1024 * 1024

    try:
        written = save_upload_file_stream(file, file_location, max_bytes)
    except FileTooLargeError:
        shutil.rmtree(task_dir, ignore_errors=True)
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"Файл больше {settings.max_upload_mb} МБ",
        ) from None
    except Exception as exc:
        shutil.rmtree(task_dir, ignore_errors=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Ошибка сохранения: {exc}",
        ) from None
    finally:
        file.file.close()

    if written == 0:
        shutil.rmtree(task_dir, ignore_errors=True)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Пустой файл",
        )

    meta_data = {
        "original_filename": file.filename,
        "content_type": file.content_type,
        "size_bytes": written,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "status": "queued",
    }
    meta_path(job_id).write_text(
        json.dumps(meta_data, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    separate.apply_async(args=[job_id], task_id=job_id)
    return JobCreated(job_id=job_id)


@router.get("/{job_id}", response_model=JobStatus)
def get_job(job_id: str) -> JobStatus:
    try:
        valid_id = validate_job_id(job_id)
    except ValueError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job not found") from None

    if not job_exists(valid_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job not found")

    res = AsyncResult(valid_id, app=celery_app)
    state = res.state

    if state == "SUCCESS":
        return JobStatus(
            job_id=valid_id,
            status="done",
            progress=100,
            stems=all_stem_urls(valid_id),
        )

    if state == "PENDING":
        # Если result_expires истёк, Celery возвращает PENDING — проверяем файлы на диске
        if all_stems_exist(valid_id):
            return JobStatus(
                job_id=valid_id,
                status="done",
                progress=100,
                stems=all_stem_urls(valid_id),
            )
        return JobStatus(job_id=valid_id, status="queued", progress=0)

    if state == "STARTED" or state == "RETRY":
        return JobStatus(job_id=valid_id, status="processing", progress=0)

    if state == "PROGRESS":
        info = res.info if isinstance(res.info, dict) else {}
        progress = int(info.get("progress", 0))
        progress = max(0, min(progress, 99))
        return JobStatus(job_id=valid_id, status="processing", progress=progress)

    if state == "FAILURE":
        error_msg = str(res.info) if res.info is not None else "Separation failed"
        # Не отдаём клиенту многострочный traceback — только короткое сообщение
        short_error = error_msg.splitlines()[0][:500] if error_msg else "Separation failed"
        return JobStatus(
            job_id=valid_id,
            status="failed",
            progress=0,
            error=short_error,
        )

    if state == "REVOKED":
        return JobStatus(
            job_id=valid_id,
            status="failed",
            progress=0,
            error="Task was revoked",
        )

    return JobStatus(job_id=valid_id, status="processing", progress=0)


@router.get("/{job_id}/stems/{stem}")
def get_stem(job_id: str, stem: StemName) -> FileResponse:
    try:
        valid_id = validate_job_id(job_id)
    except ValueError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job not found") from None

    path = stem_path(valid_id, stem)
    if not path.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Stem not found")

    return FileResponse(path, media_type="audio/mpeg", filename=f"{stem}.mp3")
