import { parseAirportsCsv } from "./airportData.js";

self.onmessage = event => {
  try {
    self.postMessage({ airports: parseAirportsCsv(event.data) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
