"""Array tabanli A* (any-angle genis komsuluk grid'i uzerinde; belge §8).

Zigzag kaynakta 16-yon komsulukla kesilir (§6 secenek a); Theta* yerine bu +
cok-gecisli visibility shortcut kullanilir. Heuristic: admissible enerji alt
siniri (energy.heuristic).

ROL NOTU: Bu, tekil ("merged") bir `GridGraph` uzerinde calisan, uretimdeki
"yedek/eski" arama yoludur — `resident.py`'deki tile-native hizli yol
basarisiz olursa veya desteklenmeyen bir senaryoyla karsilasirsa
`service.py` otomatik olarak buraya duser (bkz. docs/MIMARI.md §2.2).
Numba-JIT'li `_astar_kernel` performans-kritik ana yoldur; alt tarafta
saf-Python bir dongu (Numba yoksa veya lazy-repair/ALT kullanilirken)
guvenlik agi olarak durur — ikisi de AYNI semantigi (H, maskeler, tie-break,
push sirasi) uygular.
"""
from __future__ import annotations

import heapq

import numpy as np

from .config import PlannerConfig
from .energy import heuristic
from .errors import NoPathError
from .gridgraph import GridGraph

# R1 (HIZLANDIRMA_YOL_HARITASI_v2): monolitik A* dongusu Numba ile derlenir —
# semantik birebir (ayni H, ayni maskeler, ayni (f,-g,counter) tie-break, ayni
# push sirasi → ayni rota/maliyet/expanded). Numba yoksa ya da lazy-repair'in
# blocked_edges seti doluysa asagidaki saf-Python donguye dusulur.
try:
    from numba import njit as _njit

    _NUMBA_OK = True
except Exception:  # numba kurulmamis/uyumsuz — sessiz degil, bir kez loglanir
    _NUMBA_OK = False

    def _njit(*a, **k):
        def deco(f):
            return f
        return deco


@_njit(cache=True, inline="always")
def _heap_push(hf, hg, hc, hv, size, f, g2, c, v):
    i = size
    hf[i], hg[i], hc[i], hv[i] = f, g2, c, v
    while i > 0:
        p = (i - 1) >> 1
        if (hf[i] < hf[p]) or (hf[i] == hf[p] and (hg[i] < hg[p] or (hg[i] == hg[p] and hc[i] < hc[p]))):
            hf[i], hf[p] = hf[p], hf[i]
            hg[i], hg[p] = hg[p], hg[i]
            hc[i], hc[p] = hc[p], hc[i]
            hv[i], hv[p] = hv[p], hv[i]
            i = p
        else:
            break
    return size + 1


@_njit(cache=True, inline="always")
def _heap_pop(hf, hg, hc, hv, size):
    v0 = hv[0]
    size -= 1
    if size > 0:
        hf[0], hg[0], hc[0], hv[0] = hf[size], hg[size], hc[size], hv[size]
        i = 0
        while True:
            l = 2 * i + 1
            r = l + 1
            m = i
            if l < size and ((hf[l] < hf[m]) or (hf[l] == hf[m] and (hg[l] < hg[m] or (hg[l] == hg[m] and hc[l] < hc[m])))):
                m = l
            if r < size and ((hf[r] < hf[m]) or (hf[r] == hf[m] and (hg[r] < hg[m] or (hg[r] == hg[m] and hc[r] < hc[m])))):
                m = r
            if m == i:
                break
            hf[i], hf[m] = hf[m], hf[i]
            hg[i], hg[m] = hg[m], hg[i]
            hc[i], hc[m] = hc[m], hc[i]
            hv[i], hv[m] = hv[m], hv[i]
            i = m
    return v0, size


