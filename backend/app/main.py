from fastapi import FastAPI

from app.api.jobs import router as jobs_router
from app.schemas import HealthResponse

app = FastAPI(title="Stem Player")
app.include_router(jobs_router)


@app.get("/health", response_model=HealthResponse, tags=["health"])
def health() -> HealthResponse:
    return HealthResponse(status="ok")
