import logging
from datetime import datetime, timezone

from celery.signals import worker_ready

from app.config import settings
from app.storage import input_path, job_dir, update_meta
from app.worker.celery_app import celery_app
from app.worker.separation import separate_file, verify_device

logger = logging.getLogger(__name__)


@worker_ready.connect
def log_worker_device(**kwargs) -> None:
    """При старте воркера логируем доступность GPU и падаем, если cuda недоступна."""
    verify_device(settings.demucs_device)


@celery_app.task(bind=True)
def separate(self, job_id: str) -> dict[str, list[str]]:
    job_path = job_dir(job_id)
    in_file = input_path(job_id)
    if not in_file.is_file():
        raise RuntimeError(f"Input file not found: {in_file}")

    stems_dir = job_path / "stems"
    stems_dir.mkdir(parents=True, exist_ok=True)

    started_at = datetime.now(timezone.utc).isoformat()
    update_meta(job_id, started_at=started_at, status="processing")
    logger.info(
        "[job=%s] Starting separation (model=%s, device=%s, segment=%s)",
        job_id,
        settings.demucs_model,
        settings.demucs_device,
        settings.demucs_segment,
    )

    def on_progress(percent: int) -> None:
        logger.debug("[job=%s] Separation progress: %d%%", job_id, percent)
        self.update_state(state="PROGRESS", meta={"progress": percent})

    try:
        stems = separate_file(
            input_path=in_file,
            out_dir=stems_dir,
            model=settings.demucs_model,
            device=settings.demucs_device,
            segment=settings.demucs_segment,
            on_progress=on_progress,
        )
    except Exception as exc:
        update_meta(
            job_id,
            finished_at=datetime.now(timezone.utc).isoformat(),
            status="failed",
            error=str(exc)[:500],
        )
        logger.exception("[job=%s] Separation failed", job_id)
        raise

    finished_at = datetime.now(timezone.utc).isoformat()
    update_meta(job_id, finished_at=finished_at, status="done")
    logger.info("[job=%s] Separation finished", job_id)
    return {"stems": stems}
