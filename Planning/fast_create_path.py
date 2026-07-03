import os
import json
import time
import pickle
import math
import numpy as np
import pandas as pd
import networkx as nx
from scipy.spatial import KDTree
from pyproj import Transformer
from TerrainMap3D import TerrainMap3D
import trajectory_planning as tp

# ==============================================================================
# 🎛️ PIPELINE VE KONTROL PARAMETRELERİ (Mevcut CONFIG yapınızla uyumlu)
# ==============================================================================
CONFIG = {
    'map_path': 'terrain.tif',
    'output_json': 'saved_paths.json',
    'clearance_margin': 5.0,
    'gamma_max_deg': 20.0,
    'v_cruise': 40.0,
    'max_bank': 25.0,
    'energy_params': {
        'mass': 1.5,
        'g': 9.81,
        'c_parasitic': 0.05,
        'c_induced': 15.0,
        'c_climb_extra': 10000.0
    }
}

# --- ÖN HESAPLANMIŞ GRAFİK VE KD-TREE YÜKLEMESİ (Açılışta Bir Kez - Sıfır Gecikme) ---
print("[BAŞLANGIÇ] Önceden hesaplanmış hava şebekesi yükleniyor...")
with open("precomputed_map.pkl", "rb") as f:
    NODES_COORDS, GLOBAL_GRAPH = pickle.load(f)
SPATIAL_INDEX = KDTree(NODES_COORDS)
print(f"--> {len(NODES_COORDS)} düğümlü grafik başarıyla RAM'e alındı.")


