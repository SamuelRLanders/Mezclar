
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import {
  getSession,
  playerSocketUrl,
  reportSubmission,
  type SessionResponse,
  submitVote,
} from "../api/client";
import QuipInput from "./QuipInput";
import ReadAloud from "./ReadAloud";
import GameRulesToggle from "./GameRulesToggle";
import GroupDetails, { type GroupMember } from "./GroupDetails";
import WordScramble from "./WordScramble";
import FeedbackForm from "./FeedbackForm";
import "./GameLanding.css";
import { GAMES } from "../host/games";

interface GameLandingState {
  playerId?: string;
  playerName?: string;
  sessionId?: string;
  gameId?: string;
}

export default function GameLanding() {
  const { state } = useLocation() as {
    state: GameLandingState | null;
  };

  const { code } = useParams<{ code: string }>();
  const sessionId = state?.sessionId ?? code;
  const playerId = state?.playerId ?? (sessionId ? sessionStorage.getItem("mezclar-player:" + sessionId) : null);
  const navigate = useNavigate();
  const [connectionAttempt, setConnectionAttempt] = useState(0);

  const [session, setSession] = useState<SessionResponse | null>(null);
  const [roster, setRoster] = useState<GroupMember[]>();
  const [playerPrompt, setPlayerPrompt] = useState<{
    round: number;
    prompt: string;
  } | null>(null);

  const [voting, setVoting] = useState<{
    round: number;
    groups: {
      group_index: number;
      prompt: string;
      answers: {
        player_id: string;
        answer: string;
      }[];
    }[];
  } | null>(null);

  const [selectedAnswerIds, setSelectedAnswerIds] = useState<
    Record<number, string>
  >({});

  const [voteSubmitted, setVoteSubmitted] = useState(false);
  const [voteError, setVoteError] = useState("");
  const [voteSubmitting, setVoteSubmitting] = useState(false);

  const [reportedKeys, setReportedKeys] = useState<Set<string>>(new Set());
  const [reportingKey, setReportingKey] = useState<string | null>(null);
  const [reportErrors, setReportErrors] = useState<Record<string, string>>({});
  const [submittedRound, setSubmittedRound] = useState<number | null>(null);

  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [secondsRemaining, setSecondsRemaining] = useState<number | null>(
    null,
  );

  useEffect(() => {
    if (!sessionId) {
      setError("Missing session information. Please rejoin the game.");
      setLoading(false);
      return;
    }

    getSession(sessionId)
      .then((data) => {
        if (!data.game_started) {
          navigate(`/player/${sessionId}`, { replace: true });
          return;
        }
        setSession(data);
        setError("");
      })
      .catch((error: unknown) => {
        setError(
          error instanceof Error ? error.message : "Could not load the game.",
        );
      })
      .finally(() => setLoading(false));
  }, [sessionId, connectionAttempt, navigate]);

  useEffect(() => {
    if (!sessionId || !playerId) {
      return;
    }

    const websocket = new WebSocket(playerSocketUrl(sessionId, playerId));
    let reconnectTimeout: number;

    const leaveGame = () => {
      websocket.onclose = null;
      websocket.close();
      sessionStorage.removeItem("mezclar-player:" + sessionId);
      navigate("/", {
        replace: true,
        state: { notice: "You have been kicked from the session." },
      });
    };

    websocket.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);

        if (message.type === "game_restarted") {
          navigate(`/player/${sessionId}`, { replace: true });
          return;
        }

        if (message.type === "kicked") {
          leaveGame();
          return;
        }

        if (message.type === "game_restarted") {
          websocket.onclose = null;
          websocket.close();
          navigate(`/player/${sessionId}`, {
            replace: true,
            state: {
              playerId,
              sessionId,
              playerName: state?.playerName,
              notice: "The host restarted the game.",
            },
          });
          return;
        }

        if (message.type === "connected" || message.type === "players_updated") {
          setRoster(message.players);
        }

        if (message.type === "player_prompt") {
          setPlayerPrompt({
            round: message.current_round,
            prompt: message.current_prompt,
          });
        }

        if (message.type === "voting_started") {
          setSelectedAnswerIds({});
          setVoteSubmitted(false);
          setVoteError("");
          setVoteSubmitting(false);

          setSession((currentSession) =>
            currentSession
              ? { ...currentSession, phase: "voting" }
              : currentSession,
          );

          setVoting({
            round: message.current_round,
            groups: message.groups,
          });
          getSession(sessionId).then(setSession).catch(() => {
            setError("Could not restore your response confirmation. Please refresh.");
          });
        }

        if (message.type === "round_updated") {
          setVoting(null);

          getSession(sessionId)
            .then((updatedSession) => {
              setSession(updatedSession);

              setPlayerPrompt((currentPrompt) =>
                currentPrompt?.round === updatedSession.current_round
                  ? currentPrompt
                  : null,
              );
            })
            .catch((error: unknown) => {
              setError(
                error instanceof Error
                  ? error.message
                  : "Could not load the next round.",
              );
            });
        }

        if (message.type === "game_finished") {
          setVoting(null);
          setPlayerPrompt(null);

          getSession(sessionId)
            .then(setSession)
            .catch((error: unknown) => {
              setError(
                error instanceof Error
                  ? error.message
                  : "Failed to load final results.",
              );
            });
        }
      } catch (error) {
        console.error("Failed to process WebSocket message:", error);
      }
    };

    websocket.onerror = (event) => {
      console.error("Game updates WebSocket error:", event);
    };

    websocket.onclose = (event) => {
      if (event.code === 4403 || event.code === 1008) {
        leaveGame();
        return;
      }
      reconnectTimeout = window.setTimeout(() => setConnectionAttempt((attempt) => attempt + 1), 1000);
    };

    return () => {
      websocket.onclose = null;
      window.clearTimeout(reconnectTimeout);
      websocket.close();
    };
  }, [sessionId, playerId, navigate, connectionAttempt]);

  useEffect(() => {
    const deadline = session?.round_deadline;

    if (session?.game_paused) {
      setSecondsRemaining(session.paused_remaining === null ? null : Math.ceil(session.paused_remaining));
      return;
    }

    if (!deadline || session?.phase === "finished") {
      setSecondsRemaining(null);
      return;
    }

    const updateCountdown = () => {
      const remaining = Math.max(
        0,
        Math.ceil((new Date(deadline).getTime() - Date.now()) / 1000),
      );

      setSecondsRemaining(remaining);
    };

    updateCountdown();

    const intervalId = window.setInterval(updateCountdown, 250);

    return () => window.clearInterval(intervalId);
  }, [session?.round_deadline, session?.phase, session?.game_paused, session?.paused_remaining]);

  async function handleSubmitVote() {
    if (
      !sessionId ||
      !playerId ||
      !voting ||
      voteSubmitting ||
      voteSubmitted ||
      !voting.groups.every((group) => selectedAnswerIds[group.group_index])
    ) {
      return;
    }

    setVoteSubmitting(true);
    setVoteError("");

    try {
      await Promise.all(
        voting.groups.map((group) =>
          submitVote(
            sessionId,
            playerId,
            group.group_index,
            selectedAnswerIds[group.group_index],
          ),
        ),
      );

      setVoteSubmitted(true);
    } catch (error) {
      setVoteError(
        error instanceof Error
          ? error.message
          : "Could not submit all votes. Please try again.",
      );
    } finally {
      setVoteSubmitting(false);
    }
  }

  async function handleReport(round: number, authorId: string) {
    if (!sessionId || !playerId) return;
    const key = `${round}:${authorId}`;
    if (reportedKeys.has(key) || reportingKey === key) return;

    setReportingKey(key);
    setReportErrors((current) => ({ ...current, [key]: "" }));

    try {
      await reportSubmission(sessionId, playerId, authorId, round);
      setReportedKeys((current) => new Set(current).add(key));
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : "Your report did not go through. Please try again.";
      // The server remembers earlier reports, so a duplicate still locks the button.
      if (/already reported/i.test(message)) {
        setReportedKeys((current) => new Set(current).add(key));
      }
      setReportErrors((current) => ({ ...current, [key]: message }));
    } finally {
      setReportingKey(null);
    }
  }

  const isFinished = session?.phase === "finished";
  const isVoting = session?.phase === "voting";
  const isAnswering = session?.phase === "answering";
  const playerGroup = session?.groups.find((group) =>
    group.players.some((player) => player.player_id === playerId),
  );
  const waitingForGroup = session?.game_id === "quiplash" && !isFinished && !playerGroup;

  const prompt =
    playerPrompt && playerPrompt.round === session?.current_round
      ? playerPrompt.prompt
      : session?.current_prompt;

  const standings = Object.entries(session?.scores ?? {}).sort(
    ([, scoreA], [, scoreB]) => scoreB - scoreA,
  );

  const responseReceived = submittedRound === session?.current_round
    || !!(playerId && session?.submitted_player_ids.includes(playerId));
  let readAloudText = "Waiting for the game to begin.";
  if (loading) {
    readAloudText = "Loading your game. Please wait.";
  } else if (error) {
    readAloudText = error;
  } else if (waitingForGroup) {
    readAloudText = "Waiting for a group assignment.";
  } else if (isFinished) {
    readAloudText = "Game over! Review the leaderboard and round recap for the final results.";
  } else if (isAnswering && session) {
    const instruction = session.game_paused
      ? "The game is paused. Wait for the host to resume."
      : responseReceived
        ? "Response received. Wait for the other players to finish."
        : secondsRemaining === 0
          ? "Time is up. Wait for voting to begin."
          : "Type your funniest answer, up to 200 characters, then select Submit quip.";
    readAloudText = `Round ${session.current_round}. ${prompt || "Waiting for your prompt."} ${instruction}`;
  } else if (isVoting && session) {
    readAloudText = voteSubmitted
      ? "Votes locked in! Wait for the other players to finish voting."
      : voting?.round === session.current_round
        ? "Choose one answer for every prompt, then select Lock in my votes. "
          + voting.groups.map((group) => `${group.prompt} ` + group.answers.map((answer, index) =>
            `Option ${String.fromCharCode(65 + index)}: ${answer.answer}.`,
          ).join(" ")).join(" ")
        : "Voting is about to begin. Your answer choices will appear shortly.";
  }

  return (
    <main className="game">
      <div className="game__inner">
        <header className="game__header">
          <Link to="/" className="game__back">
            <span aria-hidden="true">←</span> Leave game
          </Link>

          <div className="game__brand">
            <span className="game__brand-mark" aria-hidden="true">
              M
            </span>
            <span>MEZCLAR</span>
          </div>

          {session && !isFinished && (
            <span className="game__round-badge">
              ROUND {session.current_round}
            </span>
          )}
          {isFinished && (
            <span className="game__round-badge game__round-badge--finished">
              COMPLETED
            </span>
          )}
        </header>

        <ReadAloud
          text={readAloudText}
          contentKey={`${sessionId}:${playerId}:${session?.current_round}:${session?.phase}`}
        />
        {session && <GameRulesToggle gameId={session.game_id} />}

        {loading && (
          <section className="game__message-card">
            <span className="game__eyebrow">GETTING THINGS READY</span>
            <h1>Loading your game...</h1>
            <p>Please wait while we get everything ready.</p>
          </section>
        )}

        {error && (
          <section className="game__message-card game__message-card--error">
            <span className="game__eyebrow">SOMETHING WENT WRONG</span>
            <h1>We hit a snag.</h1>
            <p role="alert">{error}</p>
            <Link to="/" className="game__secondary-button">
              Return home
            </Link>
          </section>
        )}

        {!loading && !error && session && (
          <>
            {!isFinished && playerGroup && (
              <GroupDetails
                groupIndex={playerGroup.group_index}
                members={playerGroup.players.map((player) => ({
                  player_id: player.player_id,
                  name: player.hidden ? "Hidden player" : player.name,
                }))}
                roster={roster}
              />
            )}
            {waitingForGroup && <p role="status">Waiting for a group assignment.</p>}
              {session.game_paused && <p role="status">Paused</p>}
              {isVoting && playerId && session.submitted_player_ids.includes(playerId) && (
                <p role="status">Response received</p>
              )}
            {isAnswering && !waitingForGroup && (
              <section className="game__play">
                <div className="game__intro">
                  <span className="game__eyebrow">YOUR MOMENT TO SHINE</span>
                  <h1>
                    Make it <span>memorable.</span>
                  </h1>
                  <p>
                    Welcome, {state?.playerName ?? "Player"}. Come up with your
                    funniest answer.
                  </p>
                </div>

                <div className="game__prompt-card">
                  <div className="game__prompt-top">
                    <span className="game__prompt-icon" aria-hidden="true">
                      ✳
                    </span>
                    <span className="game__eyebrow">YOUR PROMPT</span>
                    {secondsRemaining !== null && (
                      <span
                        className={`game__timer ${
                          secondsRemaining <= 10 ? "game__timer--urgent" : ""
                        }`}
                        role="timer"
                        aria-live="off"
                      >
                        <span aria-hidden="true">◷</span> {secondsRemaining}s
                      </span>
                    )}
                  </div>

                  <h2>{prompt || "Waiting for your prompt..."}</h2>

                  <p className="game__prompt-hint">
                    Think outside the box. The funnier, the better.
                  </p>
                </div>

                {session.game_id === "quiplash" && playerId && sessionId && (
                  <div className="game__input-card">
                    <div className="game__section-heading">
                      <div>
                        <span className="game__eyebrow">YOUR ANSWER</span>
                        <h2>What have you got?</h2>
                      </div>
                      <span className="game__step">ROUND {session.current_round}</span>
                    </div>

                    <QuipInput
                      key={session.current_round}
                      sessionId={sessionId}
                      playerId={playerId}
                      currentRound={session.current_round}
                      disabled={session.game_paused || (session.round_deadline !== null && secondsRemaining === 0)}
                      acceptedAnswer={session.submitted_player_ids.includes(playerId)
                        ? session.groups.find((group) => Object.hasOwn(group.answers, playerId))?.answers[playerId]
                        : undefined}
                      onSubmitted={() => setSubmittedRound(session.current_round)}
                    />
                    {responseReceived && <WordScramble key={session.current_round} />}
                  </div>
                )}

                <p className="game__footnote">
                  Your answer will be revealed when voting begins.
                </p>
              </section>
            )}

            {isVoting && !waitingForGroup && (
              <section className="game__play">
                <div className="game__intro">
                  <span className="game__eyebrow">THE CROWD DECIDES</span>
                  <h1>
                    Pick your <span>favorite.</span>
                  </h1>
                  <p>
                    Choose one answer for every prompt. Go with the one that
                    makes you laugh.
                  </p>
                </div>

                {voting && voting.round === session.current_round ? (
                  <>
                    <div className="game__vote-progress">
                      <div className="game__progress-copy">
                        <span>YOUR VOTES</span>
                        <strong>
                          {
                            voting.groups.filter(
                              (group) =>
                                selectedAnswerIds[group.group_index],
                            ).length
                          }{" "}
                          <span>/ {voting.groups.length}</span>
                        </strong>
                      </div>
                      <div
                        className="game__progress-track"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={voting.groups.length}
                        aria-valuenow={
                          voting.groups.filter(
                            (group) => selectedAnswerIds[group.group_index],
                          ).length
                        }
                      >
                        <div
                          className="game__progress-fill"
                          style={{
                            width: `${
                              voting.groups.length
                                ? (voting.groups.filter(
                                    (group) =>
                                      selectedAnswerIds[group.group_index],
                                  ).length /
                                    voting.groups.length) *
                                  100
                                : 0
                            }%`,
                          }}
                        />
                      </div>
                    </div>

                    <div className="game__vote-groups">
                      {voting.groups.map((group, index) => (
                        <section
                          key={group.group_index}
                          className="game__vote-group"
                        >
                          <div className="game__vote-group-heading">
                            <span className="game__vote-number">
                              {String(index + 1).padStart(2, "0")}
                            </span>
                            <span className="game__eyebrow">
                              PROMPT {index + 1}
                            </span>
                            {selectedAnswerIds[group.group_index] && (
                              <span className="game__selected-label">
                                ✓ Selected
                              </span>
                            )}
                          </div>

                          <h2 className="game__vote-prompt">{group.prompt}</h2>

                          <div className="game__answer-options">
                            {group.answers.map((option, optionIndex) => {
                              const selected = selectedAnswerIds[group.group_index] === option.player_id;
                              const reportKey = `${voting.round}:${option.player_id}`;
                              const reported = reportedKeys.has(reportKey);
                              const reporting = reportingKey === reportKey;
                              const reportError = reportErrors[reportKey];

                              return (
                                <div key={option.player_id} className="game__answer-row">
                                  <button
                                    type="button"
                                    className={`game__answer-option ${selected ? "game__answer-option--selected" : ""}`}
                                    onClick={() =>
                                      setSelectedAnswerIds((current) => ({
                                        ...current,
                                        [group.group_index]: option.player_id,
                                      }))
                                    }
                                    disabled={voteSubmitting || voteSubmitted}
                                    aria-pressed={selected}
                                  >
                                    <span className="game__answer-letter">
                                      {String.fromCharCode(65 + optionIndex)}
                                    </span>
                                    <span className="game__answer-text">{option.answer}</span>
                                    <span className="game__answer-check">{selected ? "✓" : ""}</span>
                                  </button>

                                  <div className="game__report">
                                    <button
                                      type="button"
                                      className="game__report-button"
                                      onClick={() => handleReport(voting.round, option.player_id)}
                                      disabled={reported || reporting}
                                      aria-label={`Report answer ${String.fromCharCode(65 + optionIndex)}`}
                                    >
                                      {reporting ? "Reporting..." : reported ? "Reported" : "Report"}
                                    </button>
                                    {reportError && (
                                      <span className="game__report-error" role="alert">{reportError}</span>
                                    )}
                                    {reported && !reportError && (
                                      <span className="game__report-note" role="status">
                                        Report sent privately to the host.
                                      </span>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </section>
                      ))}
                    </div>

                    {voteError && (
                      <p className="game__error" role="alert">
                        {voteError}
                      </p>
                    )}

                    <div className="game__submit-area">
                      {voteSubmitted ? (
                        <div className="game__submitted">
                          <span className="game__submitted-icon">✓</span>
                          <div>
                            <strong>Votes locked in!</strong>
                            <p>Your choices have been submitted.</p>
                          </div>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="game__primary-button"
                            onClick={handleSubmitVote}
                            disabled={
                              !voting.groups.every(
                                (group) =>
                                  selectedAnswerIds[group.group_index],
                              ) ||
                              voteSubmitting ||
                              voteSubmitted
                            }
                          >
                            {voteSubmitting
                              ? "Submitting votes..."
                              : "Lock in my votes"}
                            {!voteSubmitting && (
                              <span aria-hidden="true">→</span>
                            )}
                          </button>
                          <p className="game__footnote">
                            Make sure you're happy with your choices before
                            submitting.
                          </p>
                        </>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="game__message-card">
                    <span className="game__eyebrow">GET READY</span>
                    <h2>Voting is about to begin.</h2>
                    <p>Your answer choices will appear here shortly.</p>
                  </div>
                )}
              </section>
            )}

            {isFinished && (
              <section className="game__results">
                <div className="game__results-hero">
                  <span className="game__trophy" aria-hidden="true">
                    ♛
                  </span>
                  <span className="game__eyebrow">THAT'S A WRAP</span>
                  <h1>
                    Game <span>over!</span>
                  </h1>
                  <p>{GAMES.find((game) => game.id === session.game_id)?.name ?? session.game_id} complete</p>
                  <p>
                    That's what we call a good round. Here's how everyone
                    finished.
                  </p>
                </div>

                {sessionId && playerId && <FeedbackForm code={sessionId} playerId={playerId} />}

                <section className="game__leaderboard">
                  <div className="game__section-heading">
                    <div>
                      <span className="game__eyebrow">THE FINAL TALLY</span>
                      <h2>Leaderboard</h2>
                    </div>
                    <span className="game__count">
                      {standings.length} PLAYERS
                    </span>
                  </div>

                  {standings.length > 0 ? (
                    <div className="game__standings">
                      {standings.map(([standingPlayerId, score], index) => {
                        const player = session.players.find(
                          (candidate) =>
                            candidate.player_id === standingPlayerId,
                        );

                        const previousScore =
                          index > 0 ? standings[index - 1][1] : null;

                        const place =
                          previousScore === score
                            ? standings.findIndex(
                                ([, otherScore]) => otherScore === score,
                              ) + 1
                            : index + 1;

                        return (
                          <div
                            key={standingPlayerId}
                            className={`game__standing ${
                              index === 0 ? "game__standing--first" : ""
                            }`}
                          >
                            <span className="game__standing-place">
                              {place === 1
                                ? "♛"
                                : String(place).padStart(2, "0")}
                            </span>
                            <span className="game__standing-avatar">
                              {(player?.name ?? "?").charAt(0).toUpperCase()}
                            </span>
                            <span className="game__standing-name">
                              {player?.hidden
                                ? "Hidden player"
                                : player?.name ?? "Unknown player"}
                              {index === 0 && (
                                <span className="game__winner-label">
                                  WINNER
                                </span>
                              )}
                            </span>
                            <span className="game__standing-score">
                              {score}
                              <small>pts</small>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="game__empty">
                      No final scores are available.
                    </p>
                  )}
                </section>

                <section className="game__round-results">
                  <div className="game__section-heading">
                    <div>
                      <span className="game__eyebrow">THE HIGHLIGHTS</span>
                      <h2>Round recap</h2>
                    </div>
                    <span className="game__count">
                      {session.round_results.length} ROUNDS
                    </span>
                  </div>

                  {session.round_results.length > 0 ? (
                    session.round_results.map((round) => (
                      <section
                        key={round.round}
                        className="game__result-round"
                      >
                        <h3 className="game__round-title">
                          <span>ROUND {round.round}</span>
                          <span className="game__round-line" />
                        </h3>

                        <div className="game__result-groups">
                          {round.groups.map((group, index) => (
                            <article
                              key={group.group_index}
                              className="game__result-card"
                            >
                              <span className="game__eyebrow">
                                PROMPT {index + 1}
                              </span>
                              <h4>{group.prompt}</h4>

                              <div className="game__result-answers">
                                {Object.entries(group.answers)
                                  .sort(
                                    ([playerA], [playerB]) =>
                                      (group.vote_counts[playerB] ?? 0) -
                                      (group.vote_counts[playerA] ?? 0),
                                  )
                                  .map(([answerPlayerId, answer]) => {
                                    const answerPlayer = session.players.find(
                                      (player) =>
                                        player.player_id === answerPlayerId,
                                    );

                                    return (
                                      <div
                                        key={answerPlayerId}
                                        className="game__result-answer"
                                      >
                                        <div className="game__result-answer-copy">
                                          <strong>
                                            {answerPlayer?.hidden
                                              ? "Hidden player"
                                              : answerPlayer?.name ??
                                                "Unknown player"}
                                          </strong>
                                          <p>{answer}</p>
                                        </div>
                                        <span className="game__result-votes">
                                          {group.vote_counts[answerPlayerId] ??
                                            0}
                                          <small>votes</small>
                                        </span>
                                      </div>
                                    );
                                  })}
                              </div>
                            </article>
                          ))}
                        </div>
                      </section>
                    ))
                  ) : (
                    <p className="game__empty">
                      No round results are available.
                    </p>
                  )}
                </section>

                <div className="game__end-note">
                  <span aria-hidden="true">✳</span>
                  Thanks for playing. Same time next round?
                </div>
              </section>
            )}
          </>
        )}

        <footer className="game__footer">
          <span>MEZCLAR · GAME ON</span>
          <Link to="/">Back to home</Link>
        </footer>
      </div>
    </main>
  );
}
