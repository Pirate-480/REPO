import "./index.css";
import MapWindow from "./components/MapWindow.jsx";
import ErrorBoundary from "./components/ErrorBoundary.jsx";
import { useResourceUsageLogger } from "./hooks/useResourceUsageLogger.js";

export default function App() {
  useResourceUsageLogger();
  return (
    <ErrorBoundary>
      <MapWindow />
    </ErrorBoundary>
  );
}