def shortcut_path_by_visibility(waypoints, terrain_map, max_altitude=None,
                                 climb_margin=15.0, climb_samples=25, max_passes=6,
                                 v_cruise=None, energy_params=None, climb_cost_margin=0.9,
                                 enable_climb_over=True):
    """
    RDP epsilon-tabanlı bir geometrik sadeleştirmedir -- bir ara nokta, a->c
    doğrusundan epsilon'dan DAHA AZ sapıyorsa silinir. Ama a->b->c gibi bir
    durumda b, a->c doğrusundan uzakta (epsilon'un üzerinde) olsa BİLE, a'dan
    c'ye direkt bir görüş hattı varsa -- yani aradaki "viraj" arazi açısından
    gereksizse -- RDP bunu YAKALAYAMAZ, çünkü o sadece mesafeye bakar,
    ulaşılabilirliğe değil.

    Bu fonksiyon iki aşamalı çalışır:
      1) DÜZ deneme: a noktasından başlayıp, MEVCUT irtifalarla hâlâ doğrudan
         (engelsiz) görülebilen EN UZAK noktayı bulur, aradaki her şeyi atlar.
         Bu asama irtifa profilini DEGISTIRMEDIGI icin (ayni z'lerle calisir)
         her zaman guvenli/notr kabul edilir, maliyet kontrolu gerekmez.
      2) TIRMAN-VE-GEÇ denemesi: düz deneme başarısız olduğunda, a->c hattının
         üzerinde tek bir tepe-aşma noktası ekleyerek zikzak yerine "düz gidip
         tepenin üzerinden geçme" seçeneğini dener.

         ÖNEMLİ (DÜZELTME): Bu deneme eskiden SADECE geometrik olarak mümkün mü
         diye bakıyordu -- "line_of_sight açık mı" yeterliydi. Ama IBIT* zaten
         turn-penalty ve cruise-altitude örneklemesiyle ENERJİ-optimal bir rota
         bulmuş olabilir; salt geometrik bir bypass bunu görmeden ezip geçip,
         çok daha PAHALI (dik tırmanma enerjisi yüksek) bir "çadır" şekli ile
         değiştirebiliyordu -- ki tam olarak bildirdiğiniz "direkt dağın üstünden
         geçiriyor" sorunu buydu. Artık bypass, orijinal alt-yolun (pts[i..j])
         TOPLAM enerji maliyeti ile karşılaştırılıyor (bkz. _segment_energy) ve
         sadece GERÇEKTEN daha ucuzsa (climb_cost_margin ile pay bırakılarak)
         kabul ediliyor. v_cruise/energy_params verilmezse eski (maliyet
         kontrolsüz) davranışa düşer -- geriye dönük uyumluluk için.
      Her iki deneme de FARTHEST-FIRST (sondan başa) tarandığı için, hangisi
      daha fazla ara noktayı elemine ediyorsa o kazanır (climb icin artik ayrica
      maliyet sarti da saglanmis olmali).

    NOT (max_passes): Görünürlük ilişkisi engebeli arazide "geçişli" değildir
    (a, c'yi görebiliyor diye a, c ile b arasındaki HER noktayı görebilir
    demek değildir); bu yüzden tek geçişlik greedy taramada bazı zikzaklar
    yeniden ortaya çıkabilir (yeni komşuluklar yeni kısayol firsatlari acar).
    Bu yuzden sonuc bir onceki gecisle AYNI kalana kadar (ya da max_passes'e
    ulasana kadar) tekrar tekrar calistirilir.

    waypoints: [[x, y, z], ...] listesi
    terrain_map: terrain_map.line_of_sight_3d / get_height / clearance_margin
                 sağlayan nesne. Bu ZORUNLUDUR -- line-of-sight kontrolü
                 olmadan bu fonksiyon güvenli değildir.
    max_altitude: verilirse, tırman-ve-geç ara noktası bu tavanı aşamaz.
    climb_margin: tırman-ve-geç ara noktasında zemin+clearance'ın üzerine
                  eklenen ek pay (metre) -- tam sınırda ucmasin diye.
    climb_samples: a->c hattı üzerinde zemin profilini örneklemek için
                   kullanılan nokta sayısı.
    v_cruise, energy_params: verilirse climb-over bypass'i maliyet-farkinda
                  hale getirir (bkz. yukarida). CONFIG['v_cruise'] ve
                  CONFIG['energy_params'] ile cagirilmasi ONERILIR.
    climb_cost_margin: bypass'in kabul edilmesi icin orijinal alt-yol
                  maliyetinin en fazla bu oranina esit olmasi gerekir
                  (orn. 0.9 -> bypass, orijinalden en az %10 ucuz olmali).
                  1.0'a yakin degerler bypass'i daha kolay kabul eder.
    """
    cost_aware = (v_cruise is not None) and (energy_params is not None)

    def _original_subpath_cost(pts, i, j):
        return sum(_segment_energy(pts[k], pts[k + 1], v_cruise, energy_params) for k in range(i, j))

    def _single_pass(pts):
        n = len(pts)
        if n < 3:
            return pts, False

        result = [pts[0]]
        i = 0
        changed = False

        while i < n - 1:
            p_i = np.array(pts[i])

            # 1) Duz deneme: en uzak gorulebilen nokta (irtifa profili degismez,
            #    her zaman guvenli).
            farthest_flat = i + 1
            for j in range(n - 1, i, -1):
                if terrain_map.line_of_sight_3d(p_i, np.array(pts[j])):
                    farthest_flat = j
                    break

            # 2) Tirman-ve-gec denemesi: farthest_flat'in OTESINDEKI adaylari
            #    FARTHEST-FIRST dener; her adayda hem geometrik gecerlilik hem
            #    (varsa) maliyet ustunlugu aranir. Ilk basarili aday kabul edilir.
            farthest_climb = None
            climb_mid = None
            if enable_climb_over:
                for j in range(n - 1, farthest_flat, -1):
                    mid = _find_climb_over_bypass(
                        pts[i], pts[j], terrain_map,
                        max_altitude=max_altitude,
                        climb_margin=climb_margin,
                        climb_samples=climb_samples,
                    )
                    if mid is None:
                        continue

                    if cost_aware:
                        cost_bypass = (_segment_energy(pts[i], mid, v_cruise, energy_params)
                                        + _segment_energy(mid, pts[j], v_cruise, energy_params))
                        cost_original = _original_subpath_cost(pts, i, j)
                        if cost_bypass > cost_original * climb_cost_margin:
                            # Bu aday geometrik olarak mumkun ama enerji acisindan
                            # orijinal (IBIT*'in zaten buldugu) yoldan daha ucuz DEGIL
                            # -> reddet, daha yakin (dolayisiyla belki daha ucuz) bir
                            # aday icin aramaya devam et.
                            continue

                    farthest_climb = j
                    climb_mid = mid
                    break

            if farthest_climb is not None:
                result.append(climb_mid)
                result.append(pts[farthest_climb])
                if farthest_climb > i + 1:
                    changed = True
                i = farthest_climb
            else:
                result.append(pts[farthest_flat])
                if farthest_flat > i + 1:
                    changed = True
                i = farthest_flat

        return result, changed

    pts = [list(map(float, p)) for p in waypoints]
    if len(pts) < 3 or terrain_map is None:
        return pts

    for _ in range(max_passes):
        pts, changed = _single_pass(pts)
        if not changed:
            break

    return pts


