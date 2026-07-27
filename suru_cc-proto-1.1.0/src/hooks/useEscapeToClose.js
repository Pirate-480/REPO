// hooks/useEscapeToClose.js
// Shared by the modal-box dialogs (Zone/Target/Route details, Swarm create/
// swap, Black Box report) — none of them had a keyboard way to dismiss.
import { useEffect } from "react";

export function useEscapeToClose(onClose) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
}
