from hmac import compare_digest

from fastapi import APIRouter, Depends, Header, HTTPException

from backend.app.api.routes_host import require_host
from backend.app.models.schemas import GameFeedback
from backend.app.sessions.registry import get_session
from backend.app.sessions.session import Session
from backend.app.websockets.connection_manager import connection_manager

router = APIRouter(prefix="/session/{session_id}/feedback")


def require_feedback_player(
    session_id: str, player_id: str, x_player_device_token: str = Header(default=""),
) -> Session:
    session = get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found.")
    player = session.get_player(player_id)
    if player is None or (
        player.device_token is not None
        and not compare_digest(player.device_token.encode(), x_player_device_token.encode())
    ):
        raise HTTPException(status_code=403, detail="Only this player can submit their feedback.")
    if session.phase != "finished":
        raise HTTPException(status_code=409, detail="Feedback opens after the game finishes.")
    return session


@router.get("")
def get_feedback(session: Session = Depends(require_host)) -> list[GameFeedback]:
    return list(session.feedback.values())


@router.get("/{player_id}")
def feedback_status(player_id: str, session: Session = Depends(require_feedback_player)) -> dict:
    return {"submitted": player_id in session.feedback}


@router.post("/{player_id}", status_code=201)
async def submit_feedback(
    player_id: str, feedback: GameFeedback, session: Session = Depends(require_feedback_player),
) -> dict:
    # Recheck after the dependency so a reset can't leave feedback in the lobby.
    if session.phase != "finished":
        raise HTTPException(status_code=409, detail="Feedback opens after the game finishes.")
    if player_id in session.feedback:
        raise HTTPException(status_code=409, detail="You already submitted feedback for this game.")
    session.feedback[player_id] = feedback
    await connection_manager.broadcast_to_session(
        session.session_id, {"type": "feedback_updated"}, host_only=True,
    )
    return {"submitted": True}