@_njit(cache=True, inline="always")
def _lazy_h_alt(H, v, n, xyz, goal_xyz, e_min, c_sh, W, eta,
                use_alt, alt_table, alt_gids, alt_A, alt_sel, alt_scale):
    """_lazy_h + disk-ALT landmark siniri (bkz. skypath/alt_disk.py turetimi).
    alt_table (K,N) float32 mmap; alt_gids graf dugumu -> ulke-global sutun;
    alt_A sanal-goal aday-duzeltmeli A_L vektoru. Sanal dugumlerde (v >= n ya
    da gid < 0) ALT atlanir — H'leri zaten onceden dolduruldu."""
    h = H[v]
    if not np.isnan(h):
        return h
    dx = goal_xyz[0] - xyz[v, 0]
    dy = goal_xyz[1] - xyz[v, 1]
    dz = goal_xyz[2] - xyz[v, 2]
    d = np.sqrt(dx * dx + dy * dy + dz * dz)
    pot = W * dz if dz > 0.0 else eta * W * dz
    h = e_min * d + pot
    if np.isfinite(c_sh):
        h2 = c_sh * d + pot
        if h2 > h:
            h = h2
    if use_alt and v < n:
        gid = alt_gids[v]
        if gid >= 0:
            # alt_sel: sorgu basina SECILMIS landmark indeksleri (klasik ALT
            # ayari — start'ta en guclu siniri veren 2-3 landmark; 8'ini birden
            # okumak 1250 km'lik ucta kazanci yiyordu, olculdu).
            for j in range(alt_sel.shape[0]):
                k = alt_sel[j]
                dlu = np.float64(alt_table[gid, k])  # dugum-major (N,K)
                if alt_scale > 0.0:
                    if dlu >= 65535.0:  # uint16 +inf sentinel
                        continue
                    dlu = dlu * alt_scale
                if np.isfinite(dlu):
                    hb = alt_A[j] - dlu
                    if hb > h:
                        h = hb
    if h < 0.0:
        h = 0.0
    H[v] = h
    return h


@_njit(cache=True, inline="always")
def _lazy_h(H, v, n, xyz, goal_xyz, e_min, c_sh, W, eta):
    """H[v] ilk dokunusta hesaplanir (sentinel: NaN). Vektorize on-hesap yuklu
    graf buyudukce O(N) vergiydi (80+ karolu isitilmis bolgede sorgu basina
    ~0.5-1 sn); lazy hesap yalniz DOKUNULAN dugumler icin calisir. Formul
    energy.heuristic + sekillendirilmis h2 ile birebir ayni."""
    h = H[v]
    if not np.isnan(h):
        return h
    dx = goal_xyz[0] - xyz[v, 0]
    dy = goal_xyz[1] - xyz[v, 1]
    dz = goal_xyz[2] - xyz[v, 2]
    d = np.sqrt(dx * dx + dy * dy + dz * dz)
    pot = W * dz if dz > 0.0 else eta * W * dz
    h = e_min * d + pot
    if np.isfinite(c_sh):
        h2 = c_sh * d + pot
        if h2 > h:
            h = h2
    if h < 0.0:
        h = 0.0
    H[v] = h
    return h