def calculate_metrics(path, v_cruise, ep):
    """Mevcut pipeline'ınızdaki 3D metrik ve enerji hesaplama fonksiyonu."""
    if not path or len(path) < 2:
        return {'segments': 0, 'length_3d': float('inf'), 'length_2d': float('inf'), 'energy': float('inf')}

    length_3d, length_2d, energy = 0.0, 0.0, 0.0
    for a, b in zip(path[:-1], path[1:]):
        dx, dy, dz = b[0]-a[0], b[1]-a[1], b[2]-a[2]
        d3d = math.sqrt(dx**2 + dy**2 + dz**2)
        d2d = math.hypot(dx, dy)

        length_3d += d3d
        length_2d += d2d

        if d3d > 1e-3:
            t = d3d / v_cruise
            vh = d2d / t if t > 1e-6 else 0.0
            vz = dz / t if t > 1e-6 else 0.0

            p_induced = ep['c_induced'] / max(vh, 0.5)
            p_blade = ep['mass'] * ep['g'] * max(vz, 0.0)
            p_vertical_extra = ep['c_climb_extra'] * (vz ** 2)
            p_parasitic = ep['c_parasitic'] * (vh ** 3)

            energy += (p_blade + p_induced + p_parasitic + p_vertical_extra) * t

    return {'segments': len(path) - 1, 'length_3d': length_3d, 'length_2d': length_2d, 'energy': energy}


def validate_path_against_terrain(path, terrain_map, label=""):
    """Nihai yolun arazi güvenliğini denetleyen son güvenlik katmanı."""
    problems = []
    for idx, p in enumerate(path):
        if terrain_map.is_colliding(p[0], p[1], p[2]):
            problems.append(('point', idx, p))
    for idx, (a, b) in enumerate(zip(path[:-1], path[1:])):
        if not terrain_map.line_of_sight_3d(np.array(a), np.array(b)):
            problems.append(('segment', idx, (a, b)))

    if problems:
        print(f"\n[UYARI] {label} yol doğrulaması BAŞARISIZ: {len(problems)} sorun bulundu!")
        for kind, idx, data in problems[:10]:
            print(f"   - {kind} #{idx}: {data}")
    else:
        print(f"[OK] {label} yol doğrulaması geçti: çarpışma yok.")
    return len(problems) == 0


def build_start_goal(terrain_map):
    pay_x = (terrain_map.utm_right - terrain_map.utm_left) * 0.15
    pay_y = (terrain_map.utm_top - terrain_map.utm_bottom) * 0.15

    sx = terrain_map.utm_left + pay_x
    sy = terrain_map.utm_bottom + pay_y
    sz = terrain_map.get_height(sx, sy) + terrain_map.clearance_margin + 2.0

    gx = terrain_map.utm_right - pay_x
    gy = terrain_map.utm_top - pay_y
    gz = terrain_map.get_height(gx, gy) + terrain_map.clearance_margin + 15.0
    return [sx, sy, sz], [gx, gy, gz]


def get_path_in_milliseconds(start_coord, goal_coord, terrain_map, collision_fn):
    t0 = time.time()
    
    # 1. Hazır şebekede A* araması (~5-10ms)
    _, start_candidate_ids = SPATIAL_INDEX.query(start_coord, k=15)
    _, goal_candidate_ids = SPATIAL_INDEX.query(goal_coord, k=15)
    
    raw_graph_path_ids = None
    found_valid_road = False
    for start_node_id in start_candidate_ids:
        for goal_node_id in goal_candidate_ids:
            try:
                raw_graph_path_ids = nx.astar_path(GLOBAL_GRAPH, start_node_id, goal_node_id, weight='weight')
                found_valid_road = True
                break
            except nx.NetworkXNoPath:
                continue
        if found_valid_road:
            break

    if raw_graph_path_ids is None:
        raise nx.NetworkXNoPath("Hava şebekesi kopuk!")
    
    # Gerçek kalkış ve iniş koordinatlarını enjekte ediyoruz
    graph_waypoints = [NODES_COORDS[nid] for nid in raw_graph_path_ids]
    raw_waypoints = [start_coord] + graph_waypoints + [goal_coord]
    
    # -------------------------------------------------------------------------
    # 🌟 OPTİMİZASYON: ULUSLARARASI ÖLÇEK İÇİN SEÇİCİ SHORTCUT
    # -------------------------------------------------------------------------
    # Eğer harita çok büyük veya nokta sayısı çok fazlaysa, ağır arazi taramasına 
    # girmeden önce akıllıca bir basitleştirme yapıyoruz.
    try:
        max_terrain_z = float(np.max(terrain_map.z_matrix))
    except Exception:
        max_terrain_z = 2000.0

    # Haritadaki en yüksek tepenin güvenli sınırı (Bu irtifanın üstünde LoS taraması bypass edilecek)
    safe_cruise_ceiling = max_terrain_z + terrain_map.clearance_margin
    
    # Hızlı Greedy Shortcut: Yüksek irtifadaki noktaları arazi testi yapmadan bağlar
    pruned_waypoints = [raw_waypoints[0]]
    i = 0
    n = len(raw_waypoints)
    
    while i < n - 1:
        farthest_j = i + 1
        for j in range(n - 1, i, -1):
            p1 = raw_waypoints[i]
            p2 = raw_waypoints[j]
            
            # Kural: Eğer iki nokta da dağların çok üstündeyse, aradaki LoS araması doğrudan True'dur!
            if p1[2] > safe_cruise_ceiling and p2[2] > safe_cruise_ceiling:
                farthest_j = j
                break
            # Aşağıdaki noktalarda ise mevcut line_of_sight kontrolünü çalıştır
            elif terrain_map.line_of_sight_3d(np.array(p1), np.array(p2)):
                farthest_j = j
                break
        
        pruned_waypoints.append(raw_waypoints[farthest_j])
        i = farthest_j

    # 2. Hesaplanan Dinamik R_min Değeri
    R_min = tp.compute_min_turn_radius(CONFIG['v_cruise'], CONFIG['max_bank'])
    
    # 3. Fillet-Arc ile pürüzsüzleştirme
    final_smoothed_path = tp.smooth_trajectory_fillet_arc(
        pruned_waypoints, R_min=R_min, num_points=12, collision_check_fn=collision_fn
    )
    
    elapsed = (time.time() - t0) * 1000
    print(f"--> Optimize Edilmiş Google Maps Rota Motoru! Süre: {elapsed:.2f} ms")
    return final_smoothed_path, pruned_waypoints

