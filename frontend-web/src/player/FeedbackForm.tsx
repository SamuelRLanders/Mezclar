import { useEffect, useState, type FormEvent } from "react";
import { getFeedbackStatus, submitFeedback } from "../api/client";
import "./FeedbackForm.css";

export default function FeedbackForm({ code, playerId }: { code: string; playerId: string }) {
  const [rating, setRating] = useState("");
  const [comment, setComment] = useState("");
  const [submitted, setSubmitted] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    getFeedbackStatus(code, playerId).then(({ submitted }) => {
      if (active) setSubmitted(submitted);
    }).catch(() => {
      if (active) setSubmitted(false);
    });
    return () => { active = false; };
  }, [code, playerId]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !rating) return;
    setSaving(true);
    setError("");
    try {
      await submitFeedback(code, playerId, { rating: Number(rating), comment: comment.trim() });
      setSubmitted(true);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not submit feedback.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="feedback-form">
      <h2>Game feedback</h2>
      {submitted === null && <p role="status">Loading feedback form...</p>}
      {submitted === true && <p role="status">Thanks for your feedback!</p>}
      {submitted === false && (
        <form onSubmit={handleSubmit}>
          <label>
            Rating (1–5)
            <select value={rating} onChange={(event) => setRating(event.target.value)} required>
              <option value="">Select a rating</option>
              {[1, 2, 3, 4, 5].map((value) => <option key={value}>{value}</option>)}
            </select>
          </label>
          <label>
            Comment (optional)
            <textarea value={comment} onChange={(event) => setComment(event.target.value)} maxLength={1000} rows={3} />
          </label>
          <button type="submit" disabled={saving}>
            {saving ? "Sending..." : "Send feedback"}
          </button>
          {error && <p role="alert">{error}</p>}
        </form>
      )}
    </section>
  );
}
