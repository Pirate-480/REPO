import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "cesium/Build/Cesium/Widgets/widgets.css";
import "./styles/app.css";
import App from "./App.jsx";

// TEMP DIAGNOSTIC — logs exactly which source fails to decode, then removed.
const _origCreateImageBitmap = window.createImageBitmap?.bind(window);
if (_origCreateImageBitmap) {
  window.createImageBitmap = function (source, ...rest) {
    return _origCreateImageBitmap(source, ...rest).catch((err) => {
      console.error("createImageBitmap FAILED for source:", source, source?.constructor?.name, err);
      throw err;
    });
  };
}

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
  </StrictMode>
);
