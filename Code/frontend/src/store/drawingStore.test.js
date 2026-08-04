import { afterEach, describe, it, expect, vi } from "vitest";
import { createDrawingStore } from "./drawingStore.js";
import { buildAvoidingRoute } from "../engine/geometry.js";

describe("createDrawingStore — add/update/remove/clear", () => {
  it("add bir kayıt ekler ve id döner", () => {
    const store = createDrawingStore();
    const id = store.add("zone", [[0, 0], [0, 1], [1, 1]], { name: "Bölge 1" });
    expect(id).toBe("zone-1");
    expect(store.getAll()).toHaveLength(1);
    expect(store.getByType("zone")).toHaveLength(1);
  });

  it("ardışık add çağrıları benzersiz, artan id üretir", () => {
    const store = createDrawingStore();
    const a = store.add("target", [40, 29]);
    const b = store.add("target", [41, 30]);
    expect(a).toBe("target-1");
    expect(b).toBe("target-2");
  });

  it("update sadece belirtilen kaydı, properties'i birleştirerek günceller", () => {
    const store = createDrawingStore();
    const id = store.add("zone", [[0, 0], [0, 1], [1, 1]], { name: "A", color: "#fff" });
    store.update(id, { properties: { name: "B" } });
    const drawing = store.getAll()[0];
    expect(drawing.properties.name).toBe("B");
    expect(drawing.properties.color).toBe("#fff"); // birleştirilmiş, silinmemiş
  });

  it("remove sadece belirtilen id'yi kaldırır", () => {
    const store = createDrawingStore();
    const a = store.add("marker", [40, 29]);
    const b = store.add("marker", [41, 30]);
    store.remove(a);
    expect(store.getAll().map(d => d.id)).toEqual([b]);
  });

  it("clear(type) sadece o türü, clear() tümünü temizler", () => {
    const store = createDrawingStore();
    store.add("zone", [[0, 0], [0, 1], [1, 1]]);
    store.add("marker", [40, 29]);
    store.clear("zone");
    expect(store.getByType("zone")).toHaveLength(0);
    expect(store.getByType("marker")).toHaveLength(1);
    store.clear();
    expect(store.getAll()).toHaveLength(0);
  });

  it("updates and removes drawing batches with one notification per batch", () => {
    const store = createDrawingStore();
    const first = store.add("marker", [40, 29], { name: "A" });
    const second = store.add("marker", [41, 30], { name: "B" });
    const listener = vi.fn();
    store.subscribe(listener);

    expect(store.updateMany([
      { id: first, patch: { properties: { name: "Updated" } } },
      { id: "marker-missing", patch: { properties: { name: "Missing" } } },
    ])).toEqual({ updatedCount: 1, missingIds: ["marker-missing"] });
    expect(store.getAll().find(drawing => drawing.id === first).properties.name).toBe("Updated");
    expect(listener).toHaveBeenCalledTimes(1);

    expect(store.removeMany([first, second, "marker-missing", first])).toEqual({
      removedCount: 2,
      removedIds: [first, second],
      missingIds: ["marker-missing"],
    });
    expect(store.getAll()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("does not notify for empty or missing-only drawing batches", () => {
    const store = createDrawingStore();
    const listener = vi.fn();
    store.subscribe(listener);

    expect(store.updateMany([])).toEqual({ updatedCount: 0, missingIds: [] });
    expect(store.removeMany(["zone-missing"]).removedCount).toBe(0);
    expect(listener).not.toHaveBeenCalled();
  });

  it("subscribe her değişiklikte dinleyicileri bilgilendirir", () => {
    const store = createDrawingStore();
    const listener = vi.fn();
    const unsub = store.subscribe(listener);
    store.add("marker", [40, 29]);
    expect(listener).toHaveBeenCalledTimes(1);
    unsub();
    store.add("marker", [41, 30]);
    expect(listener).toHaveBeenCalledTimes(1); // unsub sonrası artık çağrılmaz
  });
});

describe("createDrawingStore — loadJSON şema ve koordinat doğrulaması", () => {
  it("geçerli bir JSON dizisini yükler", () => {
    const store = createDrawingStore();
    const json = JSON.stringify([{ id: "zone-1", type: "zone", coordinates: [[0, 0], [0, 1], [1, 1]], properties: {} }]);
    store.loadJSON(json);
    expect(store.getAll()).toHaveLength(1);
  });

  it("bozuk (JSON olmayan) bir string için anlaşılır bir hata fırlatır", () => {
    const store = createDrawingStore();
    expect(() => store.loadJSON("{ bozuk")).toThrow(/not valid JSON/);
  });

  it("dizi olmayan bir kök yapı için hata fırlatır", () => {
    const store = createDrawingStore();
    expect(() => store.loadJSON(JSON.stringify({ not: "an array" }))).toThrow(/expected an array/);
  });

  it("geçersiz type için hata fırlatır", () => {
    const store = createDrawingStore();
    const json = JSON.stringify([{ id: "x-1", type: "bilinmeyen", coordinates: [[0, 0], [0, 1], [1, 1]] }]);
    expect(() => store.loadJSON(json)).toThrow();
  });

  it("koordinat değeri NaN/string olan bir kaydı reddeder (önceki sağlamlaştırma)", () => {
    const store = createDrawingStore();
    const json = JSON.stringify([{ id: "target-1", type: "target", coordinates: ["a", "b"] }]);
    expect(() => store.loadJSON(json)).toThrow();
  });

  it("tekil nokta ([lat,lng]) ve çoklu nokta ([[lat,lng],...]) şekillerinin ikisini de kabul eder", () => {
    const store = createDrawingStore();
    const json = JSON.stringify([
      { id: "target-1", type: "target", coordinates: [40, 29] },
      { id: "zone-1", type: "zone", coordinates: [[0, 0], [0, 1], [1, 1]] },
    ]);
    expect(() => store.loadJSON(json)).not.toThrow();
    expect(store.getAll()).toHaveLength(2);
  });

  it("yüklemeden sonra id sayacı en yüksek mevcut id'den devam eder", () => {
    const store = createDrawingStore();
    const json = JSON.stringify([{ id: "zone-7", type: "zone", coordinates: [[0, 0], [0, 1], [1, 1]] }]);
    store.loadJSON(json);
    const newId = store.add("zone", [[0, 0], [0, 1], [1, 1]]);
    expect(newId).toBe("zone-8");
  });

  it("validates a workspace drawing section without replacing current drawings", () => {
    const store = createDrawingStore();
    store.add("target", [40, 29]);
    const candidate = [{ id: "zone-7", type: "zone", coordinates: [[0, 0], [0, 1], [1, 1]] }];

    expect(store.validateJSON(candidate)).toEqual(candidate);
    expect(store.getByType("target")).toHaveLength(1);
    expect(store.getByType("zone")).toHaveLength(0);
  });
});

// Kullanıcının açık isteği: rota/hedef/bölge çizimlerinin (useRouteTool/
// useZoneTool/useTargetTool'un GERÇEK oluşturma-zamanı properties şemasıyla)
// kaydet/yükle akışı, kaçınma algoritmasındaki (engine/geometry.js) değişiklikten
// bağımsız olarak sağlam kalmalı. Bu blok hem tam round-trip'i hem de kaçınma
// çıktısının kalıcı/kaydedilebilir çizimlere HİÇ karışmadığını kilitler.
describe("createDrawingStore — rota/hedef/bölge kaydet-yükle (round-trip)", () => {
  it("bir 'route' çizimini (name+altitudesM ile) tam olarak korur", () => {
    const store = createDrawingStore();
    const waypoints = [[40.9, 28.8], [40.95, 28.85], [41, 28.9]];
    store.add("route", waypoints, { name: "İnşaat Rotası", altitudesM: waypoints.map(() => 0) });

    const loaded = createDrawingStore();
    loaded.loadJSON(store.toJSON());

    const [route] = loaded.getByType("route");
    expect(route.coordinates).toEqual(waypoints);
    expect(route.properties.name).toBe("İnşaat Rotası");
    expect(route.properties.altitudesM).toEqual([0, 0, 0]);
  });

  it("bir 'zone' çizimini (color+name+icon+hatch ile) tam olarak korur", () => {
    const store = createDrawingStore();
    const points = [[0, 0], [0, 1], [1, 1]];
    store.add("zone", points, { color: "#ff3b55", name: "Kırmızı Bölge", icon: "🚫", hatch: true });

    const loaded = createDrawingStore();
    loaded.loadJSON(store.toJSON());

    const [zone] = loaded.getByType("zone");
    expect(zone.coordinates).toEqual(points);
    expect(zone.properties).toEqual({ color: "#ff3b55", name: "Kırmızı Bölge", icon: "🚫", hatch: true });
  });

  it("bir 'target' çizimini (name+color+importance+altitude ile) tam olarak korur", () => {
    const store = createDrawingStore();
    store.add("target", [40.9, 28.8], { name: "Hedef-1", color: "#ff3b55", importance: "KRITIK", altitude: 250 });

    const loaded = createDrawingStore();
    loaded.loadJSON(store.toJSON());

    const [target] = loaded.getByType("target");
    expect(target.coordinates).toEqual([40.9, 28.8]);
    expect(target.properties).toEqual({ name: "Hedef-1", color: "#ff3b55", importance: "KRITIK", altitude: 250 });
  });

  it("kaçınma algoritmasının (buildAvoidingRoute) çıktısı kaydedilen 'route' çizimine ASLA karışmaz", () => {
    const store = createDrawingStore();
    const zoneCoords = [[40.97, 28.81], [40.97, 28.82], [40.98, 28.82], [40.98, 28.81]];
    store.add("zone", zoneCoords, { color: "#ff3b55", name: "", icon: "🚫", hatch: false });
    const drawnWaypoints = [[40.965, 28.812], [40.985, 28.818]]; // bu bölgeyi kesen ham rota
    store.add("route", drawnWaypoints, { name: "", altitudesM: drawnWaypoints.map(() => 0) });

    // Motorun sevkiyat anında hesapladığı kaçınma rotası (detour noktaları
    // dahil) — bu SADECE uçuş-anı state'i (ac.waypoints), drawingStore'a hiç yazılmaz.
    const zones = store.getByType("zone");
    const avoided = buildAvoidingRoute(drawnWaypoints[0], drawnWaypoints.slice(1), zones);
    expect(avoided.length).toBeGreaterThan(1); // gerçekten bir detour noktası eklendi

    // Kaydedilen "route" çizimi hâlâ kullanıcının ÇİZDİĞİ ham noktaları taşıyor —
    // motorun o an hesapladığı detour'dan etkilenmemiş.
    const [savedRoute] = store.getByType("route");
    expect(savedRoute.coordinates).toEqual(drawnWaypoints);

    const loaded = createDrawingStore();
    loaded.loadJSON(store.toJSON());
    expect(loaded.getByType("route")[0].coordinates).toEqual(drawnWaypoints);
  });
});

describe("createDrawingStore — toJSON", () => {
  it("mevcut çizimleri geçerli, geri yüklenebilir bir JSON'a serileştirir", () => {
    const store = createDrawingStore();
    store.add("zone", [[0, 0], [0, 1], [1, 1]], { name: "A" });
    const json = store.toJSON();
    const other = createDrawingStore();
    expect(() => other.loadJSON(json)).not.toThrow();
    expect(other.getAll()).toHaveLength(1);
  });
});

describe("createDrawingStore — completed drawing persistence", () => {
  const storageKey = "gcs.drawing-store.v1";

  afterEach(() => window.localStorage.removeItem(storageKey));

  it("restores finished routes and measurements when the map store is recreated", () => {
    const store = createDrawingStore(undefined, { persist: true });
    store.add("route", [[40.9, 28.8], [40.95, 28.85]], { name: "Persistent route" });
    store.add("measurement", [[40.9, 28.8], [40.91, 28.82]], { kind: "LINEAR" });

    const remounted = createDrawingStore(undefined, { persist: true });

    expect(remounted.getByType("route")).toHaveLength(1);
    expect(remounted.getByType("measurement")).toHaveLength(1);
    expect(remounted.getByType("route")[0].properties.name).toBe("Persistent route");
  });

  it("ignores corrupt persisted data and keeps drawing usable", () => {
    window.localStorage.setItem(storageKey, "{broken");

    const store = createDrawingStore(undefined, { persist: true });

    expect(store.getAll()).toEqual([]);
    expect(() => store.add("marker", [40, 29])).not.toThrow();
  });
});
