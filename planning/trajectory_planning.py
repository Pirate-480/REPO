import numpy as np
import pandas as pd
import os
import json


def _build_fillet_corner(p_prev, p_curr, p_next, R_target, num_points):
    """Tek bir kose icin fillet-arc noktalarini uretir.
    Donus: (corner_points, R_actual) ya da geometri gecersizse (None, None).
    Bu fonksiyon orijinal smooth_trajectory_fillet_arc icindeki tek-kose mantiginin
    disariya cikarilmis, tekrar kullanilabilir halidir (collision-aware retry icin gerekli)."""
    v1 = p_prev - p_curr
    v2 = p_next - p_curr

    d1 = np.linalg.norm(v1)
    d2 = np.linalg.norm(v2)

    if d1 < 1e-3 or d2 < 1e-3:
        return None, None

    u1 = v1 / d1
    u2 = v2 / d2

    dot = np.clip(np.dot(u1, u2), -1.0, 1.0)
    theta = np.arccos(dot)

    if theta > np.pi - 1e-3:
        return None, None

    half_theta = theta / 2.0
    tan_half = np.tan(half_theta)
    if tan_half < 1e-6:
        tangent_len = min(d1, d2) * 0.45
    else:
        tangent_len = R_target / tan_half

    tangent_len = min(tangent_len, d1 * 0.45, d2 * 0.45)
    R_actual = tangent_len * tan_half if tan_half > 1e-6 else R_target

    pt1 = p_curr + u1 * tangent_len
    pt2 = p_curr + u2 * tangent_len

    bisector = u1 + u2
    bisector_norm = np.linalg.norm(bisector)

    if bisector_norm < 1e-6:
        return [pt1.tolist(), p_curr.tolist(), pt2.tolist()], R_actual

    bisector_dir = bisector / bisector_norm

    sin_half = np.sin(half_theta)
    if sin_half < 1e-6:
        return [pt1.tolist(), p_curr.tolist(), pt2.tolist()], R_actual

    dist_to_center = R_actual / sin_half
    center = p_curr + bisector_dir * dist_to_center

    plane_normal = np.cross(u1, u2)
    plane_normal_norm = np.linalg.norm(plane_normal)
    if plane_normal_norm < 1e-6:
        return [pt1.tolist(), p_curr.tolist(), pt2.tolist()], R_actual

    plane_normal = plane_normal / plane_normal_norm

    start_vec = pt1 - center
    e1 = start_vec / np.linalg.norm(start_vec)
    e2 = np.cross(plane_normal, e1)

    end_vec = pt2 - center
    x_end = np.dot(end_vec, e1)
    y_end = np.dot(end_vec, e2)
    end_angle = np.arctan2(y_end, x_end)

    diff = end_angle
    while diff > np.pi:
        diff -= 2 * np.pi
    while diff < -np.pi:
        diff += 2 * np.pi

    corner_points = [pt1.tolist()]
    for t in np.linspace(0.0, 1.0, num_points):
        angle = diff * t
        p_arc = center + R_actual * (np.cos(angle) * e1 + np.sin(angle) * e2)
        corner_points.append(p_arc.tolist())
    corner_points.append(pt2.tolist())

    return corner_points, R_actual


