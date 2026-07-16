import { useEffect, useState } from "react";
import {
  loadVerticalDatumModels,
  subscribeVerticalDatum,
  verticalDatumStatus,
} from "../engine/verticalDatum.js";

export function useVerticalDatum() {
  const [status, setStatus] = useState(verticalDatumStatus);

  useEffect(() => {
    const unsubscribe = subscribeVerticalDatum(setStatus);
    loadVerticalDatumModels().catch(error => {
      console.error("Vertical datum calibration failed to load", error);
    });
    return unsubscribe;
  }, []);

  return status;
}