@_njit(cache=True)
def _astar_kernel(indptr, indices, weights, ex_indptr, ex_idx, ex_w,
                  H, blocked, use_blocked, edge_blocked, use_eblocked,
                  start, goal, n, xyz, goal_xyz, e_min, c_sh, W, eta,
                  use_alt, alt_table, alt_gids, alt_A, alt_sel, alt_scale):
    ntot = H.shape[0]
    g = np.full(ntot, np.inf)
    parent = np.full(ntot, -1, np.int64)
    closed = np.zeros(ntot, np.bool_)
    cap = 4096
    hf = np.empty(cap)
    hg = np.empty(cap)
    hc = np.empty(cap, np.int64)
    hv = np.empty(cap, np.int64)
    size = 0
    counter = 0
    expanded = 0
    g[start] = 0.0
    size = _heap_push(hf, hg, hc, hv, size,
                      _lazy_h_alt(H, start, n, xyz, goal_xyz, e_min, c_sh, W, eta,
                                  use_alt, alt_table, alt_gids, alt_A, alt_sel, alt_scale), 0.0, counter, start)
    counter += 1
    while size > 0:
        u, size = _heap_pop(hf, hg, hc, hv, size)
        if closed[u]:
            continue
        closed[u] = True
        expanded += 1
        if u == goal:
            return parent, g[goal], expanded, 1
        gu = g[u]
        # kapasite: bir expansion en fazla (derece + ekstra) push uretir
        need = size + (indptr[u + 1] - indptr[u] if u < n else 0) + (ex_indptr[u + 1] - ex_indptr[u])
        if need + 8 > cap:
            new_cap = cap * 2
            while new_cap < need + 8:
                new_cap *= 2
            nhf = np.empty(new_cap); nhf[:size] = hf[:size]; hf = nhf
            nhg = np.empty(new_cap); nhg[:size] = hg[:size]; hg = nhg
            nhc = np.empty(new_cap, np.int64); nhc[:size] = hc[:size]; hc = nhc
            nhv = np.empty(new_cap, np.int64); nhv[:size] = hv[:size]; hv = nhv
            cap = new_cap
        if u < n:
            for e in range(indptr[u], indptr[u + 1]):
                if use_eblocked and edge_blocked[e]:
                    continue
                v = indices[e]
                if closed[v]:
                    continue
                if use_blocked and blocked[v]:
                    continue
                ng = gu + weights[e]
                if ng < g[v] - 1e-12:
                    g[v] = ng
                    parent[v] = u
                    h_v = _lazy_h_alt(H, v, n, xyz, goal_xyz, e_min, c_sh, W, eta,
                                      use_alt, alt_table, alt_gids, alt_A, alt_sel, alt_scale)
                    size = _heap_push(hf, hg, hc, hv, size, ng + h_v, -ng, counter, v)
                    counter += 1
        for k in range(ex_indptr[u], ex_indptr[u + 1]):
            v = ex_idx[k]
            if closed[v]:
                continue
            if use_blocked and v < n and blocked[v]:
                continue
            ng = gu + ex_w[k]
            if ng < g[v] - 1e-12:
                g[v] = ng
                parent[v] = u
                h_v = _lazy_h_alt(H, v, n, xyz, goal_xyz, e_min, c_sh, W, eta,
                                  use_alt, alt_table, alt_gids, alt_A, alt_sel, alt_scale)
                size = _heap_push(hf, hg, hc, hv, size, ng + h_v, -ng, counter, v)
                counter += 1
    return parent, np.inf, expanded, 0


def _potential(dh, cfg: PlannerConfig):
    """Enerji heuristic'inin potansiyel terimi Φ(dh) (bkz. energy.heuristic):
    dh>0 -> W*dh, dh<0 -> eta*W*dh. Konveks, Φ(0)=0 ve her a,b icin
    Φ(a)-Φ(b) <= Φ(a-b) (dort isaret kombinasyonu da W >= eta*W'den cikar) —
    asagidaki sekillendirilmis alt sinirin tutarliligi bu esitsizlige dayanir."""
    W = cfg.weight_n
    return np.where(dh > 0, W * dh, cfg.descent_credit_eta * W * dh)


def _min_shaped_cost_per_m(graph: GridGraph, cfg: PlannerConfig) -> float:
    """Potansiyel-sekillendirilmis min maliyet/metre:

        c_sh = min_e (w_e - Φ(Δh_e)) / L_e

    Her kenar icin insa geregi  w_e >= c_sh*L_e + Φ(Δh_e)  saglanir; boylece
    h2(u) = c_sh*|u-goal| + Φ(z_g - z_u) tutarli bir alt sinirdir:
      h2(u) - h2(v) <= c_sh*L_uv + Φ(Δh_uv) <= w_uv.
    Ham c_min = min(w/L)'den cok daha siki: inis kredili dik kenarlarin dusuk
    w/L'si Φ ile normalize edilir (P0 olcumu: c_min 2600 -> c_sh ~seviye-ucus
    maliyeti; A* genislemesi celiskisiz daralir). Graf basina bir kez, cache'li.
    """
    cached = getattr(graph, "_min_shaped_cost_per_m", None)
    if cached is not None:
        return cached
    # Store'un on-hesapli tile_stats degeri (bkz. store.shaped_min_for_tiles)
    # ya da resident sidecar (dogrudan attr). Yalniz AYNI enerji
    # parametreleriyle hesaplanmissa kullanilir — farkli config'le uretilmis
    # deger admissible olmayabilir. R0 karari (HIZLANDIRMA_YOL_HARITASI_v2):
    # ozet yoksa fallback KENAR TARAMASI DEGIL — h2 hic eklenmez; taban
    # heuristic'in analitik sabiti (e_min_per_m, rho'dan bagimsiz) zaten her
    # kosulda admissible alt sinirdir. Boylece sorgu yolunda O(E) tarama
    # kod yolu tamamen kalkar (buyuk koridorda 2-4 sn'lik gizli vergiydi).
    info = getattr(graph, "_shaped_min_info", None)
    if info is not None:
        same = (
            abs(info["weight_n"] - cfg.weight_n) < 1e-9
            and abs(info["descent_credit_eta"] - cfg.descent_credit_eta) < 1e-12
        )
        if same and np.isfinite(info["value"]):
            graph._min_shaped_cost_per_m = float(info["value"])
            return graph._min_shaped_cost_per_m
    graph._min_shaped_cost_per_m = np.inf  # h2 devre disi (analitik taban yeterli)
    return np.inf


