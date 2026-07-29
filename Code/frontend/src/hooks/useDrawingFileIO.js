// hooks/useDrawingFileIO.js
// Çizimleri (bölge/rota/hedef/ölçüm) dosyaya kaydetme ve dosyadan yükleme —
// gizli <input type=file> ile tetiklenen dosya seçici ve yükleme hatasının
// (kullanıcı kapatana kadar kalıcı) toast state'i.

import { useRef, useState } from "react";
import { createConsoleLogger } from "@proxy/consoleLogger.js";

const logger = createConsoleLogger("frontend", "drawing_file_io");

export function useDrawingFileIO({ drawingStore }) {
  const fileInputRef = useRef(null);
  const [loadError, setLoadError] = useState(null);

  const save = () => {
    const url = URL.createObjectURL(new Blob([drawingStore.toJSON()], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `gcs-drawings-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const triggerLoad = () => fileInputRef.current?.click();

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // aynı dosya tekrar seçilebilsin
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try { drawingStore.loadJSON(reader.result); }
      catch (err) {
        logger.error(
          "drawing_import.failed",
          "The drawing file could not be imported.",
          { fileName: file.name, fileSizeBytes: file.size, error: err },
        );
        setLoadError(err.message || "Failed to load drawing file.");
      }
    };
    reader.onerror = () => setLoadError("Could not read the file.");
    reader.readAsText(file);
  };

  return {
    fileInputRef,
    loadError,
    clearError: () => setLoadError(null),
    save,
    triggerLoad,
    handleFileChange,
  };
}
