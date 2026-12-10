from backend.app.models.schemas import (
    HidePlayerRequest,
    KickPlayerRequest,
    SubmissionReportResponse,
    ToggleAutoNamesRequest,
    CreateSessionRequest,
    CreateSessionResponse,
    SessionPlayerResponse,
    SessionResponse,
    StartGameRequest,
    ModPlayerRequest,
    StartRoundTimerRequest,
    GameControlRequest,
    MovePlayerGroupRequest
)
from fastapi import APIRouter, Depends, Header, HTTPException
from hmac import compare_digest
from backend.app.sessions.registry import get_or_create_session, get_session
from backend.app.sessions import registry
from backend.app.sessions.session import Session
from backend.app.api import SessionCode
import asyncio
from datetime import datetime, timedelta, timezone

from backend.app.api.voting import resume_round_after_kick, start_voting

from backend.app.websockets.connection_manager import (
    connection_manager,
)
from backend.app.websockets.handlers import broadcast_roster, send_player_prompt

import csv
import io

from fastapi.responses import Response

router = APIRouter()


def require_host(session_id: str, x_host_token: str | None = Header(default=None)) -> Session:
    session = get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found")
    if not compare_digest(session.host_token.encode(), (x_host_token or "").encode()):
        raise HTTPException(status_code=403, detail="Only the host can control this game.")
    return session

@router.post("/session/{session_id}/toggle-auto-names")
def toggle_auto_names(session_id: str, request: ToggleAutoNamesRequest) -> None:
    session = get_or_create_session(session_id)
    session.set_auto_generate(request.enabled)

@router.post("/session/{session_id}/toggle-profanity-filter")
def toggle_profanity_filter(session_id: str, request: ToggleAutoNamesRequest) -> None:
    session = get_or_create_session(session_id)
    session.set_profanity_filter(request.enabled)

@router.post("/session", response_model=CreateSessionResponse)
def create_session(request: CreateSessionRequest | None = None) -> CreateSessionResponse:
    try:
        session = registry.create_session(request)
    except RuntimeError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    return CreateSessionResponse(
        **get_session_info(session.session_id).model_dump(), host_token=session.host_token,
    )

