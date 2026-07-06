// hooks/useSelection.js
// Seçim state'ini yöneten özel kanca
// MapWindow bunu kullanır — seçim mantığı buradan yönetilir

import { useState, useRef, useCallback, useMemo } from "react";

export function useSelection(aircraftRef) {
  const [selectedIds, setSelectedIds] = useState(new Set());
  const selectedRef   = useRef(new Set());   // senkron okuma için

  // Seçimi uygula — hem state hem ref'i günceller
  const applySelection = useCallback((next) => {
    const s = next instanceof Set ? next : new Set(next);
    selectedRef.current = s;
    setSelectedIds(new Set(s));               // yeni referans → React re-render
    if (aircraftRef?.current) {
      aircraftRef.current = aircraftRef.current.map(ac => ({
        ...ac, selected: s.has(ac.id),
      }));
    }
  }, [aircraftRef]);

  // Tek uçak toggle — sol tık
  const toggleAircraft = useCallback((id) => {
    const next = new Set(selectedRef.current);
    if (next.has(id)) next.delete(id); else next.add(id);
    applySelection(next);
  }, [applySelection]);

  // Birden fazla id'yi tek seferde seç
  const selectMany = useCallback((ids) => {
    applySelection(new Set(ids));
  }, [applySelection]);

  // Seçimi temizle
  const clearSelection = useCallback(() => {
    applySelection(new Set());
  }, [applySelection]);

  // Kimlik yalnızca selectedIds değişince değişir — AircraftLayer gibi 30fps
  // abonelerin gereksiz yere her render'da yeniden abone olmasını önler.
  return useMemo(() => ({
    selectedIds,     // React state — UI render için
    selectedRef,     // Ref — animasyon motoru / event handler için
    toggleAircraft,  // (id) → void
    selectMany,      // (id[]) → void
    clearSelection,  // () → void
    applySelection,  // (Set) → void  — gerektiğinde doğrudan
  }), [selectedIds, toggleAircraft, selectMany, clearSelection, applySelection]);
}