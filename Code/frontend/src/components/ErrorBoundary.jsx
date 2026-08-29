// components/ErrorBoundary.jsx
// Render sırasında yakalanmamış bir istisna (örn. bozuk bir çizim dosyasının
// beklenmedik veri şekliyle Cesium entity oluşturmaya çalışması) tüm
// uygulamayı beyaz ekrana düşürmesin diye tek, üst düzey bir güvenlik ağı.

import { Component } from "react";
import Icon from "./icons/Icon.jsx";
import { createConsoleLogger } from "@proxy/consoleLogger.js";

const logger = createConsoleLogger("frontend", "react_rendering");

export default class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    logger.error(
      "render.failed",
      "The GCS user interface encountered an unhandled rendering error.",
      { error, componentStack: info.componentStack },
    );
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div style={{
        position: "fixed", inset: 0, display: "flex", flexDirection: "column",
        alignItems: "center", justifyContent: "center", gap: 12,
        background: "var(--c-bg)", color: "var(--c-danger)", fontFamily: "var(--font-mono)",
        textAlign: "center", padding: 24,
      }}>
        <div style={{ fontSize: 18, fontWeight: "bold", display:"flex", alignItems:"center", gap:8, justifyContent:"center" }}>
          <Icon name="warning" size={20}/> GCS encountered an unexpected error
        </div>
        <div style={{ color: "var(--c-muted)", maxWidth: 560, fontSize: 12 }}>{this.state.error.message}</div>
        <button
          onClick={() => window.location.reload()}
          style={{
            marginTop: 8, padding: "8px 16px", background: "var(--c-panel-2)",
            border: "1px solid var(--c-danger)", color: "var(--c-danger)", borderRadius: 4,
            cursor: "pointer", fontFamily: "var(--font-mono)",
          }}
        >
          RELOAD
        </button>
      </div>
    );
  }
}
