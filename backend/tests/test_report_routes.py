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

@pytest.fixture
def game(client, broadcast):
    created = client.post("/session", json={}).json()
    session_id = created["session_id"]
    host_token = created["host_token"]

    session = get_session(session_id)
    for pid, name in [("player1", "Alice"), ("player2", "Bob"), ("player3", "Charlie")]:
        session.add_player(pid, name, device_token=f"token_{pid}")
    session.current_round = 1
    session.round_groups = {1: [["player1", "player2"], ["player3"]]}
    session.group_answers = {1: {0: {"player1": "Answer A", "player2": "Answer B"}}}

    return client, session_id, host_token, session

def report(client, session_id, reporter="player2", author="player1", round_number=1):
    return client.post(f"/session/{session_id}/report", json={
        "round": round_number,
        "author_id": author,
        "reporter_id": reporter
    })

def host_headers(token):
    return{"x-host-token": token}

def test_valid_report_succeeds(game):
    client, session_id, _, _ = game
    response = report(client, session_id)
    assert response.status_code == 200, response.json()
    assert response.json() == {"message": "Report submitted successfully."}

def test_host_sees_report_details(game):
    client, sid, token, _ = game
    report(client, sid, reporter="player2")
    report(client, sid, reporter="player3")
    response = client.get(f"/session/{sid}/reports", headers=host_headers(token))
    assert response.status_code == 200
    assert response.json() == [{
        "round": 1,
        "player_id": "player1",
        "reported": True,
        "report_count": 2,
        "reporter_ids": ["player2", "player3"],
    }]


def test_unreported_submissions_not_listed(game):
    client, sid, token, _ = game
    response = client.get(f"/session/{sid}/reports", headers=host_headers(token))
    assert response.status_code == 200
    assert response.json() == []


def test_duplicate_report_returns_409(game):
    client, sid, token, _ = game
    report(client, sid)
    response = report(client, sid)
    assert response.status_code == 409
    reports = client.get(f"/session/{sid}/reports", headers=host_headers(token)).json()
    assert reports[0]["report_count"] == 1


def test_self_report_returns_400(game):
    client, sid, _, _ = game
    assert report(client, sid, reporter="player1", author="player1").status_code == 400


def test_unknown_reporter_returns_400(game):
    client, sid, _, _ = game
    assert report(client, sid, reporter="nobody").status_code == 400


def test_author_without_answer_returns_400(game):
    client, sid, _, _ = game
    assert report(client, sid, author="player3").status_code == 400


def test_unknown_session_returns_404(client, broadcast):
    assert report(client, "ZZZZZZ").status_code == 404


def test_reports_requires_host_token(game):
    client, sid, token, _ = game
    report(client, sid)
    assert client.get(f"/session/{sid}/reports").status_code == 403
    assert client.get(
        f"/session/{sid}/reports", headers=host_headers("wrong-token")
    ).status_code == 403


def test_session_state_has_no_report_data(game):
    client, sid, _, _ = game
    report(client, sid)
    state = client.get(f"/session/{sid}").json()
    assert "report" not in json.dumps(state).lower()


def test_report_does_not_touch_event_log(game):
    client, sid, _, session = game
    before = list(session.event_log)
    report(client, sid)
    assert session.event_log == before


def test_report_broadcast_is_host_only(game, broadcast):
    client, sid, _, _ = game
    report(client, sid)
    broadcast.assert_awaited_once()
    assert broadcast.await_args.kwargs["host_only"] is True
    assert broadcast.await_args.args[1]["type"] == "report_submitted"


def test_failed_report_sends_no_broadcast(game, broadcast):
    client, sid, _, _ = game
    report(client, sid, reporter="player1", author="player1")
    broadcast.assert_not_awaited()