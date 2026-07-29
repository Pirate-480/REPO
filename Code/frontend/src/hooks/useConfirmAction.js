// hooks/useConfirmAction.js
// Two-click confirmation for destructive actions (delete zone/target/route/
// measurement) — first click arms it, second click within the window fires
// `action`; arming resets on its own after `timeoutMs` so a stray later click
// can't trigger it. Avoids a native window.confirm() dialog, which would look
// out of place next to this app's fully custom UI.
import { useEffect, useRef, useState } from "react";
import { UI_CONFIG } from "../config/index.js";

export function useConfirmAction(action, timeoutMs = UI_CONFIG.confirmActionTimeoutMs) {
  const [armed, setArmed] = useState(false);
  const timerRef = useRef(null);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const trigger = () => {
    if (armed) {
      clearTimeout(timerRef.current);
      setArmed(false);
      action();
      return;
    }
    setArmed(true);
    timerRef.current = setTimeout(() => setArmed(false), timeoutMs);
  };

  return [armed, trigger];
}
