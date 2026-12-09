import pytest

from backend.app.sessions import registry


@pytest.mark.parametrize("reset_route", ["return-to-lobby", "restart"])
def test_feedback_is_private_and_cleared_for_the_next_game(client, reset_route):
    created = client.post("/session", json={"settings": {"rounds": 1}}).json()
    code = created["session_id"]
    session_url = f"/session/{code}"
    host_headers = {"X-Host-Token": created["host_token"]}
    device_headers = {"X-Player-Device-Token": "alex-device"}
    feedback_url = f"{session_url}/feedback"
    player_url = f"{feedback_url}/alex"
    start = {"game_id": "quiplash", "minimum_players": 2, "maximum_players": 4}

    for name in ["alex", "jo"]:
        assert client.post(f"{session_url}/join", json={
            "player_id": name, "name": name, "device_token": f"{name}-device",
        }).is_success
    assert client.post(f"{session_url}/start", json=start).is_success
    assert client.post(player_url, headers=device_headers, json={"rating": 4}).status_code == 409
    assert client.post(f"{session_url}/advance-round", headers=host_headers).is_success
    assert registry.get_session(code).phase == "finished"

    assert client.get(player_url, headers=device_headers).json() == {"submitted": False}
    assert client.post(player_url, json={"rating": 4}).status_code == 403
    assert client.post(player_url, headers=device_headers, json={"rating": 6}).status_code == 422
    feedback = {"rating": 4, "comment": "Loved the prompts"}
    assert client.post(player_url, headers=device_headers, json=feedback).status_code == 201
    assert client.post(player_url, headers=device_headers, json={"rating": 3}).status_code == 409
    assert client.get(player_url, headers=device_headers).json() == {"submitted": True}

    assert client.get(feedback_url, headers=device_headers).status_code == 403
    assert client.get(feedback_url, headers=host_headers).json() == [feedback]
    assert client.get(feedback_url, headers=host_headers).json() == [feedback]
    assert feedback["comment"] not in client.get(session_url).text

    assert client.post(f"{session_url}/{reset_route}", headers=host_headers).is_success
    assert client.get(feedback_url, headers=host_headers).json() == []
    assert client.post(f"{session_url}/start", json=start).is_success
    assert client.post(f"{session_url}/advance-round", headers=host_headers).is_success
    assert client.post(player_url, headers=device_headers, json={"rating": 5}).status_code == 201
    assert client.get(feedback_url, headers=host_headers).json() == [{"rating": 5, "comment": ""}]
