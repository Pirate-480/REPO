// hooks/useMapPointPickTool.js
// Wraps the app's existing shared usePinpointCapture.js/PinpointCaptureLayer.jsx
// pick-a-point-on-the-map mechanism (already used by Route/Zone/Measurement/GCS
// reposition panels) in the same {active, start, result, consumeResult} shape
// as useTaxiNodePickTool.js/useRunwayPickTool.js, so ExpanderPanel.jsx's
// CommandEditor can drive it identically for Timeline's GO_TO_POINT "Pick on
// Map" and CLIMB "Pick Heading on Map" buttons — no new Cesium layer needed,
// PinpointCaptureLayer.jsx already renders the single shared `pinpoint`
// instance in MapWindow.jsx.
import { useCallback, useEffect, useState } from "react";

export function useMapPointPickTool(pinpoint, label) {
  const [active, setActive] = useState(false);
  const [result, setResult] = useState(null);

  const start = useCallback(() => {
    setActive(true);
    pinpoint.request((latlng) => {
      setActive(false);
      setResult(latlng);
    }, label);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinpoint, label]);

  // `pinpoint` is a single shared instance (armed by whichever panel called
  // request() last) — if some OTHER requester takes it over, or the user
  // cancels (Esc/right-click), pinpoint.active goes false without OUR
  // callback ever firing. Mirror that so this tool's own `active` never gets
  // stuck true.
  useEffect(() => {
    if (!pinpoint.active) setActive(false);
  }, [pinpoint.active]);

  const consumeResult = useCallback(() => setResult(null), []);

  return { active, start, result, consumeResult };
}
