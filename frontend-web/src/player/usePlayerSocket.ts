import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { playerSocketUrl } from "../api/client";

export interface LobbyPlayer {
  player_id: string;
  name: string;
  is_mod: boolean;
  is_hidden: boolean;
}

export interface GameStartedMessage {
  type: "game_started";
  session_id: string;
  game_id: string;
}

export interface RoundJoinedMessage {
  type: "round_joined";
  session_id: string;
  current_round: number;
}

interface ConnectedMessage {
  type: "connected";
  session_id: string;
  player_id: string;
  name: string;
  ready: boolean;
  game_id: string;
  players: LobbyPlayer[];
  game_started?: boolean;
}

interface PlayersUpdatedMessage {
  type: "players_updated";
  players: LobbyPlayer[];
}

export interface GameRestartedMessage {
  type: "game_restarted";
  session_id: string;
}

interface PlayerSocketOptions {
  initialName?: string;
  initialGameId?: string;
  returnToLobby?: boolean;
  onGameStarted?: (message: GameStartedMessage, playerName: string) => void;
  onRoundJoined?: (message: RoundJoinedMessage, playerName: string) => void;
  // Called with every message, so a game page can listen for its own message types.
  onMessage?: (message: { type: string; [key: string]: unknown }) => void;
}

/**
 * Opens the player's websocket for a session and tracks the lobby state it
 * reports. Kicks are handled here; each page decides what game_started and
 * round_joined mean.
 */
export function usePlayerSocket(
  sessionId: string | undefined,
  playerId: string | null,
  { initialName, initialGameId, returnToLobby, onGameStarted, onRoundJoined, onMessage }: PlayerSocketOptions = {},
) {
  const navigate = useNavigate();

  const [playerName, setPlayerName] = useState(initialName ?? "Player");
  const [gameId, setGameId] = useState<string | null>(initialGameId ?? null);
  const [ready, setReady] = useState(false);
  const [players, setPlayers] = useState<LobbyPlayer[]>([]);
  const [connectionStatus, setConnectionStatus] = useState(
    "Connecting..."
  );
  const [error, setError] = useState("");
  const [connectionAttempt, setConnectionAttempt] = useState(0);

  // Kept in a ref so a new callback on each render doesn't reopen the socket.
  const onGameStartedRef = useRef(onGameStarted);
  const onRoundJoinedRef = useRef(onRoundJoined);
  const onMessageRef = useRef(onMessage);
  useEffect(() => {
    onGameStartedRef.current = onGameStarted;
    onRoundJoinedRef.current = onRoundJoined;
    onMessageRef.current = onMessage;
  });

  useEffect(() => {
    if (!sessionId || !playerId) {
      setError("Missing session or player information.");
      setConnectionStatus("Disconnected");
      return;
    }

    let active = true;
    let reconnectTimeout: number;
    let connectedName = initialName ?? "Player";
    const websocket = new WebSocket(
      playerSocketUrl(sessionId, playerId)
    );

    websocket.onopen = () => {
      if (!active) return;
      setConnectionStatus("Connected");
      setError("");
    };

    websocket.onmessage = (event) => {
      if (!active) return;
      try {
        const message = JSON.parse(event.data);
        onMessageRef.current?.(message);

        if (message.type === "kicked") {
          leaveLobby("You have been kicked from the session.")
          return;
        }

        if (message.type === "connected") {
          const connectedMessage = message as ConnectedMessage;
          if (returnToLobby && connectedMessage.game_started === false) {
            navigate(`/player/${sessionId}`, { replace: true });
            return;
          }

          connectedName = connectedMessage.name;
          setPlayerName(connectedMessage.name);
          setReady(connectedMessage.ready);
          setGameId(connectedMessage.game_id);
          setPlayers(connectedMessage.players);
        }
        if (message.type === "game_restarted") {
          setReady(false);
          if (returnToLobby) navigate(`/player/${sessionId}`, { replace: true });
          return;
        }
        if (message.type === "players_updated") {
          const playersUpdatedMessage =
            message as PlayersUpdatedMessage;

          setPlayers(playersUpdatedMessage.players);
        }
        if (message.type === "game_started") {
          onGameStartedRef.current?.(
            message as GameStartedMessage,
            connectedName
          );
        }
        if (message.type === "game_finished") {
          navigate(`/player/${sessionId}/game`, {
            state: { playerId, sessionId, playerName: connectedName },
          });
        }
        if (message.type === "round_joined") {
          onRoundJoinedRef.current?.(
            message as RoundJoinedMessage,
            connectedName
          );
        }
        if (message.type === "game_restarted") {
          navigate(`/player/${sessionId}/lobby`, {
            replace: true,
            state: {
              playerId,
              sessionId,
              playerName: connectedName,
              notice: "The game has been restarted.",
            }
          });
        }
      } catch (error) {
        console.error(
          "Failed to process WebSocket message:",
          error
        );
      }
    };

    websocket.onerror = () => {
      if (!active) return;
      setConnectionStatus("Connection error");
      setError("Unable to connect to the game server.");
      setGameId(null);
      setPlayers([]);
    };

    websocket.onclose = (event) => {
      if (!active) return;
      if (event.code === 4403) {
        leaveLobby("You are no longer in this lobby")
        return;
      }
      setConnectionStatus("Disconnected");
      setError("Lost connection to the game server.");
      reconnectTimeout = window.setTimeout(() => setConnectionAttempt((attempt) => attempt + 1), 1000);
      setGameId(null);
      setPlayers([]);
    };

    return () => {
      active = false;
      window.clearTimeout(reconnectTimeout);
      websocket.close();
    };

    function leaveLobby(notice: string) {
      active = false;
      websocket.close();
      if (sessionId) {
        sessionStorage.removeItem("mezclar-player:" + sessionId)
      }
      navigate("/", { replace: true, state: { notice } });
    }
  }, [navigate, playerId, initialName, sessionId, connectionAttempt, returnToLobby]);

  return {
    playerName,
    gameId,
    ready,
    setReady,
    players,
    connectionStatus,
    error,
    setError,
  };
}
