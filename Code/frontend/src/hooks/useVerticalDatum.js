import { useEffect, useState } from "react";
import {
  loadVerticalDatumModels,
  subscribeVerticalDatum,
  verticalDatumStatus,
} from "../engine/verticalDatum.js";
import { createConsoleLogger } from "@proxy/consoleLogger.js";

const logger = createConsoleLogger("frontend", "vertical_datum");

export function useVerticalDatum() {
  const [status, setStatus] = useState(verticalDatumStatus);

  useEffect(() => {
    const unsubscribe = subscribeVerticalDatum(setStatus);
    loadVerticalDatumModels().catch(error => {
      logger.error(
        "model_load.failed",
        "Vertical datum calibration models could not be loaded.",
        { error },
      );
    });
    return unsubscribe;
  }, []);

  return status;
}