def astar(
    graph: GridGraph,
    cfg: PlannerConfig,
    start_id: int,
    goal_id: int,
    extra_edges: dict[int, list[tuple[int, float]]] | None = None,
    blocked: np.ndarray | None = None,
    edge_blocked: np.ndarray | None = None,
    blocked_edges: set[tuple[int, int]] | None = None,
    xyz_override: dict[int, np.ndarray] | None = None,
    landmark_alt=None,
    disk_alt: tuple[np.ndarray, ...] | None = None,
) -> tuple[list[int], float, int]:
    """CSR graph + opsiyonel dinamik edge'ler uzerinde A*.

    extra_edges: sanal node'lar (start/goal) icin u -> [(v, w)] ek komsuluklar.
      Sanal node id'leri n_nodes ve uzeri olabilir; koordinatlari xyz_override'da.
    blocked: bool(n) node maskesi (zone).
    edge_blocked: bool(m) CSR edge maskesi (zone; indices ile hizali).
    blocked_edges: {(u,v)} gecici bloke yonlu edge'ler (lazy-repair icin).
    Donus: (node id yolu, toplam maliyet, expanded sayisi).
    """
    n = graph.n_nodes
    extra_edges = extra_edges or {}
    n_virtual = 0
    for u, lst in extra_edges.items():
        n_virtual = max(n_virtual, u - n + 1)
        for v, _ in lst:
            n_virtual = max(n_virtual, v - n + 1)
    ntot = n + n_virtual

    def coords(u: int) -> np.ndarray:
        if u >= n or (xyz_override and u in xyz_override):
            return xyz_override[u]
        return graph.xyz[u]

    goal_xyz = coords(goal_id)

    # Ikinci, GRAFTAN turetilen admissible alt sinir (bkz. _min_shaped_cost_per_m):
    # enerji alt siniri (e_min_per_m) "optimal suratte" ucusu varsayar; kenarlar
    # SABIT v_cruise ile maliyetlendigi icin cok gevsekti (P0: h/gercek = 0.18,
    # A* grafin %86'sini geziyordu). Sekillendirilmis sinir gercek kenar
    # maliyetlerinden turetilir; sanal (attach) kenarlar da minimuma dahil
    # edilir (guvenli taraf — onlarin sekillendirilmis maliyeti daha dusukse
    # sinir ona gore gevsetilir, admissibility bozulmaz).
    c_sh = _min_shaped_cost_per_m(graph, cfg)
    for u, lst in extra_edges.items():
        pu = coords(u)
        for v, w in lst:
            dvec = coords(v) - pu
            seg = float(np.linalg.norm(dvec))
            if seg > 1e-9:
                shaped = float(w) - float(_potential(np.float64(dvec[2]), cfg))
                c_sh = min(c_sh, shaped / seg)
    if not (np.isfinite(c_sh) and c_sh > 0.0):
        c_sh = np.inf  # h2 devre disi; lazy/vektorize hesap yalniz taban formulu kullanir

    def _h_scalar(p: np.ndarray) -> float:
        h = float(heuristic(p, goal_xyz, cfg))
        if np.isfinite(c_sh):
            h2 = float(np.linalg.norm(p - goal_xyz)) * c_sh + float(_potential(np.float64(goal_xyz[2] - p[2]), cfg))
            h = max(h, h2)
        return max(h, 0.0)

    # ── Numba cekirdegi (R1): blocked_edges'li lazy-repair ve ALT haric ──
    # H yogun ON-HESAPLANMAZ (yuklu graf buyudukce O(N) vergiydi): NaN sentinel
    # ile kernel icinde ilk dokunusta hesaplanir (_lazy_h, formul birebir).
    # Sanal (attach) dugumlerin H'si burada onceden doldurulur.
    if _NUMBA_OK and not blocked_edges and landmark_alt is None:
        H = np.full(ntot, np.nan)
        if xyz_override:
            for u, p in xyz_override.items():
                H[u] = _h_scalar(np.asarray(p, np.float64))
        ex_indptr = np.zeros(ntot + 1, np.int64)
        for u, lst in extra_edges.items():
            ex_indptr[u + 1] = len(lst)
        np.cumsum(ex_indptr, out=ex_indptr)
        k_total = int(ex_indptr[-1])
        ex_idx = np.empty(k_total, np.int64)
        ex_w = np.empty(k_total, np.float64)
        for u, lst in extra_edges.items():
            o = int(ex_indptr[u])
            for j, (v, w) in enumerate(lst):
                ex_idx[o + j] = v
                ex_w[o + j] = w
        blocked_arr = np.zeros(ntot, np.bool_)
        if blocked is not None:
            blocked_arr[:n] = blocked
        eb = edge_blocked if edge_blocked is not None else np.zeros(0, np.bool_)
        from .energy import e_min_per_m
        xyz_arr = np.ascontiguousarray(graph.xyz, np.float64) if n else np.zeros((0, 3))
        # disk-ALT (v4 Bolum 5): (tablo (K,N) f32 mmap, graf->ulke gid f64...int64,
        # sanal-goal aday-duzeltmeli A_L). None ise kukla dizilerle kapali gecilir.
        if disk_alt is not None:
            alt_table, alt_gids, alt_A, alt_sel, alt_scale = disk_alt
            use_alt = True
        else:
            alt_table = np.zeros((1, 1), np.float32)
            alt_gids = np.full(1, -1, np.int64)
            alt_A = np.zeros(1, np.float64)
            alt_sel = np.zeros(0, np.int64)
            alt_scale = 0.0
            use_alt = False
        parent, goal_cost, expanded, found = _astar_kernel(
            np.ascontiguousarray(graph.indptr, np.int64),
            np.ascontiguousarray(graph.indices, np.int64),
            np.ascontiguousarray(graph.weights, np.float64),
            ex_indptr, ex_idx, ex_w,
            H,
            blocked_arr, blocked is not None,
            np.ascontiguousarray(eb, np.bool_), edge_blocked is not None,
            int(start_id), int(goal_id), int(n),
            xyz_arr, np.asarray(goal_xyz, np.float64),
            float(e_min_per_m(cfg)), float(c_sh),
            float(cfg.weight_n), float(cfg.descent_credit_eta),
            use_alt, alt_table, alt_gids, alt_A, alt_sel, float(alt_scale),
        )
        if not found:
            raise NoPathError(f"A* hedefe ulasamadi (expanded={expanded})")
        path = [int(goal_id)]
        u = int(goal_id)
        while parent[u] >= 0:
            u = int(parent[u])
            path.append(u)
        path.reverse()
        return path, float(goal_cost), int(expanded)

    # ── Python fallback yolu (numba yok / lazy-repair / ALT): yogun H ──
    H = np.empty(ntot)
    H[:n] = heuristic(graph.xyz, goal_xyz, cfg) if n else 0.0
    if np.isfinite(c_sh) and c_sh > 0.0 and n:
        eucl = np.linalg.norm(graph.xyz - goal_xyz, axis=1)
        pot = _potential(goal_xyz[2] - graph.xyz[:, 2], cfg)
        np.maximum(H[:n], np.maximum(eucl * c_sh + pot, 0.0), out=H[:n])
    if xyz_override:
        for u, p in xyz_override.items():
            H[u] = _h_scalar(np.asarray(p, np.float64))
    # ALT yalniz gercek bir graph goal'u icin tanimlidir. Sanal endpoint goal
    # kullanildiginda caller landmark_alt gecirmemelidir; aksi halde dinamik
    # attach edge'leri hesaba katmayan bir tabloyla admissibility bozulabilir.
    if landmark_alt is not None:
        if goal_id >= n:
            raise ValueError("ALT sanal goal node ile kullanilamaz")
        alt_h = landmark_alt.heuristic_to(goal_id)
        if len(alt_h) != n:
            raise ValueError("ALT tablo node sayisi graph ile uyusmuyor")
        np.maximum(H[:n], alt_h, out=H[:n])

    g = np.full(ntot, np.inf)
    parent = np.full(ntot, -1, np.int64)
    closed = np.zeros(ntot, bool)
    g[start_id] = 0.0
    # Tie-break: esit f'te BUYUK g once (ikinci anahtar -g). Siki heuristic
    # duz rotada genis "f-plato"lari uretir; FIFO tie-break platoda genisligine
    # yuzer (push patlamasi), -g ise hedefe dogru deler. Optimallik degismez —
    # yalnizca esit-f dugumlerinin pop sirasi degisir.
    heap: list[tuple[float, float, int, int]] = [(float(H[start_id]), 0.0, 0, start_id)]
    counter = 1
    expanded = 0
    push = heapq.heappush

    while heap:
        f, _, _, u = heapq.heappop(heap)
        if closed[u]:
            continue
        closed[u] = True
        expanded += 1
        if u == goal_id:
            path = [u]
            while parent[u] >= 0:
                u = parent[u]
                path.append(u)
            path.reverse()
            return path, float(g[goal_id]), expanded

        gu = float(g[u])
        # CSR komsulari — vektorize relax (edge pozisyonuyla; zone edge maskesi)
        if u < n:
            s, e = int(graph.indptr[u]), int(graph.indptr[u + 1])
            nbrs = graph.indices[s:e]
            ws = graph.weights[s:e]
            if edge_blocked is not None:
                keep = ~edge_blocked[s:e]
                nbrs, ws = nbrs[keep], ws[keep]
            mask = ~closed[nbrs]
            if blocked is not None:
                mask &= ~blocked[nbrs]
            if blocked_edges:
                mask &= np.fromiter(
                    ((u, int(v)) not in blocked_edges for v in nbrs),
                    bool, count=len(nbrs),
                )
            # Store agirliklari float32 tutulur; ancak 100+ MJ'lik uzun rota
            # maliyetlerinde `float32 + Python float` NumPy'nin scalar kuralıyla
            # yeniden float32'ye daraliyordu (tekil edge-toplami ile A* sonucu
            # arasinda onlarca joule fark). Relax toplamini float64'te yap:
            # rota sirasi korunur, raporlanan maliyet edge maliyetlerinin gercek
            # toplami olur ve tile-native cekirdekle birebir eslesir.
            ng = np.add(ws, gu, dtype=np.float64)
            better = mask & (ng < g[nbrs] - 1e-12)
            if better.any():
                vs, ngs = nbrs[better], ng[better]
                g[vs] = ngs
                parent[vs] = u
                fs = ngs + H[vs]
                for v, fv, gv in zip(vs.tolist(), fs.tolist(), ngs.tolist()):
                    push(heap, (fv, -gv, counter, v))
                    counter += 1

        # dinamik komsular (start/goal edge'leri — kisa liste, Python yeterli)
        for v, w in extra_edges.get(u, ()):
            if closed[v]:
                continue
            if blocked is not None and v < n and blocked[v]:
                continue
            if blocked_edges and (u, v) in blocked_edges:
                continue
            ngv = gu + w
            if ngv < g[v] - 1e-12:
                g[v] = ngv
                parent[v] = u
                push(heap, (ngv + float(H[v]), -ngv, counter, v))
                counter += 1

    raise NoPathError(f"A* hedefe ulasamadi (expanded={expanded})")
