import { useEffect } from "react";

// Toast — auto-dismissing save/delete feedback (PRD SAVE-005).
// Receives a `message` object { text, error, key } and calls `onDone` after
// 2.5 seconds. The `key` field lets multiple rapid saves each produce their
// own timer via the useEffect dependency rather than being collapsed.
export default function Toast({ message, onDone }) {
  useEffect(() => {
    if (!message) return undefined;
    const t = setTimeout(onDone, 2500);
    return () => clearTimeout(t);
  }, [message, onDone]);

  if (!message) return null;
  return (
    <div className={`toast${message.error ? " toast--error" : ""}`}>
      <span>{message.error ? "✕" : "✓"}</span>
      <span>{message.text}</span>
    </div>
  );
}
