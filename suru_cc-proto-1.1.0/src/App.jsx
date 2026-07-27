import "./index.css";
import MapWindow from "./components/MapWindow.jsx";
import ErrorBoundary from "./components/ErrorBoundary.jsx";
export default function App() {
  return (
    <ErrorBoundary>
      <MapWindow />
    </ErrorBoundary>
  );
}