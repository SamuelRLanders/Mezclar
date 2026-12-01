
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { GAMES } from "./games";
import type { GameOptionValues } from "./gameOptions";
import { useEffect, useState } from "react";
import {
  DndContext,
  type DragEndEvent,
  useDraggable,
  useDroppable,
} from "@dnd-kit/core";
import type { CSSProperties } from "react";
import type { SessionPlayer, SessionResponse } from "../api/client";
import { initializeDraftGroups, movePlayerToGroup } from "../api/client";

interface LobbyState {
  sessionId?: string;
  gameId?: string;
  options?: GameOptionValues;
}

interface DraggablePlayerProps {
  player: SessionPlayer;
  children: React.ReactNode;
}

function DraggablePlayer({ player, children }: DraggablePlayerProps) {
  const { attributes, listeners, setNodeRef, transform, isDragging } =
    useDraggable({
      id: player.player_id,
    });

  const style: CSSProperties = {
    transform: transform
      ? `translate3d(${transform.x}px, ${transform.y}px, 0)`
      : undefined,
    opacity: isDragging ? 0.4 : 1,
    cursor: "grab",
  };

  return (
    <div ref={setNodeRef} style={style} {...listeners} {...attributes}>
      {children}
    </div>
  );
}

interface GroupColumnProps {
  groupIndex: number;
  children: React.ReactNode;
}

function GroupColumn({ groupIndex, children }: GroupColumnProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: `group-${groupIndex}`,
  });

  return (
    <div
      ref={setNodeRef}
      style={{
        minWidth: 200,
        flex: "1 1 200px",
        minHeight: 180,
        padding: 16,
        border: `2px dashed ${isOver ? "var(--accent)" : "var(--border)"}`,
        borderRadius: 12,
        background: isOver ? "var(--surface)" : "transparent",
      }}
    >
      {children}
    </div>
  );
}

