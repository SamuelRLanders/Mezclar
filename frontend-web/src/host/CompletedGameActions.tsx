import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { returnToLobby } from "../api/client";
import "./CompletedGameActions.css";

export default function CompletedGameActions({ code }: { code: string }) {
  const navigate = useNavigate();
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState("");

  async function resetGame() {
    setResetting(true);
    setError("");
    try {
      await returnToLobby(code);
      navigate(`/host/lobby/${code}`, { replace: true });
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not return to the lobby.");
      setResetting(false);
    }
  }

  return (
    <div className="completed-game-actions">
      <Link to={`/host/feedback/${code}`}>View feedback</Link>
      <button
        type="button"
        disabled={resetting}
        onClick={resetGame}
      >
        {resetting ? "Returning to lobby..." : "Return to lobby"}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