@router.get("/session/{session_id}", response_model=SessionResponse)
def get_session_info(session_id: SessionCode) -> SessionResponse:
    session = get_session(session_id)

    if not session:
        raise HTTPException(
            status_code=404,
            detail="Session not found",
        )

    players = [SessionPlayerResponse(player_id=player.player_id, name=player.name, ready=player.ready, hidden=player.hidden, is_mod=player.is_mod) for player in session.players.values()]

    groups = []

    if session.game_id == "quiplash" and session.game_started:
        round_groups = session.round_groups.get(
            session.current_round,
            [],
        )
        round_prompts = session.group_prompts.get(
            session.current_round,
            {},
        )
        round_answers = session.group_answers.get(
            session.current_round,
            {},
        )

        
        for group_index, player_ids in enumerate(round_groups):
            group_players = [
                player
                for player in players
                if player.player_id in player_ids
            ]

            group_answers = round_answers.get(group_index, {})

            # Get votes cast in this round and group.
            group_votes = (
                session.group_votes
                .get(session.current_round, {})
                .get(group_index, {})
            )

            # Count votes received by each player's answer.
            vote_counts = {
                player_id: sum(
                    1
                    for answer_owner_id in group_votes.values()
                    if answer_owner_id == player_id
                )
                for player_id in group_answers
            }

            groups.append({
                "group_index": group_index,
                "prompt": round_prompts.get(group_index, ""),
                "players": group_players,
                "answers": group_answers,
                "vote_counts": vote_counts,
            })

    round_results = []

    if session.game_id == "quiplash" and session.game_started:
        for round_number in sorted(session.round_groups.keys()):
            round_groups = session.round_groups.get(round_number, [])
            round_prompts = session.group_prompts.get(round_number, {})
            round_answers = session.group_answers.get(round_number, {})
            round_votes = session.group_votes.get(round_number, {})

            result_groups = []

            for group_index, player_ids in enumerate(round_groups):
                group_answers = round_answers.get(group_index, {})
                group_votes = round_votes.get(group_index, {})

                vote_counts = {
                    player_id: sum(
                        1
                        for answer_owner_id in group_votes.values()
                        if answer_owner_id == player_id
                    )
                    for player_id in group_answers
                }

                result_groups.append({
                    "group_index": group_index,
                    "prompt": round_prompts.get(group_index, ""),
                    "players": [
                        player for player in players
                        if player.player_id in player_ids
                    ],
                    "answers": group_answers,
                    "vote_counts": vote_counts,
                })

            round_results.append({
                "round": round_number,
                "groups": result_groups,
            })


    return SessionResponse(
        session_id=session.session_id, player_count=len(players), players=players,
        game_started=session.game_started, host_name=session.host_name,
        settings=session.settings, auto_generate_names=session.auto_generate_names,
        allow_late_join=session.allow_late_join,
        profanity_filter=session.use_profanity_filter,
        requires_password=session.requires_password,
        game_id=session.game_id, minimum_players=session.minimum_players,
        maximum_players=session.maximum_players, current_round=session.current_round,
        total_rounds=session.total_rounds,
        current_prompt=session.current_prompt, answers=session.answers,
        round_duration_seconds=session.round_duration_seconds, round_deadline=session.round_deadline,
        game_paused=session.game_paused, paused_remaining=session.paused_remaining,
        groups=groups, phase=session.phase,
        scores=session.scores, round_results=round_results,
        event_log=session.event_log,
        leaderboard=session.get_leaderboard(),
        **session.response_progress(),
        draft_groups=session.draft_groups,
    )

@router.post("/session/{session_id}/start")
async def start_game(session_id: str, request: StartGameRequest,) -> dict:
    session = get_session(session_id)

    if not session:
        raise HTTPException(
            status_code=404,
            detail="Session not found",
        )

    if session.game_started:
        raise HTTPException(
            status_code=409,
            detail="Game has already started.",
        )

    try:
        session.configure_game(
            game_id=request.game_id,
            minimum_players=request.minimum_players,
            maximum_players=request.maximum_players,
        )

        session.start_game()

        for player_id in session.players:
            await send_player_prompt(session, player_id)

    except ValueError as error:
        raise HTTPException(
            status_code=400,
            detail=str(error),
        )

    await connection_manager.broadcast_to_session(
        session_id=session.session_id,
        message={
            "type": "game_started",
            "session_id": session.session_id,
            "game_id": session.game_id,
        },
    )

    return {
        "session_id": session.session_id,
        "game_id": session.game_id,
        "game_started": session.game_started,
        "player_count": len(session.players),
    }

async def broadcast_game_restarted(session_id: str) -> None:
    await connection_manager.broadcast_to_session(
        session_id, {"type": "game_restarted", "session_id": session_id},
    )


@router.post("/session/{session_id}/return-to-lobby")
async def return_to_lobby(session_id: str, session: Session = Depends(require_host)) -> dict:
    try:
        session.reset_completed_game()
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error

    await broadcast_game_restarted(session_id)
    return {"session_id": session_id}


@router.post("/session/{session_id}/kick")
async def kick_player(session_id: str, request: KickPlayerRequest) -> dict:
    session = get_session(session_id)

    if not session:
        raise HTTPException(
            status_code=404,
            detail="Session not found",
        )

    # Checked before the kick, which removes the player from the round's groups.
    was_in_round = session.is_player_in_current_round(request.player_id)

    try:
        session.kick_player(request.player_id)
    except ValueError as error:
        raise HTTPException(
            status_code=404,
            detail=str(error),
        )

    await connection_manager.send_to_player(
        session_id, request.player_id,
        {"type": "kicked", "session_id": session_id},
    )
    await connection_manager.disconnect_player(session_id, request.player_id)
    await broadcast_roster(session)

    if was_in_round and session.game_id == "quiplash":
        await resume_round_after_kick(session)

    return { "session_id": session.session_id }