export default function LobbyView() {
  const { state } = useLocation() as { state: LobbyState | null };
  const { code } = useParams<{ code: string }>();
  const navigate = useNavigate();

  const sessionId = code ?? state?.sessionId;

  const [session, setSession] = useState<SessionResponse | null>(null);

  const game = GAMES.find(
    (entry) =>
      entry.id ===
      (session?.game_id ?? session?.settings.gameId ?? state?.gameId)
  );

  const [minimumPlayers, setMinPlayers] = useState<number | null>(null);
  const minPlayers =
    minimumPlayers ?? session?.minimum_players ?? game?.minPlayers ?? 2;

  const readyCount =
    session?.players.filter((player) => player.ready).length ?? 0;

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionMessage, setActionMessage] = useState("");
  const [actionError, setActionError] = useState("");

  const [isStarting, setIsStarting] = useState(false);
  const [startError, setStartError] = useState("");

  const [groupError, setGroupError] = useState("");
  const [isInitializingGroups, setIsInitializingGroups] = useState(false);

  useEffect(() => {
    if (!sessionId) {
      setIsLoading(false);
      return;
    }

    let isMounted = true;

    async function fetchSession() {
      try {
        const response = await fetch(`/api/session/${sessionId}`);
        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.detail || "Unable to load session.");
        }

        if (isMounted) {
          setSession(data);
          setError("");
        }
      } catch (error) {
        console.error("Failed to fetch session:", error);

        if (isMounted) {
          setError(
            error instanceof Error
              ? error.message
              : "Unable to load session."
          );
        }
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    }

    fetchSession();

    const intervalId = window.setInterval(fetchSession, 2000);

    return () => {
      isMounted = false;
      window.clearInterval(intervalId);
    };
  }, [sessionId]);

  const playerCount = session?.player_count ?? 0;

  const requiresManualGroups =
    session?.settings.group_assignment === "manual" &&
    (session.game_id ?? session.settings.gameId) === "quiplash";

  const isReadyToStart =
    game !== undefined &&
    !!session &&
    !session.game_started &&
    playerCount >= minPlayers &&
    playerCount <= game.maxPlayers &&
    (!requiresManualGroups || session.draft_groups.length > 0);

  function handleMinPlayersChange(value: string) {
    const parsedValue = Number(value);

    if (!game || !Number.isFinite(parsedValue)) {
      return;
    }

    const newMin = Math.min(
      game.maxPlayers,
      Math.max(1, Math.floor(parsedValue))
    );

    setMinPlayers(newMin);
  }

  async function handleInitializeGroups() {
    if (!sessionId || !session || session.players.length < 2) {
      return;
    }

    setIsInitializingGroups(true);
    setGroupError("");

    try {
      const result = await initializeDraftGroups(sessionId);

      setSession((previous) =>
        previous
          ? { ...previous, draft_groups: result.groups }
          : previous
      );
    } catch (error) {
      setGroupError(
        error instanceof Error
          ? error.message
          : "Unable to initialize groups."
      );
    } finally {
      setIsInitializingGroups(false);
    }
  }

  async function handleGroupDragEnd(event: DragEndEvent) {
    const { active, over } = event;

    if (!sessionId || !over) {
      return;
    }

    const playerId = String(active.id);
    const targetId = String(over.id);

    if (!targetId.startsWith("group-")) {
      return;
    }

    const groupIndex = Number(targetId.replace("group-", ""));

    if (!Number.isInteger(groupIndex)) {
      return;
    }

    setGroupError("");

    try {
      const result = await movePlayerToGroup(sessionId, {
        player_id: playerId,
        group_index: groupIndex,
      });

      setSession((previous) =>
        previous
          ? { ...previous, draft_groups: result.groups }
          : previous
      );
    } catch (error) {
      setGroupError(
        error instanceof Error
          ? error.message
          : "Unable to move player."
      );
    }
  }

  async function handleStartGame() {
    if (!sessionId || !game || !isReadyToStart || isStarting) {
      return;
    }

    setIsStarting(true);
    setStartError("");

    try {
      const response = await fetch(`/api/session/${sessionId}/start`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          game_id: game.id,
          minimum_players: minPlayers,
          maximum_players: game.maxPlayers,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.detail || "Unable to start the game.");
      }

      console.log("Game started:", data);

      setSession((previous) =>
        previous
          ? {
              ...previous,
              game_started: true,
            }
          : previous
      );

      navigate(
        game.id === "keywords"
          ? `/host/keywords/${sessionId}`
          : `/host/game/${sessionId}`
      );
    } catch (error) {
      console.error("Failed to start game:", error);

      setStartError(
        error instanceof Error
          ? error.message
          : "Unable to start the game."
      );
    } finally {
      setIsStarting(false);
    }
  }

  async function handleKick(player: SessionPlayer) {
    if (!sessionId) {
      return;
    }

    setActionMessage("");
    setActionError("");

    try {
      const response = await fetch(`/api/session/${sessionId}/kick`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ player_id: player.player_id }),
      });

      if (!response.ok) {
        throw new Error("Failed to kick player.");
      }

      setSession((previous) =>
        previous
          ? {
              ...previous,
              players: previous.players.filter(
                (p) => p.player_id !== player.player_id
              ),
              player_count: previous.player_count - 1,
            }
          : previous
      );

      setActionMessage(`${player.name} has been kicked from the lobby.`);
    } catch (error) {
      console.error("Failed to kick player:", error);
      setActionError(
        error instanceof Error ? error.message : "Failed to kick player."
      );
    }
  }

  async function handleHide(player: SessionPlayer) {
    if (!sessionId) {
      return;
    }

    setActionMessage("");
    setActionError("");

    const nextHidden = !player.hidden;

    try {
      const response = await fetch(`/api/session/${sessionId}/hide`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          player_id: player.player_id,
          hidden: nextHidden,
        }),
      });

      if (!response.ok) {
        throw new Error("Failed to hide player.");
      }

      setSession((previous) =>
        previous
          ? {
              ...previous,
              players: previous.players.map((p) =>
                p.player_id === player.player_id
                  ? { ...p, hidden: nextHidden }
                  : p
              ),
            }
          : previous
      );

      setActionMessage(
        `${player.name} has been ${nextHidden ? "hidden" : "unhidden"}.`
      );
    } catch (error) {
      console.error("Failed to hide player:", error);
      setActionError(
        error instanceof Error ? error.message : "Failed to hide player."
      );
    }
  }

  async function handleMod(player: SessionPlayer) {
    if (!sessionId) {
      return;
    }

    setActionMessage("");
    setActionError("");

    try {
      const response = await fetch(`/api/session/${sessionId}/mod`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          player_id: player.player_id,
          is_mod: !player.is_mod,
        }),
      });

      if (!response.ok) {
        throw new Error("Failed to mod player.");
      }

      setSession((previous) =>
        previous
          ? {
              ...previous,
              players: previous.players.map((p) =>
                p.player_id === player.player_id
                  ? { ...p, is_mod: !p.is_mod }
                  : p
              ),
            }
          : previous
      );
    } catch (error) {
      console.error("Failed to mod player:", error);
      setActionError(
        error instanceof Error ? error.message : "Failed to mod player."
      );
    }
  }

  return (
    <main
      style={{
        maxWidth: 720,
        margin: "0 auto",
        padding: 24,
      }}
    >
      <header>
        <p
          style={{
            margin: 0,
            color: "var(--text-muted)",
            fontSize: 14,
          }}
        >
          Host lobby
        </p>

        <h1 style={{ margin: "8px 0 0" }}>
          {game?.name ?? "Lobby"}
        </h1>

        {game && (
          <p
            style={{
              color: "var(--text-muted)",
              lineHeight: 1.5,
            }}
          >
            {game.description}
          </p>
        )}

        {session && <p>Hosted by {session.host_name}</p>}
      </header>

      {!sessionId ? (
        <section style={{ marginTop: 24 }}>
          <p style={{ color: "var(--text-muted)" }}>
            No join code found. Please create a new game session.
          </p>

          <Link to="/host/new">Back to create game</Link>
        </section>
      ) : (
        <>
          <section
            style={{
              margin: "24px 0",
              padding: 24,
              textAlign: "center",
              border: "1px solid var(--border)",
              borderRadius: 12,
            }}
          >
            <p
              style={{
                margin: 0,
                color: "var(--text-muted)",
                fontSize: 14,
              }}
            >
              Join Code
            </p>

            <h2
              style={{
                margin: "8px 0 0",
                fontSize: 48,
                letterSpacing: 8,
              }}
            >
              {sessionId}
            </h2>

            <p
              style={{
                margin: "12px 0 0",
                color: "var(--text-muted)",
              }}
            >
              Share this code with your players.
            </p>
          </section>

          <section
            style={{
              marginBottom: 24,
              padding: 24,
              border: "1px solid var(--border)",
              borderRadius: 12,
            }}
          >
            <h2 style={{ marginTop: 0 }}>Players</h2>

            <p
              style={{
                margin: 0,
                fontSize: 32,
                fontWeight: 700,
              }}
            >
              {playerCount}
              {game ? ` / ${game.maxPlayers}` : ""}
            </p>

            <p
              style={{
                color: "var(--text-muted)",
                marginBottom: 0,
              }}
            >
              {isLoading
                ? "Loading players..."
                : "Players currently in the lobby"}
            </p>

            <p aria-live="polite">
              {readyCount} of {playerCount} players ready
            </p>

            {actionMessage && <p role="status">{actionMessage}</p>}
            {actionError && <p role="alert">{actionError}</p>}

            {requiresManualGroups ? (
              <section style={{ marginTop: 24 }}>
                <h3>Round 1 Groups</h3>

                <p style={{ color: "var(--text-muted)" }}>
                  Initialize groups when your roster is ready. Groups will
                  follow the host's preferred group size. You can then drag
                  players between groups. Each group must have at least two
                  players.
                </p>

                {groupError && <p role="alert">{groupError}</p>}

                {session.draft_groups.length > 0 ? (
                  <DndContext onDragEnd={handleGroupDragEnd}>
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 16,
                        alignItems: "stretch",
                      }}
                    >
                      {session.draft_groups.map((group, groupIndex) => (
                        <GroupColumn
                          key={groupIndex}
                          groupIndex={groupIndex}
                        >
                          <h4 style={{ marginTop: 0 }}>
                            Group {groupIndex + 1} ({group.length})
                          </h4>

                          {group.map((playerId) => {
                            const player = session.players.find(
                              (entry) => entry.player_id === playerId
                            );

                            if (!player) {
                              return null;
                            }

                            return (
                              <DraggablePlayer
                                key={playerId}
                                player={player}
                              >
                                <div
                                  style={{
                                    padding: 12,
                                    marginBottom: 8,
                                    border: "1px solid var(--border)",
                                    borderRadius: 8,
                                    background: "var(--surface)",
                                  }}
                                >
                                  <strong>
                                    {player.hidden
                                      ? "Hidden player"
                                      : player.name}
                                  </strong>

                                  <div
                                    style={{
                                      fontSize: 13,
                                      color: "var(--text-muted)",
                                    }}
                                  >
                                    {player.ready ? "Ready" : "Not ready"}
                                    {player.is_mod ? " · Mod" : ""}
                                  </div>

                                  <div style={{ marginTop: 8 }}>
                                    <button
                                      type="button"
                                      onClick={() => handleKick(player)}
                                    >
                                      Kick
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() => handleHide(player)}
                                    >
                                      {player.hidden ? "Show" : "Hide"}
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() => handleMod(player)}
                                    >
                                      {player.is_mod
                                        ? "Remove Mod"
                                        : "Make Mod"}
                                    </button>
                                  </div>
                                </div>
                              </DraggablePlayer>
                            );
                          })}
                        </GroupColumn>
                      ))}
                    </div>
                  </DndContext>
                ) : (
                  <div>
                    <p style={{ color: "var(--text-muted)" }}>
                      Initialize groups once your players have joined.
                    </p>

                    <button
                      type="button"
                      onClick={handleInitializeGroups}
                      disabled={
                        session.players.length < 2 ||
                        isInitializingGroups ||
                        session.game_started
                      }
                      style={{
                        padding: 12,
                        border: "none",
                        borderRadius: 8,
                        background: "var(--accent)",
                        color: "var(--accent-text)",
                        fontWeight: 700,
                        cursor:
                          session.players.length >= 2 &&
                          !isInitializingGroups
                            ? "pointer"
                            : "not-allowed",
                        opacity:
                          session.players.length >= 2 &&
                          !isInitializingGroups
                            ? 1
                            : 0.4,
                      }}
                    >
                      {isInitializingGroups
                        ? "Initializing..."
                        : "Initialize Groups"}
                    </button>

                    {session.players.length < 2 && (
                      <p style={{ color: "var(--text-muted)" }}>
                        At least two players must join before you can
                        initialize groups.
                      </p>
                    )}
                  </div>
                )}
              </section>
            ) : (
              <>
                {session && session.players.length > 0 && (
                  <ul style={{ marginTop: 20, paddingLeft: 20 }}>
                    {session.players.map((player) => (
                      <li key={player.player_id}>
                        {player.hidden ? "Hidden player" : player.name}
                        {" · "}
                        {player.ready ? "Ready" : "Not ready"}
                        {" · "}
                        {player.is_mod ? "Mod" : ""}

                        <button
                          type="button"
                          onClick={() => handleKick(player)}
                        >
                          Kick
                        </button>

                        <button
                          type="button"
                          onClick={() => handleHide(player)}
                        >
                          {player.hidden ? "Show" : "Hide"}
                        </button>

                        <button
                          type="button"
                          onClick={() => handleMod(player)}
                        >
                          {player.is_mod ? "Remove Mod" : "Make Mod"}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                {session && session.players.length === 0 && (
                  <p style={{ color: "var(--text-muted)" }}>
                    No players have joined yet.
                  </p>
                )}
              </>
            )}

            {session && session.players.length === 0 && (
              <p style={{ color: "var(--text-muted)" }}>
                No players have joined yet.
              </p>
            )}
          </section>

          <section
            style={{
              marginBottom: 24,
              padding: 24,
              border: "1px solid var(--border)",
              borderRadius: 12,
            }}
          >
            <h2 style={{ marginTop: 0 }}>Start conditions</h2>

            {game ? (
              <>
                <label
                  htmlFor="minimum-players"
                  style={{
                    display: "block",
                    marginBottom: 8,
                    color: "var(--text-muted)",
                  }}
                >
                  Minimum players required
                </label>

                <input
                  id="minimum-players"
                  type="number"
                  min={1}
                  max={game.maxPlayers}
                  value={minPlayers}
                  disabled={session?.game_started}
                  onChange={(event) =>
                    handleMinPlayersChange(event.target.value)
                  }
                  style={{
                    width: "100%",
                    boxSizing: "border-box",
                    padding: 12,
                    border: "1px solid var(--border)",
                    borderRadius: 8,
                    background: "var(--surface)",
                    color: "var(--text)",
                    fontSize: 16,
                  }}
                />

                <p
                  style={{
                    marginBottom: 0,
                    color: "var(--text-muted)",
                    fontSize: 14,
                  }}
                >
                  The game requires at least {minPlayers} players and supports
                  up to {game.maxPlayers} players.
                </p>
              </>
            ) : (
              <p style={{ color: "var(--text-muted)" }}>
                No game configuration found.
              </p>
            )}
          </section>

          <section
            style={{
              marginBottom: 24,
              padding: 24,
              border: "1px solid var(--border)",
              borderRadius: 12,
            }}
          >
            <h2 style={{ marginTop: 0 }}>Game status</h2>

            {session?.game_started && <p>Game started.</p>}

            {!game && (
              <p style={{ color: "var(--text-muted)" }}>
                No game selected.
              </p>
            )}

            {game && !session?.game_started && playerCount < minPlayers && (
              <p style={{ color: "var(--text-muted)" }}>
                Waiting for {minPlayers - playerCount} more player
                {minPlayers - playerCount === 1 ? "" : "s"}.
              </p>
            )}

            {game && playerCount > game.maxPlayers && (
              <p style={{ color: "var(--text-muted)" }}>
                Too many players for this game.
              </p>
            )}

            {requiresManualGroups && session.draft_groups.length === 0 && (
              <p style={{ color: "var(--text-muted)" }}>
                Initialize Round 1 groups before starting the game.
              </p>
            )}

            {isReadyToStart && (
              <p style={{ color: "var(--text-muted)" }}>
                The lobby meets the current start conditions.
              </p>
            )}

            <button
              type="button"
              disabled={!isReadyToStart || isStarting}
              onClick={handleStartGame}
              style={{
                width: "100%",
                marginTop: 16,
                padding: 16,
                border: "none",
                borderRadius: 12,
                background: "var(--accent)",
                color: "var(--accent-text)",
                fontFamily: "inherit",
                fontSize: 16,
                fontWeight: 700,
                cursor:
                  isReadyToStart && !isStarting
                    ? "pointer"
                    : "not-allowed",
                opacity: isReadyToStart && !isStarting ? 1 : 0.4,
              }}
            >
              {session?.game_started
                ? "Game started"
                : isStarting
                  ? "Starting..."
                  : "Start Game"}
            </button>
          </section>

          {startError && <p role="alert">{startError}</p>}

          {error && (
            <p
              role="alert"
              style={{
                padding: 12,
                border: "1px solid var(--border)",
                borderRadius: 8,
                color: "var(--text-muted)",
              }}
            >
              {error}
            </p>
          )}

          <p>
            <Link to="/host/new">Back to create game</Link>
          </p>
        </>
      )}
    </main>
  );
}
