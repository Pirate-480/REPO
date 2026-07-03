// store/drawingStore.js
// Haritaya çizilen HER ŞEYİN (yasak bölge, rota, hedef, cetvel ölçümü) tutulduğu
// tek merkezi kaynak. Bilerek React'tan ve Leaflet'ten bağımsız saf JS —
// harita motoruna "rastgele" bırakılmak yerine tüm çizimler burada, tek bir
// şemayla yaşar: { id, type, coordinates, properties, createdAt }.
//   type:        "zone" | "route" | "target" | "measurement" | "marker" (genişletilebilir)
//   coordinates: [[lat,lng], ...] (çokgen/çizgi) veya [lat,lng] (tekil nokta)
//   properties:  türe özgü serbest alanlar (ad, renk, önem seviyesi, vb.)
// toJSON/loadJSON sayesinde aynı obje hem panelden düzenlenebilir hem de
// dışa/içe aktarılabilir (Kaydet/Yükle isterleri).

function computeStartCounter(drawings) {
  return drawings.reduce((max, d) => {
    const n = parseInt(String(d.id).split("-").pop(), 10);
    return Number.isFinite(n) ? Math.max(max, n) : max;
  }, 0);
}

export function createDrawingStore(initial = []) {
  let drawings = [...initial];
  let counter = computeStartCounter(drawings);
  const listeners = new Set();

  const notify = () => listeners.forEach(fn => fn(drawings));
  const nextId = (type) => { counter += 1; return `${type}-${counter}`; };

  const add = (type, coordinates, properties = {}) => {
    const drawing = { id: nextId(type), type, coordinates, properties, createdAt: Date.now() };
    drawings = [...drawings, drawing];
    notify();
    return drawing.id;
  };

  const update = (id, patch) => {
    drawings = drawings.map(d => d.id === id
      ? { ...d, ...patch, properties: { ...d.properties, ...(patch.properties || {}) } }
      : d);
    notify();
  };

  const remove = (id) => {
    drawings = drawings.filter(d => d.id !== id);
    notify();
  };

  // type verilmezse tüm çizimleri temizler (örn. Yükle öncesi sıfırlama)
  const clear = (type) => {
    drawings = type ? drawings.filter(d => d.type !== type) : [];
    notify();
  };

  const getAll = () => drawings;
  const getByType = (type) => drawings.filter(d => d.type === type);
  const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

  const toJSON = () => JSON.stringify(drawings, null, 2);

  const loadJSON = (json) => {
    const parsed = typeof json === "string" ? JSON.parse(json) : json;
    if (!Array.isArray(parsed)) throw new Error("DrawingStore.loadJSON: dizi bekleniyor");
    drawings = parsed;
    counter = computeStartCounter(drawings);
    notify();
  };

  return { add, update, remove, clear, getAll, getByType, subscribe, toJSON, loadJSON };
}