def smooth_trajectory_fillet_arc(waypoints, R_min=20.0, num_points=12,
                                  collision_check_fn=None, climb_check_fn=None,
                                  min_r_ratio=0.05, max_retries=6):
    """
    Waypoint donuslerini, minimum donus yaricapi (R_min) garantili
    dairesel yay (circular arc fillet) ile yumusatir. 3D uyumludur:
    yay, v1-v2 vektorlerinin olusturdugu duzlemde hesaplanir.

    collision_check_fn: opsiyonel, tek bir [x,y,z] noktasi alip True/False (carpisiyor mu)
        donduren fonksiyon (orn. lambda p: terrain_map.is_colliding(p[0], p[1], p[2])).
        Verilirse, uretilen her yay noktasi kontrol edilir. Bir kosede carpisma tespit
        edilirse, o kosenin yaricapi kademeli olarak kuculterek (R_min * min_r_ratio'ya
        kadar) yeniden denenir; hicbir yaricapta guvenli sonuc bulunamazsa, o kosede
        smoothing YAPILMAZ ve orijinal keskin kose (p_curr) korunur.
        Bu olmadan, fillet-arc'in ortadaki noktayi "disariya" ittiren geometrisi
        (ozellikle genis R_min degerlerinde) orijinal yol guvenli olsa bile araziye
        girebilir ve bu hicbir yerde kontrol edilmiyordu.
    climb_check_fn: opsiyonel, iki nokta alip gamma siniri saglaniyor mu diye True/False
        donduren fonksiyon. Fillet'in urettiği cok yakin ara noktalar yerel egimi
        sisirirse, o kosedeki smoothing reddedilir.
    """
    if len(waypoints) < 3:
        return waypoints

    smoothed_path = [waypoints[0]]

    for i in range(1, len(waypoints) - 1):
        p_prev = np.array(waypoints[i - 1], dtype=float)
        p_curr = np.array(waypoints[i], dtype=float)
        p_next = np.array(waypoints[i + 1], dtype=float)

        R_try = R_min
        R_floor = R_min * min_r_ratio
        chosen_points = None

        for attempt in range(max_retries + 1):
            corner_points, R_actual = _build_fillet_corner(p_prev, p_curr, p_next, R_try, num_points)

            if corner_points is None:
                # Gecersiz/dejenere geometri (kolinear vb.) -> koseyi oldugu gibi ekle
                chosen_points = None
                break

            climb_ok = True
            if climb_check_fn is not None:
                climb_ok = all(
                    climb_check_fn(corner_points[k], corner_points[k + 1])
                    for k in range(len(corner_points) - 1)
                )

            if collision_check_fn is None:
                if climb_ok:
                    chosen_points = corner_points
                    break
                R_try = max(R_try * 0.5, R_floor)
                continue

            collided = any(collision_check_fn(p) for p in corner_points)
            if not collided and climb_ok:
                chosen_points = corner_points
                break

            # Carpisma var: yaricapi kucult ve tekrar dene
            R_try = max(R_try * 0.5, R_floor)
            if R_try <= R_floor and attempt == max_retries:
                # Hicbir yaricapta guvenli sonuc yok -> smoothing'i atla, keskin kose kalsin
                chosen_points = None

        if chosen_points is None:
            smoothed_path.append(p_curr.tolist())
        else:
            smoothed_path.extend(chosen_points)

    smoothed_path.append(waypoints[-1])

    filtered_path = [smoothed_path[0]]
    for p in smoothed_path[1:]:
        if np.linalg.norm(np.array(p) - np.array(filtered_path[-1])) > 0.1:
            filtered_path.append(p)

    return filtered_path

def compute_min_turn_radius(V, max_bank_deg, g=9.81):
    """
    Verilen hiz ve maksimum bank acisi icin minimum guvenli donus yaricapini hesaplar.
    """
    phi_rad = np.radians(max_bank_deg)
    R_min = (V ** 2) / (g * np.tan(phi_rad))
    return R_min


import numpy as np
from scipy.interpolate import splprep, splev

def curvature_radius_along_spline(tck, u_fine):
    """
    Spline uzerindeki her nokta icin egrilik yaricapini hesaplar.
    R = (x'^2 + y'^2)^(3/2) / |x'*y'' - y'*x''|
    """
    dx, dy, dz = splev(u_fine, tck, der=1)
    ddx, ddy, ddz = splev(u_fine, tck, der=2)

    # 3D egrilik: |v x a| / |v|^3  (v=hiz vektoru, a=ivme vektoru)
    v = np.stack([dx, dy, dz], axis=1)
    a = np.stack([ddx, ddy, ddz], axis=1)
    cross = np.cross(v, a)
    cross_norm = np.linalg.norm(cross, axis=1)
    v_norm = np.linalg.norm(v, axis=1)

    curvature = np.where(v_norm > 1e-9, cross_norm / (v_norm ** 3 + 1e-12), 0.0)
    radius = np.where(curvature > 1e-12, 1.0 / curvature, np.inf)
    return radius

def _evaluate_bspline_s(pts, k, u_fine, s_val, R_min_required, collision_check_fn=None):
    """Tek bir s degeri icin spline'i kurar ve degerlendirir.
    Donus: (valid, min_radius, colliding_count, tck)
    valid = (min_radius >= R_min_required) AND (collision_check_fn verilmemis
    ya da hicbir spline noktasi carpismiyor)."""
    tck, _ = splprep(pts.T, s=s_val, k=k)
    radii = curvature_radius_along_spline(tck, u_fine)
    min_r = np.min(radii)
    radius_ok = min_r >= R_min_required

    colliding_count = 0
    if collision_check_fn is not None:
        curve_pts = np.array(splev(u_fine, tck)).T
        colliding_count = sum(1 for p in curve_pts if collision_check_fn(p))

    valid = radius_ok and (colliding_count == 0)
    return valid, min_r, colliding_count, tck