@router.post("/session/{session_id}/hide")
async def hide_player(session_id: str, request: HidePlayerRequest) -> SessionPlayerResponse:
    session = get_session(session_id)

    if not session:
        raise HTTPException(
            status_code=404,
            detail="Session not found",
        )

    try:
        player = session.hide_player(request.player_id, request.hidden)
    except ValueError as error:
        raise HTTPException(
            status_code=404,
            detail=str(error),
        )

    await broadcast_roster(session)

    return SessionPlayerResponse(player_id = player.player_id, name = player.name, ready = player.ready, hidden = player.hidden, is_mod = player.is_mod)

@router.post("/session/{session_id}/mod")
async def mod_player(session_id: str, request: ModPlayerRequest) -> SessionPlayerResponse:
    session = get_session(session_id)
    if not session:
        raise HTTPException(
            status_code=404,
            detail="Session not found",
        )
    player = session.mod_player(request.player_id, request.is_mod)

    await broadcast_roster(session)

    return SessionPlayerResponse(player_id = player.player_id, name = player.name, ready = player.ready, hidden = player.hidden, is_mod = player.is_mod)




@router.post("/session/{session_id}/advance-round")
async def advance_round(session_id: str, session: Session = Depends(require_host)) -> dict[str, str | int]:

    # Remember whether the current round has an active timer.
    timer_was_active = session.round_duration_seconds is not None

    # Advance to the next round or transition to the finished phase.
    try:
        inserted_players = session.advance_round()
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))

    # Cancel the old timer after successfully advancing.
    if session.round_timer_task is not None:
        session.round_timer_task.cancel()
        session.round_timer_task = None

    session.round_deadline = None
    session.game_paused = False
    session.paused_remaining = None

    if session.phase == "finished":
        await connection_manager.broadcast_to_session(
            session.session_id,
            {
                "type": "game_finished",
                "session_id": session.session_id,
            },
        )

        return {
            "session_id": session.session_id,
            "current_round": session.current_round,
            "current_prompt": session.current_prompt or "",
            "phase": "finished",
        }

    # Start a fresh timer for the new round if the previous round used one.
    if timer_was_active:
        deadline = datetime.now(timezone.utc) + timedelta(
            seconds=session.round_duration_seconds
        )
        session.round_deadline = deadline
        session.round_timer_task = asyncio.create_task(
            run_round_timer(session, session.current_round, deadline)
        )

    await connection_manager.broadcast_to_session(
        session.session_id,
        {
            "type": "round_updated",
            "session_id": session.session_id,
            "current_round": session.current_round,
            "current_prompt": session.current_prompt,
            "round_duration_seconds": session.round_duration_seconds,
            "game_paused": session.game_paused,
            "paused_remaining": session.paused_remaining,
            "round_deadline": (
                session.round_deadline.isoformat()
                if session.round_deadline is not None
                else None
            ),
        },
    )

    for player_id in session.players:
        await send_player_prompt(session, player_id)

    # Move late joiners off the waiting page now that they're in this round.
    for player_id in inserted_players:
        await connection_manager.send_to_player(
            session.session_id,
            player_id,
            {
                "type": "round_joined",
                "session_id": session.session_id,
                "current_round": session.current_round,
            },
        )

    return {
        "session_id": session.session_id,
        "current_round": session.current_round,
        "current_prompt": session.current_prompt or "",
    }

@router.post("/session/{session_id}/restart")
async def restart_session_game(
    session_id: str, session: Session = Depends(require_host),
) -> dict[str, str]:
    try:
        session.restart_game()
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))

    await broadcast_game_restarted(session_id)

    return {"session_id": session.session_id, "phase": session.phase}

