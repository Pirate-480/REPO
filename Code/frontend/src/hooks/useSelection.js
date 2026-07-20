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
    // In-place mutation, NOT aircraftRef.current = array.map(...) — this ref
    // is shared with the live telemetry engine (mergedAcRef in
    // useFleetAwareEngine.js), which relies on aircraft objects keeping a
    // stable identity across ticks (see fleetReconciliation.js's header).
    // Replacing the array/objects here would silently violate that contract
    // for any future object-identity-keyed consumer (a WeakMap cache, a
    // Cesium entity map keyed by object reference, etc.) even though today's
    // consumers happen to all key off selectedIds/selectedRef instead.
    if (aircraftRef?.current) {
      for (const ac of aircraftRef.current) {
        ac.selected = s.has(ac.id);
      }
    }
  }, [aircraftRef]);

  // Düz sol tık: mevcut seçimin üzerine YAZAR — tıklanan TEK uçak seçili
  // kalır, öncekiler temizlenir (standart "bir şeye tıkla = sadece onu seç"
  // davranışı). toggleAircraft'ın aksine EKLEMEZ.
  const selectAircraft = useCallback((id) => {
    applySelection(new Set([id]));
  }, [applySelection]);

  // Ctrl/Cmd+tık: tek uçağı mevcut çoklu seçime EKLER/ÇIKARIR — çoklu seçimi
  // kutu-sürükleme dışında elle genişletmenin/daraltmanın tek yolu.
  const toggleAircraft = useCallback((id) => {
    const next = new Set(selectedRef.current);
    if (next.has(id)) next.delete(id); else next.add(id);
    applySelection(next);
  }, [applySelection]);

  const toggleMany = useCallback((ids) => {
    const groupIds = new Set(ids);
    if (groupIds.size === 0) return;
    const next = new Set(selectedRef.current);
    const removeGroup = [...groupIds].every(id => next.has(id));
    groupIds.forEach(id => removeGroup ? next.delete(id) : next.add(id));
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
    toggleMany,
    selectedIds,     // React state — UI render için
    selectedRef,     // Ref — animasyon motoru / event handler için
    selectAircraft,  // (id) → void — düz tık, seçimin üzerine yazar
    toggleAircraft,  // (id) → void — Ctrl/Cmd+tık, mevcut seçime ekler/çıkarır
    selectMany,      // (id[]) → void
    clearSelection,  // () → void
    applySelection,  // (Set) → void  — gerektiğinde doğrudan
  }), [selectedIds, selectAircraft, toggleAircraft, toggleMany, selectMany, clearSelection, applySelection]);
}
