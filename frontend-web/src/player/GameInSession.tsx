import { Link, useLocation, useNavigate, useParams } from "react-router-dom";

import { GAMES } from "../host/games";
import GameRules from "./GameRules";
import ReadAloud from "./ReadAloud";
import PlayerRoster from "./PlayerRoster";
import { usePlayerSocket } from "./usePlayerSocket";

interface GameInSessionState {
  playerId?: string;
  playerName?: string;
  sessionId?: string;
  gameId?: string;
}

export default function GameInSession() {
  const { code } = useParams<{ code: string }>();
  const navigate = useNavigate();
  const { state } = useLocation() as {
    state: GameInSessionState | null;
  };

  const sessionId = state?.sessionId ?? code;
  const playerId = state?.playerId ?? (sessionId ? sessionStorage.getItem("mezclar-player:" + sessionId) : null);

  // No onGameStarted: the game is already running, and the server repeats
  // game_started on every connect. round_joined means this player has been
  // placed in a round (at the next round start, or on reconnect).
  const { playerName, gameId, players, connectionStatus, error } =
    usePlayerSocket(sessionId, playerId, {
      initialName: state?.playerName,
      initialGameId: state?.gameId,
      returnToLobby: true,
      onRoundJoined: (_message, connectedName) => {
        navigate(`/player/${sessionId}/game`, {
          state: {
            playerId,
            playerName: connectedName,
            sessionId,
            gameId,
          },
        });
      },
      onMessage: (message) => {
        if (message.type === "game_restarted") {
          navigate(`/player/${sessionId}/lobby`, {
            state: {
              playerId,
              sessionId,
              playerName,
              notice: "Game restarted. You are back in the lobby.",
            },
          });
        }
      }
    });

  const game = GAMES.find((game) => game.id === gameId);

  return (
    <main
      style={{
        maxWidth: 560,
        margin: "0 auto",
        padding: 24,
        textAlign: "center",
      }}
    >
      <p
        style={{
          color: "var(--text-muted)",
          fontSize: 14,
        }}
      >
        Game in progress
      </p>

      <h1>You made it!</h1>

      <p>
        Welcome, {playerName}. This game has already started.
      </p>

      <ReadAloud text={error || `${game?.name ?? "The game"} is in progress. Read the rules while you wait to join a round.`} />

      {game && <GameRules key={game.id} gameId={game.id} />}

      <section
        style={{
          margin: "24px 0",
          padding: 24,
          border: "1px solid var(--border)",
          borderRadius: 12,
        }}
      >
        <p
          style={{
            margin: 0,
            color: "var(--text-muted)",
          }}
        >
          Game Code
        </p>

        <h2
          style={{
            margin: "8px 0 24px",
            fontSize: 40,
            letterSpacing: 6,
          }}
        >
          {sessionId}
        </h2>

        <h2>Waiting for a group assignment</h2>

        <p style={{ color: "var(--text-muted)" }}>
          Read the rules while you wait.
        </p>

        <p
          style={{
            marginTop: 24,
            color: "var(--text-muted)",
            fontSize: 14,
          }}
        >
          Connection: {connectionStatus}
        </p>
      </section>

      <PlayerRoster players={players} playerId={playerId} />

      {error && (
        <p
          role="alert"
          style={{
            color: "var(--text-muted)",
          }}
        >
          {error}
        </p>
      )}

      <Link to="/">Leave game</Link>
    </main>
  );
}
