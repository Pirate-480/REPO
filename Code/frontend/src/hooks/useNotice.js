// hooks/useNotice.js
// Genel amaçlı, kendiliğinden kapanan bildirim mesajı — nötr/bilgilendirici
// toast'lar için (örn. "rota kaydedildi ama gönderilmedi"). Hata toast'ları
// (drawingLoadError gibi) kullanıcı kapatana kadar kalıcı olmalı, bu yüzden
// onlar bu hook'u kullanmaz.

import { useEffect, useState } from "react";
import { UI_CONFIG } from "../config/index.js";

export function useNotice(timeoutMs = UI_CONFIG.noticeTimeoutMs) {
  const [message, setMessage] = useState(null);

  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), timeoutMs);
    return () => clearTimeout(t);
  }, [message, timeoutMs]);

  return { message, show: setMessage, clear: () => setMessage(null) };
}