async def run_round_timer(session, round_number: int, deadline: datetime) -> None:
    try:
        remaining = (deadline - datetime.now(timezone.utc)).total_seconds()
        await asyncio.sleep(max(0, remaining))

        # Ignore this task if the round or timer has since changed.
        if (
            not session.game_started
            or session.phase != "answering"
            or session.game_paused
            or session.current_round != round_number
            or session.round_deadline != deadline
        ):
            return

        # Fill in missing answers in each player's assigned group.
        groups = session.round_groups.get(round_number, [])
        round_answers = session.group_answers.setdefault(round_number, {})

        for group_index, group in enumerate(groups):
            group_answers = round_answers.setdefault(group_index, {})
            for player_id in group:
                if player_id not in group_answers:
                    group_answers[player_id] = "No answer submitted (time expired)"

        session.round_deadline = None
        session.round_timer_task = None

        await start_voting(session, round_number)

        # if session.current_round >= session.total_rounds:
        #     await connection_manager.broadcast_to_session(
        #         session.session_id,
        #         {
        #             "type": "round_timer_expired",
        #             "session_id": session.session_id,
        #             "current_round": session.current_round,
        #             "answers": session.answers,
        #         },
        #     )
        #     return

        # session.advance_round()

        # # Automatically time the next round using the same duration.
        # next_deadline = datetime.now(timezone.utc) + timedelta(
        #     seconds=session.round_duration_seconds
        # )
        # session.round_deadline = next_deadline
        # session.round_timer_task = asyncio.create_task(
        #     run_round_timer(session, session.current_round, next_deadline)
        # )

        # await connection_manager.broadcast_to_session(
        #     session.session_id,
        #     {
        #         "type": "round_updated",
        #         "session_id": session.session_id,
        #         "current_round": session.current_round,
        #         "current_prompt": session.current_prompt,
        #         "round_duration_seconds": session.round_duration_seconds,
        #         "round_deadline": next_deadline.isoformat(),
        #     },
        # )

        # for player_id in session.players:
        #     await send_player_prompt(session, player_id)

    except asyncio.CancelledError:
        # A host action can cancel this timer when changing rounds.
        raise

@router.post("/session/{session_id}/start-timer")
async def start_round_timer(
    session_id: str,
    request: StartRoundTimerRequest,
    session: Session = Depends(require_host),
) -> dict[str, str]:

    if not session.game_started:
        raise HTTPException(status_code=400, detail="The game has not started.")

    if session.game_id != "quiplash":
        raise HTTPException(status_code=400, detail="This game does not support round timers.")

    if session.phase != "answering" or session.game_paused:
        raise HTTPException(status_code=400, detail="The answering round is not running.")

    if request.current_round is not None and request.current_round != session.current_round:
        raise HTTPException(status_code=400, detail="The round has changed. Please refresh.")

    if not 10 <= request.duration_seconds <= 300:
        raise HTTPException(
            status_code=400,
            detail="Timer duration must be between 10 and 300 seconds.",
        )

    # Cancel any existing timer for this session.
    if session.round_timer_task is not None:
        session.round_timer_task.cancel()

    session.round_duration_seconds = request.duration_seconds
    deadline = datetime.now(timezone.utc) + timedelta(
        seconds=request.duration_seconds
    )
    session.round_deadline = deadline
    session.round_timer_task = asyncio.create_task(
        run_round_timer(session, session.current_round, deadline)
    )

    await connection_manager.broadcast_to_session(
        session.session_id,
        {
            "type": "round_updated",
            "session_id": session.session_id,
            "current_round": session.current_round,
            "current_prompt": session.current_prompt,
            "round_duration_seconds": session.round_duration_seconds,
            "round_deadline": deadline.isoformat(),
        },
    )

    return {"message": "Round timer started."}