def smooth_trajectory_bspline_by_bank(waypoints, V, max_bank_deg, g=9.81,
                                       num_points=300, degree=3,
                                       s_low=0.0, s_high=1e9, tol=1e-2, max_iter=40,
                                       collision_check_fn=None, n_grid=40):
    """
    Verilen hiz (V) ve maksimum bank acisina (max_bank_deg) gore gereken
    minimum donus yaricapini hesaplar, sonra B-spline'in en kucuk egrilik
    yaricapi bu degeri gecmeyecek sekilde en KUCUK 's' degerini bulur.
    (En kucuk s = waypointlere en sadik, ama yine de R_min guvenli.)

    ESKI DAVRANIS (collision_check_fn=None): sadece R_min icin binary search
    (bisection). Bu, s buyudukce min-egrilik-yaricapinin da (genelde) buyudugu
    monoton varsayimina dayanir -- bu varsayim altinda bisection guvenlidir.

    YENI DAVRANIS (collision_check_fn verilirse): artik sadece uyari basmak
    yerine, HEM R_min HEM carpisma-serbestligini AYNI ANDA saglayan en kucuk
    s'i bulmaya calisir. Burada bisection KULLANILMAZ, cunku s buyudukce
    egri waypoint'lerden (ve onlarin gectigi guvenli koridordan) uzaklasabilir;
    yani "carpisma-serbestligi" s'e gore monoton degildir. Bu yuzden s_low..
    s_high araligi n_grid noktada (log-spaced) tek tek denenir; radius_ok AND
    collision_free olan EN KUCUK s (tarama kucukten buyuge oldugu icin ilk
    gecerli aday) secilir. Hicbir aday ikisini birden saglamazsa, en az
    carpisma sayisina (esitlikte en kucuk R_min acigina) sahip aday fallback
    olarak donulur ve acikca uyarilir -- sessizce gecersiz bir sonuc asla
    donmez.
    """
    R_min_required = (V ** 2) / (g * np.tan(np.radians(max_bank_deg)))

    pts = np.array(waypoints, dtype=float)
    dedup = [pts[0]]
    for p in pts[1:]:
        if np.linalg.norm(p - dedup[-1]) > 1e-6:
            dedup.append(p)
    pts = np.array(dedup)
    k = min(degree, len(pts) - 1)

    u_fine = np.linspace(0.0, 1.0, num_points)

    if collision_check_fn is None:
        # --- ESKI DAVRANIS: sadece R_min icin bisection ---
        def min_radius_for_s(s_val):
            tck, _ = splprep(pts.T, s=s_val, k=k)
            radii = curvature_radius_along_spline(tck, u_fine)
            return np.min(radii), tck

        r_at_high, _ = min_radius_for_s(s_high)
        if r_at_high < R_min_required:
            print(f"UYARI: s_high={s_high} ile bile min yaricap {r_at_high:.1f} m, "
                  f"gereken {R_min_required:.1f} m. s_high'i artirin.")

        lo, hi = s_low, s_high
        best_tck = None
        for _ in range(max_iter):
            mid = (lo + hi) / 2.0
            r_mid, tck_mid = min_radius_for_s(mid)
            if r_mid >= R_min_required:
                hi = mid          # yeterince guvenli, daha kucuk s dene (waypointlere daha sadik)
                best_tck = tck_mid
            else:
                lo = mid           # yetersiz, s'i buyutmemiz lazim
            if abs(hi - lo) < tol:
                break

        if best_tck is None:
            _, best_tck = min_radius_for_s(s_high)
            print("UYARI: R_min hicbir s degerinde tam saglanamadi, en yakin sonuc donduruldu.")

        final_s = hi
        achieved_r, _ = min_radius_for_s(final_s)
        print(f"Hesaplanan R_min gereksinimi: {R_min_required:.1f} m")
        print(f"Bulunan s: {final_s:.2f}, elde edilen min egrilik yaricapi: {achieved_r:.1f} m")

    else:
        # --- YENI DAVRANIS: R_min VE carpisma-serbestligini birlikte arayan grid search ---
        if s_low <= 0:
            grid = np.concatenate([[0.0], np.geomspace(max(s_high * 1e-6, 1e-6), s_high, n_grid - 1)])
        else:
            grid = np.geomspace(s_low, s_high, n_grid)

        best_valid = None       # (s, min_r, tck) -- ilk gecerli aday (grid kucukten buyuge tarandigi icin en sadik gecerli)
        best_fallback = None    # (score, s, min_r, coll_count, tck) -- hicbiri gecerli degilse en iyisi

        for s_val in grid:
            valid, min_r, coll_count, tck = _evaluate_bspline_s(
                pts, k, u_fine, s_val, R_min_required, collision_check_fn
            )

            if valid:
                best_valid = (s_val, min_r, tck)
                break

            score = (coll_count, max(0.0, R_min_required - min_r))
            if best_fallback is None or score < best_fallback[0]:
                best_fallback = (score, s_val, min_r, coll_count, tck)

        print(f"Hesaplanan R_min gereksinimi: {R_min_required:.1f} m")

        if best_valid is not None:
            final_s, achieved_r, best_tck = best_valid
            print(f"[OK] Bulunan s: {final_s:.4g}, min egrilik yaricapi: {achieved_r:.1f} m, "
                  f"carpisan nokta sayisi: 0.")
        else:
            _, final_s, achieved_r, coll_count, best_tck = best_fallback
            print(f"UYARI: s_low={s_low}..s_high={s_high} araliginda (n_grid={n_grid} nokta) "
                  f"HEM R_min={R_min_required:.1f} m HEM carpisma-serbestligini AYNI ANDA "
                  f"saglayan bir s bulunamadi. En iyi (yine de GECERSIZ) aday: "
                  f"s={final_s:.4g}, min_r={achieved_r:.1f} m, carpisan nokta sayisi={coll_count}. "
                  f"Oneri: smooth_trajectory_fillet_arc + collision_check_fn deneyin, ya da "
                  f"waypoint yogunlugunu / n_grid degerini artirin.")

    out = splev(u_fine, best_tck)
    smoothed_path = np.array(out).T.tolist()

    filtered_path = [smoothed_path[0]]
    for p in smoothed_path[1:]:
        if np.linalg.norm(np.array(p) - np.array(filtered_path[-1])) > 0.1:
            filtered_path.append(p)

    return filtered_path

