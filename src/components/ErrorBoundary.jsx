// components/ErrorBoundary.jsx
// Render sırasında yakalanmamış bir istisna (örn. bozuk bir çizim dosyasının
// beklenmedik veri şekliyle Cesium entity oluşturmaya çalışması) tüm
// uygulamayı beyaz ekrana düşürmesin diye tek, üst düzey bir güvenlik ağı.

import { Component } from "react";
import Icon from "./icons/Icon.jsx";

export default class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("GCS render hatası:", error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div style={{
        position: "fixed", inset: 0, display: "flex", flexDirection: "column",
        alignItems: "center", justifyContent: "center", gap: 12,
        background: "#080b10", color: "#ff3b55", fontFamily: "monospace",
        textAlign: "center", padding: 24,
      }}>
        <div style={{ fontSize: 18, fontWeight: "bold", display:"flex", alignItems:"center", gap:8, justifyContent:"center" }}>
          <Icon name="warning" size={20}/> GCS beklenmeyen bir hatayla karşılaştı
        </div>
        <div style={{ color: "#8a94a6", maxWidth: 560, fontSize: 12 }}>{this.state.error.message}</div>
        <button
          onClick={() => window.location.reload()}
          style={{
            marginTop: 8, padding: "8px 16px", background: "#161b24",
            border: "1px solid #ff3b55", color: "#ff3b55", borderRadius: 4,
            cursor: "pointer", fontFamily: "monospace",
          }}
        >
          YENİDEN YÜKLE
        </button>
      </div>
    );
  }
}
