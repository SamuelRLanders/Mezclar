import asyncio
import pytest
from backend.app.sessions.session import Session


@pytest.fixture
def started_session():
    s = Session("abc123")
    for pid, name in [("p1", "Casey"), ("p2", "Taylor"), ("p3", "Jordan")]:
        s.add_player(pid, name)
    s.game_id, s.minimum_players, s.maximum_players = "quiplash", 2, 8
    s.game_started = True
    s.phase = "voting"
    s.current_round = 2
    s.current_prompt = "A prompt"
    s.round_groups = {1: [["p1", "p2"], ["p3"]], 2: [["p1", "p3"], ["p2"]]}
    s.group_prompts = {1: {0: "a", 1: "b"}, 2: {0: "c", 1: "d"}}
    s.group_answers = {1: {0: {"p1": "x", "p2": "y"}}}
    s.group_votes = {1: {0: {"p3": "p1"}}}
    s.scores = {"p1": 1}
    s.submitted_players = {"p1"}
    s.waiting_players = ["p3"]
    s.reports[(1, "p1")] = {"p2"}
    s.players["p1"].ready = True
    s.players["p2"].hidden = True
    return s


def test_restart_requires_a_started_game():
    with pytest.raises(ValueError):
        Session("abc123").restart_game()


def test_restart_resets_gameplay_state(started_session):
    started_session.restart_game()
    s = started_session
    assert s.game_started is False
    assert s.phase == "lobby"
    assert s.current_round == 0
    assert s.current_prompt is None
    assert s.round_groups == {} and s.group_prompts == {}
    assert s.group_answers == {} and s.group_votes == {}
    assert s.scores == {}
    assert s.submitted_players == set() and s.waiting_players == []
    assert s.reports == {}


def test_restart_keeps_code_and_players(started_session):
    token = started_session.host_token
    started_session.restart_game()
    s = started_session
    assert s.session_id == "abc123"
    assert s.host_token == token
    assert set(s.players) == {"p1", "p2", "p3"}
    assert s.players["p1"].name == "Casey"
    assert s.players["p2"].hidden is True   # hidden status survives
    assert s.players["p1"].ready is False   # ready is reset


def test_restart_clears_timer_state(started_session):
    started_session.round_duration_seconds = 60
    started_session.game_paused = True
    started_session.paused_remaining = 12.0
    started_session.restart_game()
    assert started_session.round_duration_seconds is None
    assert started_session.game_paused is False
    assert started_session.paused_remaining is None


def test_restart_cancels_a_running_timer(started_session):
    async def run():
        started_session.round_timer_task = asyncio.create_task(asyncio.sleep(60))
        task = started_session.round_timer_task
        started_session.restart_game()
        await asyncio.sleep(0)
        return task

    task = asyncio.run(run())
    assert task.cancelled()
    assert started_session.round_timer_task is None


def test_restart_logs_an_event(started_session):
    started_session.restart_game()
    assert started_session.event_log[-1]["type"] == "game_restarted"