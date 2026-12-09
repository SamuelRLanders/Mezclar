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
def running_game(client, broadcast):
    created = client.post("/session", json={}).json()
    sid, token = created["session_id"], created["host_token"]
    session = get_session(sid)
    for pid, name in [("player1", "Alice"), ("player2", "Bob"), ("player3", "Charlie")]:
        session.add_player(pid, name)
    session.game_id, session.minimum_players, session.maximum_players = "quiplash", 2, 8
    session.game_started = True
    session.phase = "answering"
    session.current_round = 1
    session.round_groups = {1: [["player1", "player2"], ["player3"]]}
    session.group_answers = {1: {0: {"player1": "A", "player2": "B"}}}
    session.reports[(1, "player1")] = {"player2"}
    broadcast.reset_mock()
    return client, sid, token, session


def restart(client, sid, token=None):
    headers = {"x-host-token": token} if token is not None else {}
    return client.post(f"/session/{sid}/restart", headers=headers)


def test_host_can_restart(running_game):
    client, sid, token, _ = running_game
    response = restart(client, sid, token)
    assert response.status_code == 200
    assert response.json() == {"session_id": sid, "phase": "lobby"}


def test_restart_requires_host_token(running_game):
    client, sid, token, session = running_game
    assert restart(client, sid).status_code == 403
    assert restart(client, sid, "wrong-token").status_code == 403
    assert session.game_started is True   # nothing changed


def test_restart_unknown_session_returns_404(client, broadcast):
    assert restart(client, "ZZZZ", "any").status_code == 404


def test_restart_before_game_starts_returns_400(running_game):
    client, sid, token, session = running_game
    session.game_started = False
    assert restart(client, sid, token).status_code == 400


def test_restart_resets_state_but_keeps_players(running_game):
    client, sid, token, session = running_game
    assert restart(client, sid, token).status_code == 200
    state = client.get(f"/session/{sid}").json()
    assert state["session_id"] == sid
    assert state["game_started"] is False
    assert state["phase"] == "lobby"
    assert state["current_round"] == 0
    assert {p["player_id"] for p in state["players"]} == {"player1", "player2", "player3"}
    assert session.reports == {}


def test_restart_notifies_everyone(running_game, broadcast):
    client, sid, token, _ = running_game
    assert restart(client, sid, token).status_code == 200
    broadcast.assert_awaited_once()
    assert broadcast.await_args.args[1]["type"] == "game_restarted"
    assert broadcast.await_args.kwargs.get("host_only", False) is False


def test_failed_restart_sends_no_broadcast(running_game, broadcast):
    client, sid, _, _ = running_game
    assert restart(client, sid, "wrong-token").status_code == 403
    broadcast.assert_not_awaited()


def test_game_can_be_started_again_after_restart(running_game):
    client, sid, token, session = running_game
    assert restart(client, sid, token).status_code == 200
    response = client.post(f"/session/{sid}/start", json={
        "game_id": "quiplash", "minimum_players": 2, "maximum_players": 8,
    })
    assert response.status_code == 200, response.json()
    assert session.game_started is True
    assert session.current_round == 1
    assert session.scores == {}