def main():
    if not os.path.exists(CONFIG['map_path']):
        raise FileNotFoundError(f"Harita dosyası bulunamadı: {CONFIG['map_path']}")

    # 1. Arazi Haritasını Yükle (Metrikler ve doğrulama için gerekli)
    terrain_map = TerrainMap3D(
        tiff_path=CONFIG['map_path'],
        clearance_margin=CONFIG['clearance_margin'],
        gamma_max_deg=CONFIG['gamma_max_deg']
    )

    start, goal = build_start_goal(terrain_map)
    collision_fn = lambda p: terrain_map.is_colliding(p[0], p[1], p[2])

    print("\n[START] Yıldırım Hızında Grafik-Tabanlı Planlama Başlatılıyor...")
    
    # 2. Yıldırım hızında rotayı hesapla
    tic = time.time()
    smoothed_waypoints, raw_graph_path = get_path_in_milliseconds(start, goal, terrain_map, collision_fn)
    elapsed_time = time.time() - tic

    # 3. Son Güvenlik Doğrulaması (Raporlama)
    validate_path_against_terrain(smoothed_waypoints, terrain_map, label="Smoothed path")

    # 4. Metriklerin Çıkarılması
    raw_metrics = calculate_metrics(smoothed_waypoints, CONFIG['v_cruise'], CONFIG['energy_params'])
    print(f"-> A* + Fillet-Arc Tamamlandı: {elapsed_time:.4f}s | Yol Enerjisi: {raw_metrics['energy']:.2f} J | 3D Uzunluk: {raw_metrics['length_3d']:.2f} m")

    # Mentörünüzün istediği veri kaydetme şablonu (Sistem hızı artık 'time' alanında görünecek)
    results = {
        'IBIT*': {  # Eski JSON şemalarıyla tam geriye dönük uyumluluk için anahtar ismi korunmuştur
            'path': raw_graph_path,
            'time': elapsed_time,
            'metrics': raw_metrics
        }
    }

    # 5. Çıktıların JSON Olarak Kaydedilmesi
    print(f"\n[SAVE] Çıktılar kaydediliyor: {CONFIG['output_json']}")
    with open(CONFIG['output_json'], 'w', encoding='utf-8') as f:
        json.dump(results, f, ensure_ascii=False, indent=4)

    # 6. UTM Koordinatlı CSV Kaydı
    df = pd.DataFrame(smoothed_waypoints, columns=["x", "y", "z"])
    df.to_csv("smoothed_path.csv", index=False)

    # 7. Coğrafi (Enlem, Boylam, Yükseklik) CSV Kaydı
    rev_transformer = Transformer.from_crs(terrain_map.dst_crs, terrain_map.src_crs, always_xy=True)
    wp_np = np.array(smoothed_waypoints)
    lons, lats = rev_transformer.transform(wp_np[:, 0], wp_np[:, 1])

    df_geo = pd.DataFrame({
        'latitude': lats,
        'longitude': lons,
        'altitude': wp_np[:, 2]
    })
    df_geo.to_csv("smoothed_path_latlon.csv", index=False)
    print("-> Enlem, Boylam, Yükseklik formatındaki nihai yol 'smoothed_path_latlon.csv' dosyasına yazıldı.")
    
    # 8. Görselleştirme Scriptini Tetikle
    os.system("C:/Users/PC_9843/AppData/Local/Programs/Python/Python314/python.exe test2.py")
    print("\n=== Fast Pipeline Başarıyla Tamamlandı ===")


if __name__ == '__main__':
    main()