def smooth_trajectory_local_blend(waypoints, R_min=20.0, num_points=15):
    """
    Düz yollardaki çizgileri asla bozmaz. Sadece köşelerde, R_min'e göre
    hesaplanan güvenli teğet noktaları arasında lokal yumuşatma yapar.
    Hem düz hat bütünlüğü korunur hem de B-spline gibi yalpalama yapmaz.
    """
    if len(waypoints) < 3:
        return waypoints

    smoothed_path = [waypoints[0]]

    for i in range(1, len(waypoints) - 1):
        p_prev = np.array(waypoints[i - 1], dtype=float)
        p_curr = np.array(waypoints[i], dtype=float)
        p_next = np.array(waypoints[i + 1], dtype=float)

        v1 = p_prev - p_curr
        v2 = p_next - p_curr
        d1 = np.linalg.norm(v1)
        d2 = np.linalg.norm(v2)

        if d1 < 1e-3 or d2 < 1e-3:
            continue

        u1 = v1 / d1
        u2 = v2 / d2

        dot = np.clip(np.dot(u1, u2), -1.0, 1.0)
        theta = np.arccos(dot)

        if theta > np.pi - 1e-3:
            continue

        # R_min'i sağlayacak güvenli teğet mesafesi
        half_theta = theta / 2.0
        tan_half = np.tan(half_theta)
        tangent_len = R_min / tan_half if tan_half > 1e-6 else R_min
        tangent_len = min(tangent_len, d1 * 0.4, d2 * 0.4) # Segmenti aşmasın

        # Teğet başlangıç ve bitiş noktaları (Düz hattın bittiği yerler)
        pt1 = p_curr + u1 * tangent_len
        pt2 = p_curr + u2 * tangent_len

        # Lokal köşeyi oluştur: pt1 -> p_curr -> pt2 arasında Quadratic Bézier
        # Bu lokal eğri düz hatlara kusursuz teğet (C1 sürekli) bağlanır.
        corner_points = []
        for t in np.linspace(0.0, 1.0, num_points):
            # B(t) = (1-t)^2 * pt1 + 2*(1-t)*t * p_curr + t^2 * pt2
            b_point = (1 - t)**2 * pt1 + 2 * (1 - t) * t * p_curr + t**2 * pt2
            corner_points.append(b_point.tolist())

        smoothed_path.extend(corner_points)

    smoothed_path.append(waypoints[-1])

    # Üst üste binen veya çok yakın noktaları temizle
    filtered_path = [smoothed_path[0]]
    for p in smoothed_path[1:]:
        if np.linalg.norm(np.array(p) - np.array(filtered_path[-1])) > 0.2:
            filtered_path.append(p)

    return filtered_path


def main():
    V = 15.0  # m/s
    max_bank = 30.0  # degrees
    with open("saved_paths.json") as f:
        data = json.load(f)
    raw_waypoints = data["IBIT*"]["path"]
    R_min = compute_min_turn_radius(V, max_bank)
    print(f"Minimum donus yaricapi: {R_min:.1f} m")
    smoothed_waypoints = smooth_trajectory_fillet_arc(raw_waypoints, R_min=R_min, num_points=12)
    smoothed_waypoints = np.array(smoothed_waypoints)
    df = pd.DataFrame(smoothed_waypoints, columns=["x", "y", "z"])
    df.to_csv("smoothed_path.csv", index=False)
    os.system("C:/Users/PC_9843/AppData/Local/Programs/Python/Python314/python.exe test2.py")

if __name__ == "__main__":
    main()
