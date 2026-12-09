import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { getFeedback, getSession, hostSocketUrl } from "../api/client";
import type { GameFeedback } from "../../../shared/types/messages";
import "./HostGameView.css";

export default function HostFeedback() {
  const { code } = useParams<{ code: string }>();
  const navigate = useNavigate();
  const [gameId, setGameId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<GameFeedback[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!code) return;
    let active = true;
    let socket: WebSocket;
    let reconnectTimeout: number;

    function goToLobby() {
      navigate(`/host/lobby/${code}`, { replace: true });
    }

    async function loadFeedback() {
      try {
        const session = await getSession(code!);
        if (!active) return;
        if (!session.game_started) {
          goToLobby();
          return;
        }
        setGameId(session.game_id);
        const entries = await getFeedback(code!);
        if (!active) return;
        setFeedback(entries);
        setError("");
      } catch (error) {
        if (!active) return;
        setFeedback(null);
        setError(error instanceof Error ? error.message : "Could not load feedback.");
      }
    }

    function connect() {
      socket = new WebSocket(hostSocketUrl(code!));
      socket.onopen = () => void loadFeedback();
      socket.onmessage = (event) => {
        const { type } = JSON.parse(event.data);
        if (type === "game_restarted") goToLobby();
        if (type === "feedback_updated") void loadFeedback();
      };
      socket.onclose = () => {
        if (active) reconnectTimeout = window.setTimeout(connect, 1000);
      };
    }

    void loadFeedback();
    if (sessionStorage.getItem("mezclar-host:" + code)) connect();
    return () => {
      active = false;
      window.clearTimeout(reconnectTimeout);
      socket?.close();
    };
  }, [code, navigate]);

  const gamePath = gameId === "keywords" ? "keywords" : "game";

  return (
    <main className="host-game">
      <div className="host-game__inner">
        <Link to={`/host/${gamePath}/${code}`} className="host-game__back">
          Back to game results
        </Link>
        <section className="host-game__message">
          <h1>Game feedback</h1>
          {error && <p role="alert">{error}</p>}
          {!feedback && !error && <p role="status">Loading feedback...</p>}
          {feedback?.length === 0 && <p>No feedback yet.</p>}
          {feedback?.length ? (
            <ul>
              {feedback.map(({ rating, comment }, index) => (
                <li key={index}>
                  <strong>{rating} out of 5</strong>
                  {comment && <p style={{ overflowWrap: "anywhere" }}>{comment}</p>}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      </div>
    </main>
  );
}
