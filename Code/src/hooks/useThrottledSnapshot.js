import { useEffect, useState } from "react";

const SNAPSHOT_MS = 200; // ~5 Hz, per PRD TEL-003 / UAV-004

// Bridges the 30Hz fleetRef into a throttled React state update for panels
// (swarm summary, UAV detail) that need to re-render but must not do so 30
// times a second.
export function useThrottledSnapshot(fleetRef) {
  const [snapshot, setSnapshot] = useState(() => fleetRef.current.map((a) => ({ ...a })));

  useEffect(() => {
    const interval = setInterval(() => {
      setSnapshot(fleetRef.current.map((a) => ({ ...a })));
    }, SNAPSHOT_MS);
    return () => clearInterval(interval);
  }, [fleetRef]);

  return snapshot;
}
