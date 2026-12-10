
from backend.app.models.schemas import (
    GenerateNameResponse, 
    RegenerateNameRequest,
    JoinSessionRequest,
    JoinSessionResponse,
    SubmitNameRequest,
    UpdateReadyStatusRequest,
    SessionPlayerResponse,
    SubmitAnswerRequest,
    SubmitVoteRequest,
    ReportSubmissionRequest
)

from fastapi import APIRouter, HTTPException
from backend.app.sessions.registry import get_or_create_session, get_session
from backend.app.naming.generator import generate_unique_name, validate_name

from backend.app.api.voting import start_voting
from backend.app.websockets.connection_manager import connection_manager
from backend.app.sessions.session import DuplicateReportError

import re

router = APIRouter()

@router.post("/session/{session_id}/regenerate-name")
def regenerate_name(session_id: str, request: RegenerateNameRequest) -> GenerateNameResponse:
    session = get_or_create_session(session_id)
    try:
        name = session.regenerate_name(request.player_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return GenerateNameResponse(name=name)

@router.post("/session/{session_id}/submit-name")
def submit_name(session_id: str, request: SubmitNameRequest) -> GenerateNameResponse:
    session = get_or_create_session(session_id)
    try:
        name = session.submit_name(request.player_id, request.requested_name)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return GenerateNameResponse(name=name)

def validate_password(session, password: str | None) -> None:
    if session.password is not None and session.password != password:
        raise HTTPException(
            status_code=403,
            detail="Incorrect password for this session.",
        )

@router.post("/session/{session_id}/join", response_model=JoinSessionResponse)
def join_session(
    session_id: str,
    request: JoinSessionRequest
) -> JoinSessionResponse:
    session = get_session(session_id)
    if not session:
        raise HTTPException(
            status_code=404,
            detail="Session not found",
        )
    if session.is_banned(request.player_id, request.device_token):
        raise HTTPException(
            status_code=403,
            detail="You were removed from this session and can't rejoin it.",
        )
    if session.password is not None:
        validate_password(session, request.password)

    # With auto-generated names on, players can't pick their own.
    requested_name = None if session.auto_generate_names else request.name

    if session.use_profanity_filter and requested_name is not None:
        valid = validate_name(requested_name)
        if not valid:
            raise HTTPException(
                status_code=400,
                detail="Name contains inappropriate content.",
            )

        allow_player_info_export = session.settings.get(
        "allow_player_info_export", False
    )

    if request.share_player_info and not allow_player_info_export:
        raise HTTPException(
            status_code=403,
            detail="Player information sharing is not enabled for this session.",
        )

    if not request.share_player_info and (
        request.shared_name is not None or request.shared_email is not None
    ):
        raise HTTPException(
            status_code=400,
            detail="Contact information requires explicit consent.",
        )

    if request.share_player_info:
        if not request.shared_name or not request.shared_email:
            raise HTTPException(
                status_code=400,
                detail="A contact name and email address are required.",
            )

        if not re.fullmatch(
            r"[^@\s]+@[^@\s]+\.[^@\s]+",
            request.shared_email,
        ):
            raise HTTPException(
                status_code=400,
                detail="Please provide a valid email address.",
            )
        
    if request.player_id in session.players:
        player = session.get_player(request.player_id)

        if request.share_player_info:
            player.shared_name = request.shared_name
            player.shared_email = request.shared_email.lower()

    
        return JoinSessionResponse(
            player_id=player.player_id,
            name=player.name,
            session_id=session_id, 
            ready=player.ready,
            hidden=player.hidden,
            game_started=session.game_started,
        )

    # Keywords groups are fixed at start, so a late joiner would have no group to play in.
    if session.game_started and session.game_id == "keywords":
        raise HTTPException(
            status_code=403,
            detail="This Keywords game has already started.",
        )

    if session.game_started and not session.allow_late_join:
        raise HTTPException(
            status_code=403,
            detail="This game is already in progress and isn't accepting new players.",
        )

    if session.is_last_round():
        raise HTTPException(
            status_code=403,
            detail="This game is in its last round, so it's too late to join.",
        )

    try:
        if session.game_started:
            player = session.add_late_player(
                player_id=request.player_id,
                requested_name=requested_name,
                device_token=request.device_token,
            )
            session.log_event(
                "player_joined_late",
                "joined late and is waiting for the next round"
                if session.game_id == "quiplash" else "joined late",
                player,
            )
        else:
            player = session.add_player(
                player_id=request.player_id,
                requested_name=requested_name,
                device_token=request.device_token,
            )
            session.log_event("player_joined", "joined the lobby", player)
    except ValueError as error:
        raise HTTPException(
            status_code=400,
            detail=str(error),
        )

    if request.share_player_info:
        player.shared_name = request.shared_name
        player.shared_email = request.shared_email.lower()

    return JoinSessionResponse(player_id=player.player_id, name=player.name, session_id=session_id, ready=player.ready, hidden=player.hidden, game_started=session.game_started)

@router.patch("/session/{session_id}/players/{player_id}/ready", response_model=SessionPlayerResponse)
def update_ready_status(session_id: str, player_id: str, request: UpdateReadyStatusRequest) -> SessionPlayerResponse:
    session = get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found")
    try:
        player = session.set_player_ready(player_id, request.ready)
    except ValueError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    return SessionPlayerResponse(player_id=player.player_id, name=player.name, ready=player.ready, hidden=player.hidden, is_mod=player.is_mod)

@router.post("/session/{session_id}/submit-answer")
async def submit_answer(
    session_id: str,
    request: SubmitAnswerRequest,
) -> dict[str, str]:
    session = get_session(session_id)

    if session is None:
        raise HTTPException(
            status_code=404,
            detail="Session not found",
        )

    try:
        session.submit_answer(request.player_id, request.answer, request.current_round)
    except ValueError as error:
        raise HTTPException(
            status_code=400,
            detail=str(error),
        )

    await connection_manager.broadcast_to_session(session_id, {
        "type": "response_count_updated",
        "current_round": session.current_round,
        **session.response_progress(),
    }, host_only=True)

    if session.all_players_submitted(session.current_round):
        print("All Players Submitted!")
        await start_voting(session, session.current_round)

    return {"message": "Answer submitted successfully."}

@router.post("/session/{session_id}/submit-vote")
def submit_vote(
    session_id: str,
    request: SubmitVoteRequest,
) -> dict[str, str]:
    session = get_session(session_id)

    if session is None:
        raise HTTPException(
            status_code=404,
            detail="Session not found",
        )

    try:
        session.submit_vote(
            voter_id=request.voter_id,
            group_index=request.group_index,
            answer_owner_id=request.answer_owner_id,
        )
    except ValueError as error:
        raise HTTPException(
            status_code=400,
            detail=str(error),
        )

    return {"message": "Vote submitted successfully."}

@router.post("/session/{session_id}/report")
async def report_submission(session_id: str, request: ReportSubmissionRequest) -> dict[str, str]:
    session = get_session(session_id)

    if session is None:
        raise HTTPException(
            status_code=404,
            detail="Session not found",
        )

    try:
        count = session.add_report(request.round, request.author_id, request.reporter_id)
    except DuplicateReportError as error:
        raise HTTPException(status_code=409, detail=str(error))
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))

    await connection_manager.broadcast_to_session(session_id, {
        "type": "report_submitted",
        "round": request.round,
        "player_id": request.author_id,
        "report_count": count
    },
    host_only=True
    )

    return {"message": "Report submitted successfully."}