@router.post("/session/{session_id}/control")
async def control_game(
    session_id: str, request: GameControlRequest, session: Session = Depends(require_host),
) -> SessionResponse:
    if not session.game_started or session.game_id != "quiplash" or session.phase == "finished":
        raise HTTPException(status_code=400, detail="The game is not running.")
    if request.current_round != session.current_round:
        raise HTTPException(status_code=400, detail="The round has changed. Please refresh.")
    if request.action == "skip":
        await advance_round(session_id, session)
        return get_session_info(session_id)
    if session.phase != "answering":
        raise HTTPException(status_code=400, detail="The answering round is not running.")

    now = datetime.now(timezone.utc)
    if session.round_deadline is not None and session.round_deadline <= now:
        raise HTTPException(status_code=400, detail="This round has ended.")

    if request.action == "pause":
        if session.game_paused:
            raise HTTPException(status_code=400, detail="The game is already paused.")
        session.paused_remaining = (
            (session.round_deadline - now).total_seconds() if session.round_deadline else None
        )
        session.round_deadline = None
        session.game_paused = True
    elif request.action == "resume":
        if not session.game_paused:
            raise HTTPException(status_code=400, detail="The game is not paused.")
        if session.paused_remaining is not None:
            session.round_deadline = now + timedelta(seconds=session.paused_remaining)
        session.paused_remaining = None
        session.game_paused = False
    elif session.game_paused and session.paused_remaining is not None:
        session.paused_remaining += 30
    elif session.round_deadline is not None:
        session.round_deadline += timedelta(seconds=30)
    else:
        raise HTTPException(status_code=400, detail="Start the round timer before extending it.")

    if session.round_timer_task is not None:
        session.round_timer_task.cancel()
        session.round_timer_task = None
    if session.round_deadline is not None:
        session.round_timer_task = asyncio.create_task(
            run_round_timer(session, session.current_round, session.round_deadline)
        )
    await connection_manager.broadcast_to_session(session_id, {
        "type": "round_updated",
        "current_round": session.current_round,
        "round_deadline": session.round_deadline.isoformat() if session.round_deadline else None,
        "game_paused": session.game_paused,
        "paused_remaining": session.paused_remaining,
    })
    if request.action == "resume" and session.all_players_submitted(session.current_round):
        await start_voting(session, session.current_round)
    return get_session_info(session_id)

@router.get("/session/{session_id}/reports", response_model=list[SubmissionReportResponse])
def get_reports(session_id: str, session: Session = Depends(require_host)) -> list[SubmissionReportResponse]:
    return [
        SubmissionReportResponse(
            round=round_number,
            player_id=author_id,
            reported=True,
            report_count=len(reporters),
            reporter_ids=sorted(reporters)
        )
        for (round_number, author_id), reporters in session.reports.items()
        if reporters
    ]


@router.get("/session/{session_id}/reports", response_model=list[SubmissionReportResponse])
def get_reports(session_id: str, session: Session = Depends(require_host)) -> list[SubmissionReportResponse]:
    return [
        SubmissionReportResponse(
            round=round_number,
            player_id=author_id,
            reported=True,
            report_count=len(reporters),
            reporter_ids=sorted(reporters)
        )
        for (round_number, author_id), reporters in session.reports.items()
        if reporters
    ]


@router.post("/session/{session_id}/groups/initialize")
def initialize_groups(
    session_id: str,
    session: Session = Depends(require_host),
) -> dict:
    if session.game_started:
        raise HTTPException(status_code=400, detail="The game has already started.")

    if session.game_id not in (None, "quiplash"):
        raise HTTPException(status_code=400, detail="This game does not support manual groups.")

    if session.settings.get("group_assignment", "random") != "manual":
        raise HTTPException(status_code=400, detail="Manual group assignment is not enabled.")

    try:
        if not session.draft_groups:
            print("DEBUG group settings:", session.settings)
            print("DEBUG player count:", len(session.players))
            session.initialize_draft_groups()
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))

    return {"groups": session.draft_groups}


