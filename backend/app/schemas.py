from typing import Literal

from pydantic import BaseModel

StemName = Literal["vocals", "drums", "bass", "other"]
JobState = Literal["queued", "processing", "done", "failed"]


class JobCreated(BaseModel):
    job_id: str


class JobStatus(BaseModel):
    job_id: str
    status: JobState
    progress: int
    stems: dict[StemName, str] | None = None
    error: str | None = None


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
