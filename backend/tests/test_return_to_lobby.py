import pytest

from backend.app.sessions import registry


@pytest.mark.parametrize("game_id", ["quiplash", "keywords"])
def test_host_can_reset_and_restart_a_completed_game(client, game_id):
    created = client.post("/session", json={
        "settings": {"gameId": game_id, "rounds": 1, "options": {"allowLateJoin": True}},
    }).json()
    code = created["session_id"]
    url = f"/session/{code}"
    headers = {"X-Host-Token": created["host_token"]}
    start = {"game_id": game_id, "minimum_players": 3, "maximum_players": 8}
    for player_id in ["alex", "jo", "sam"]:
        assert client.post(f"{url}/join", json={"name": player_id, "player_id": player_id}).is_success
        assert client.patch(f"{url}/players/{player_id}/ready", json={"ready": True}).is_success

    with client.websocket_connect(f"/ws/session/{code}/host?token={created['host_token']}") as host:
        assert client.post(f"{url}/start", json=start).is_success
        assert host.receive_json()["type"] == "game_started"
        assert client.post(f"{url}/return-to-lobby", headers=headers).status_code == 409
        session = registry.get_session(code)
        session.phase = "finished"
        session.group_answers = {1: {0: {"alex": "old answer"}}}
        session.group_votes = {1: {0: {"jo": "alex"}}}
        session.scores = {"alex": 5}
        session.round_duration_seconds = 60
        assert client.post(f"{url}/return-to-lobby").status_code == 403

        with client.websocket_connect(f"/ws/session/{code}/player/alex") as player:
            assert player.receive_json()["game_started"] is True
            assert host.receive_json()["type"] == "players_updated"
            assert player.receive_json()["type"] == "game_started"
            if game_id == "quiplash":
                assert player.receive_json()["type"] == "game_finished"
                assert player.receive_json()["type"] == "round_joined"
            else:
                assert player.receive_json()["type"] == "keywords_state"
            assert client.post(f"{url}/return-to-lobby", headers=headers).is_success
            restarted = {"type": "game_restarted", "session_id": code}
            assert host.receive_json() == restarted
            assert player.receive_json() == restarted

    lobby = client.get(url).json()
    assert lobby["phase"] == "lobby"
    assert not lobby["game_started"]
    assert lobby["settings"] == created["settings"]
    assert lobby["current_round"] == 0
    assert lobby["round_duration_seconds"] is None
    assert not (lobby["groups"] or lobby["round_results"] or lobby["scores"])
    assert len(lobby["players"]) == 3
    assert all(not player["ready"] for player in lobby["players"])
    assert session.keywords is None
    assert not session.group_votes
    assert not session.group_answers
    with client.websocket_connect(f"/ws/session/{code}/player/alex") as player:
        assert player.receive_json()["game_started"] is False
    assert client.post(f"{url}/start", json=start).is_success
    assert client.get(url).json()["phase"] in {"answering", "playing"}


@pytest.mark.parametrize("reset_route", ["return-to-lobby", "restart"])
def test_reset_preserves_manual_groups_and_contact_export(client, reset_route):
    created = client.post("/session", json={"settings": {
        "gameId": "quiplash",
        "rounds": 1,
        "group_size": 3,
        "group_assignment": "manual",
        "allow_player_info_export": True,
    }}).json()
    url = f"/session/{created['session_id']}"
    host_headers = {"X-Host-Token": created["host_token"]}
    start = {"game_id": "quiplash", "minimum_players": 6, "maximum_players": 8}
    for index in range(6):
        player = {"player_id": f"p{index}", "name": f"Player {index}"}
        if index == 0:
            player.update(share_player_info=True, shared_name="Demo Contact", shared_email="demo@example.test")
        assert client.post(f"{url}/join", json=player).is_success

    initialized = client.post(f"{url}/groups/initialize", headers=host_headers)
    assert initialized.is_success
    groups = initialized.json()["groups"]
    moved_player = groups[0][0]
    assigned = client.patch(f"{url}/groups/assign", headers=host_headers, json={
        "player_id": moved_player, "group_index": 1,
    })
    assert assigned.is_success
    manual_groups = assigned.json()["groups"]
    assert moved_player not in manual_groups[0] and moved_player in manual_groups[1]

    assert client.post(f"{url}/start", json=start).is_success
    if reset_route == "return-to-lobby":
        assert client.post(f"{url}/advance-round", headers=host_headers).is_success
    assert client.post(f"{url}/{reset_route}", headers=host_headers).is_success

    lobby = client.get(url)
    assert lobby.json()["draft_groups"] == manual_groups
    assert "demo@example.test" not in lobby.text
    assert client.get(f"{url}/player-info.csv").status_code == 403
    csv = client.get(f"{url}/player-info.csv", headers=host_headers)
    assert csv.is_success
    assert csv.text.splitlines() == ["Contact Name,Email Address", "Demo Contact,demo@example.test"]

    assert client.post(f"{url}/start", json=start).is_success
    groups = client.get(url).json()["groups"]
    assert [set(player["player_id"] for player in group["players"]) for group in groups] == [
        set(group) for group in manual_groups
    ]
