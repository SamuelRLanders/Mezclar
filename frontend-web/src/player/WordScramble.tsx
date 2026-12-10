import { useState, type FormEvent } from "react";
import "./WordScramble.css";

const words = [
  { scrambled: "NETPAL", answer: "planet" },
  { scrambled: "DENGAR", answer: "garden" },
  { scrambled: "CKETRO", answer: "rocket" },
];

export default function WordScramble() {
  const [wordIndex, setWordIndex] = useState(0);
  const [guess, setGuess] = useState("");
  const [result, setResult] = useState("");
  const word = words[wordIndex];
  const solved = result === "Correct!";

  function checkGuess(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (solved) {
      setWordIndex((wordIndex + 1) % words.length);
      setGuess("");
      setResult("");
    } else if (guess.trim()) {
      setResult(guess.trim().toLowerCase() === word.answer ? "Correct!" : "Try again.");
    }
  }

  return (
    <details className="word-scramble">
      <summary>Play word scramble</summary>
      <form onSubmit={checkGuess}>
        <label>
          Unscramble {word.scrambled}
          <input
            value={guess}
            onChange={(event) => {
              setGuess(event.target.value);
              setResult("");
            }}
            autoComplete="off"
            disabled={solved}
          />
        </label>
        <div role="status">{result}</div>
        <button type="submit" disabled={!guess.trim()}>
          {solved ? "Next word" : "Check guess"}
        </button>
      </form>
    </details>
  );
}
