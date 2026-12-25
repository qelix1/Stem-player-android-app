import json
import uuid
from types import SimpleNamespace

import pytest

from app.config import settings
from app.storage import STEM_NAMES, input_path, job_dir, meta_path, stem_path


def _create_existing_job(tmp_data_dir, with_stems: bool = False) -> str:
    job_id = str(uuid.uuid4())
    jdir = job_dir(job_id)
    jdir.mkdir(parents=True, exist_ok=True)
    input_path(job_id).write_bytes(b"fake-mp3-data")
    meta_path(job_id).write_text(json.dumps({"status": "queued"}), encoding="utf-8")
    if with_stems:
        (jdir / "stems").mkdir(parents=True, exist_ok=True)
        for name in STEM_NAMES:
            stem_path(job_id, name).write_bytes(f"mp3-{name}".encode())
    return job_id


def test_health(client):
    resp = client.get("/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}


def test_create_job_success(client, tmp_data_dir, mock_separate_apply_async):
    payload = b"ID3" + b"\x00" * 1024
    resp = client.post(
        "/api/v1/jobs",
        files={"file": ("song.mp3", payload, "audio/mpeg")},
    )
    assert resp.status_code == 202
    body = resp.json()
    job_id = body["job_id"]
    uuid.UUID(job_id)  # валидный UUID

    assert input_path(job_id).read_bytes() == payload
    meta = json.loads(meta_path(job_id).read_text(encoding="utf-8"))
    assert meta["original_filename"] == "song.mp3"
    assert meta["size_bytes"] == len(payload)

    mock_separate_apply_async.assert_called_once_with(args=[job_id], task_id=job_id)


def test_create_job_invalid_format(client, mock_separate_apply_async):
    resp = client.post(
        "/api/v1/jobs",
        files={"file": ("picture.png", b"\x89PNG\r\n\x1a\n", "image/png")},
    )
    assert resp.status_code == 415
    mock_separate_apply_async.assert_not_called()


def test_create_job_empty_file(client, mock_separate_apply_async):
    resp = client.post(
        "/api/v1/jobs",
        files={"file": ("empty.mp3", b"", "audio/mpeg")},
    )
    assert resp.status_code == 400
    mock_separate_apply_async.assert_not_called()


def test_create_job_too_large(client, tmp_data_dir, monkeypatch, mock_separate_apply_async):
    monkeypatch.setattr(settings, "max_upload_mb", 1)
    too_big = b"\x00" * (1024 * 1024 + 10)
    resp = client.post(
        "/api/v1/jobs",
        files={"file": ("big.mp3", too_big, "audio/mpeg")},
    )
    assert resp.status_code == 413
    mock_separate_apply_async.assert_not_called()
    # Папка задачи должна быть удалена после ошибки
    jobs_dir = tmp_data_dir / "jobs"
    assert not jobs_dir.exists() or list(jobs_dir.iterdir()) == []


def test_get_job_unknown_uuid_returns_404(client):
    resp = client.get(f"/api/v1/jobs/{uuid.uuid4()}")
    assert resp.status_code == 404


def test_get_job_invalid_id_returns_404(client):
    resp = client.get("/api/v1/jobs/not-a-valid-uuid")
    assert resp.status_code == 404


@pytest.mark.parametrize(
    ("celery_state", "celery_info", "expected_status", "expected_progress"),
    [
        ("PENDING", None, "queued", 0),
        ("STARTED", None, "processing", 0),
        ("PROGRESS", {"progress": 42}, "processing", 42),
    ],
)
def test_get_job_states(
    client,
    tmp_data_dir,
    monkeypatch,
    celery_state,
    celery_info,
    expected_status,
    expected_progress,
):
    job_id = _create_existing_job(tmp_data_dir, with_stems=False)
    monkeypatch.setattr(
        "app.api.jobs.AsyncResult",
        lambda jid, app: SimpleNamespace(state=celery_state, info=celery_info),
    )

    resp = client.get(f"/api/v1/jobs/{job_id}")
    assert resp.status_code == 200
    data = resp.json()
    assert data["job_id"] == job_id
    assert data["status"] == expected_status
    assert data["progress"] == expected_progress
    assert data["stems"] is None
    assert data["error"] is None


def test_get_job_success(client, tmp_data_dir, monkeypatch):
    job_id = _create_existing_job(tmp_data_dir, with_stems=True)
    monkeypatch.setattr(
        "app.api.jobs.AsyncResult",
        lambda jid, app: SimpleNamespace(state="SUCCESS", info={"stems": list(STEM_NAMES)}),
    )

    resp = client.get(f"/api/v1/jobs/{job_id}")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "done"
    assert data["progress"] == 100
    assert data["stems"] == {
        stem: f"http://testserver/api/v1/jobs/{job_id}/stems/{stem}"
        for stem in STEM_NAMES
    }


def test_get_job_done_fallback_when_celery_result_expired(client, tmp_data_dir, monkeypatch):
    job_id = _create_existing_job(tmp_data_dir, with_stems=True)
    monkeypatch.setattr(
        "app.api.jobs.AsyncResult",
        lambda jid, app: SimpleNamespace(state="PENDING", info=None),
    )

    resp = client.get(f"/api/v1/jobs/{job_id}")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "done"
    assert data["progress"] == 100
    assert set(data["stems"].keys()) == set(STEM_NAMES)


def test_get_job_failure(client, tmp_data_dir, monkeypatch):
    job_id = _create_existing_job(tmp_data_dir, with_stems=False)
    monkeypatch.setattr(
        "app.api.jobs.AsyncResult",
        lambda jid, app: SimpleNamespace(
            state="FAILURE",
            info=RuntimeError("Demucs failed\nTraceback line 2"),
        ),
    )

    resp = client.get(f"/api/v1/jobs/{job_id}")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "failed"
    assert data["progress"] == 0
    assert data["error"] == "Demucs failed"


def test_get_stem_success(client, tmp_data_dir):
    job_id = _create_existing_job(tmp_data_dir, with_stems=True)
    resp = client.get(f"/api/v1/jobs/{job_id}/stems/vocals")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("audio/mpeg")
    assert resp.content == b"mp3-vocals"


def test_get_stem_missing_returns_404(client, tmp_data_dir):
    job_id = _create_existing_job(tmp_data_dir, with_stems=False)
    resp = client.get(f"/api/v1/jobs/{job_id}/stems/vocals")
    assert resp.status_code == 404


def test_get_stem_invalid_stem_returns_422(client, tmp_data_dir):
    job_id = _create_existing_job(tmp_data_dir, with_stems=True)
    resp = client.get(f"/api/v1/jobs/{job_id}/stems/piano")
    assert resp.status_code == 422


def test_get_stem_invalid_job_id_returns_404(client):
    resp = client.get("/api/v1/jobs/not-a-uuid/stems/vocals")
    assert resp.status_code == 404
