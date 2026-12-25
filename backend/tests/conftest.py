from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.main import app


@pytest.fixture
def tmp_data_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "data_dir", str(tmp_path))
    monkeypatch.setattr(settings, "public_base_url", "http://testserver")
    return tmp_path


@pytest.fixture
def mock_separate_apply_async(monkeypatch):
    mock = MagicMock()
    monkeypatch.setattr("app.api.jobs.separate.apply_async", mock)
    return mock


@pytest.fixture
def client(tmp_data_dir, mock_separate_apply_async):
    with TestClient(app) as c:
        yield c
