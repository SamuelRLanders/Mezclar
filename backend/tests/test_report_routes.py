import json
import pytest
from unittest.mock import AsyncMock
from fastapi.testclient import TestClient

from backend.app.main import app
from backend.app.sessions.registry import get_session
from backend.app.websockets.connection_manager import connection_manager

@pytest.fixture
def client():
    return TestClient(app)

@pytest.fixture
def broadcast(monkeypatch):
    mock = AsyncMock()
    monkeypatch.setattr(connection_manager, "broadcast_to_session", mock)
    return mock