@router.patch("/session/{session_id}/groups/assign")
def assign_player_group(
    session_id: str,
    request: MovePlayerGroupRequest,
    session: Session = Depends(require_host),
) -> dict:
    if session.game_started:
        raise HTTPException(status_code=400, detail="The game has already started.")

    if session.game_id not in (None, "quiplash"):
        raise HTTPException(status_code=400, detail="This game does not support manual groups.")

    if session.settings.get("group_assignment", "random") != "manual":
        raise HTTPException(status_code=400, detail="Manual group assignment is not enabled.")

    try:
        groups = session.move_player_to_draft_group(
            request.player_id,
            request.group_index,
        )
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))

    return {"groups": groups}

@router.get("/session/{session_id}/player-info.csv")
def export_player_info(
    session_id: str,
    session: Session = Depends(require_host),
) -> Response:
    if not session.settings.get("allow_player_info_export", False):
        raise HTTPException(
            status_code=403,
            detail="Contact information sharing is not enabled for this session.",
        )

    output = io.StringIO()
    writer = csv.writer(output)

    writer.writerow(["Contact Name", "Email Address"])

    for player in session.players.values():
        if player.shared_name and player.shared_email:
            writer.writerow([
                player.shared_name,
                player.shared_email,
            ])

    return Response(
        content=output.getvalue(),
        media_type="text/csv",
        headers={
            "Content-Disposition": (
                f'attachment; filename="mezclar-{session_id}-player-info.csv"'
            )
        },
    )


@router.post("/session/{session_id}/groups/initialize")
def initialize_groups(
    session_id: str,
    session: Session = Depends(require_host),
) -> dict:
    if session.game_started:
        raise HTTPException(status_code=400, detail="The game has already started.")

    if session.game_id not in (None, "quiplash"):
        raise HTTPException(status_code=400, detail="This game does not support manual groups.")

    if session.settings.get("group_assignment", "random") != "manual":
        raise HTTPException(status_code=400, detail="Manual group assignment is not enabled.")

    try:
        if not session.draft_groups:
            print("DEBUG group settings:", session.settings)
            print("DEBUG player count:", len(session.players))
            session.initialize_draft_groups()
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))

    return {"groups": session.draft_groups}


@router.patch("/session/{session_id}/groups/assign")
def assign_player_group(
    session_id: str,
    request: MovePlayerGroupRequest,
    session: Session = Depends(require_host),
) -> dict:
    if session.game_started:
        raise HTTPException(status_code=400, detail="The game has already started.")

    if session.game_id not in (None, "quiplash"):
        raise HTTPException(status_code=400, detail="This game does not support manual groups.")

    if session.settings.get("group_assignment", "random") != "manual":
        raise HTTPException(status_code=400, detail="Manual group assignment is not enabled.")

    try:
        groups = session.move_player_to_draft_group(
            request.player_id,
            request.group_index,
        )
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))

    return {"groups": groups}

@router.get("/session/{session_id}/player-info.csv")
def export_player_info(
    session_id: str,
    session: Session = Depends(require_host),
) -> Response:
    if not session.settings.get("allow_player_info_export", False):
        raise HTTPException(
            status_code=403,
            detail="Contact information sharing is not enabled for this session.",
        )

    output = io.StringIO()
    writer = csv.writer(output)

    writer.writerow(["Contact Name", "Email Address"])

    for player in session.players.values():
        if player.shared_name and player.shared_email:
            writer.writerow([
                player.shared_name,
                player.shared_email,
            ])

    return Response(
        content=output.getvalue(),
        media_type="text/csv",
        headers={
            "Content-Disposition": (
                f'attachment; filename="mezclar-{session_id}-player-info.csv"'
            )
        },
    )