from pydantic import BaseModel, ConfigDict, Field, JsonValue, StrictBool, model_validator
from datetime import datetime
from typing import Literal

class GenerateNameResponse(BaseModel):
    name: str

class RegenerateNameRequest(BaseModel):
    player_id: str

class ToggleAutoNamesRequest(BaseModel):
    enabled: bool

class ToggleProfanityFilterRequest(BaseModel):
    enabled: bool

class JoinSessionRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    player_id: str = Field(min_length=1)
    name: str | None = Field(default=None, min_length=1)
    password: str | None = Field(default=None, min_length=1)
    device_token: str | None = Field(default=None, min_length=1, max_length=64)

class JoinSessionResponse(BaseModel):
    player_id: str
    name: str
    session_id: str
    ready: bool
    hidden: bool
    game_started: bool

class SessionPlayerResponse(BaseModel):
    player_id: str
    name: str
    ready: bool
    hidden: bool
    is_mod: bool

class SessionGroupResponse(BaseModel):
    group_index: int
    prompt: str
    players: list[SessionPlayerResponse]
    answers: dict[str, str]
    vote_counts: dict[str, int] = Field(default_factory=dict)

class SessionEventResponse(BaseModel):
    id: int
    timestamp: datetime
    type: str
    player_id: str | None
    player_name: str | None
    message: str

class LeaderboardEntryResponse(BaseModel):
    player_id: str
    name: str
    hidden: bool
    score: int
    rank: int
    waiting: bool

class SessionResponse(BaseModel):
    session_id: str
    player_count: int
    players: list[SessionPlayerResponse]
    game_started: bool
    host_name: str
    settings: dict[str, JsonValue]
    auto_generate_names: bool
    profanity_filter: bool
    requires_password: bool
    allow_late_join: bool
    game_id: str | None
    minimum_players: int | None
    maximum_players: int | None
    current_round: int
    total_rounds: int
    current_prompt: str | None
    answers: dict[str, str]
    groups: list[SessionGroupResponse] = Field(default_factory=list)
    round_duration_seconds: int | None
    round_deadline: datetime | None
    game_paused: bool = False
    paused_remaining: float | None = None
    phase: str
    scores: dict[str, int] = Field(default_factory=dict)
    round_results: list[dict] = Field(default_factory=list)
    event_log: list[SessionEventResponse] = Field(default_factory=list)
    leaderboard: list[LeaderboardEntryResponse] = Field(default_factory=list)
    submitted_count: int = 0
    eligible_count: int = 0
    submitted_player_ids: list[str] = Field(default_factory=list)

class CreateSessionResponse(SessionResponse):
    host_token: str

class StartGameRequest(BaseModel):
    game_id: str
    minimum_players: int
    maximum_players: int

class GameFeedback(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    rating: int = Field(ge=1, le=5, strict=True)
    comment: str = Field(default="", max_length=1000)

class SubmitNameRequest(BaseModel):
    player_id: str
    requested_name: str

class CreateSessionRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    host_name: str = Field(default="Host", min_length=1)
    settings: dict[str, JsonValue] = Field(default_factory=dict)
    password: str | None = Field(default=None, min_length=1)

    
    @model_validator(mode="after")
    def validate_rounds(self):
        rounds = self.settings.get("rounds", 3)

        if isinstance(rounds, bool) or not isinstance(rounds, int):
            raise ValueError("Rounds must be an integer between 1 and 5.")

        if not 1 <= rounds <= 5:
            raise ValueError("Rounds must be between 1 and 5.")

        self.settings["rounds"] = rounds
        return self


class UpdateReadyStatusRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ready: StrictBool

class KickPlayerRequest(BaseModel):
    player_id: str

class HidePlayerRequest(BaseModel):
    player_id: str
    hidden: bool

class ModPlayerRequest(BaseModel):
    player_id: str
    is_mod: bool


class SubmitAnswerRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    player_id: str = Field(min_length=1)
    answer: str = Field(min_length=1, max_length=200)
    current_round: int | None = Field(default=None, gt=0)

class GameControlRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["pause", "resume", "skip", "extend"]
    current_round: int = Field(gt=0)

class StartRoundTimerRequest(BaseModel):
    duration_seconds: int
    current_round: int | None = Field(default=None, gt=0)

class KeywordsActionRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    player_id: str = Field(min_length=1)

class KeywordsSubmitRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    player_id: str = Field(min_length=1)
    # A suspect's name or the faker's keyword guess; same field for both.
    text: str = Field(min_length=1, max_length=50)

class SubmitVoteRequest(BaseModel):
    voter_id: str
    group_index: int
    answer_owner_id: str

class SubmissionReportResponse(BaseModel):
    round: int
    player_id: str
    reported: bool
    report_count: int
    reporter_ids: list[str]

class ReportSubmissionRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    reporter_id: str = Field(min_length=1)
    author_id: str = Field(min_length=1)
    round: int = Field(gt=0)