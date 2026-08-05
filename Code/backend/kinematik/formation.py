import math

def right_echelon(N, d):
    # Her araç bir öncekinin sağ-gerisinde
    return [(i*d, -i*d, 0.0) for i in range(N)]

def line(N, d):
    # Arka arkaya tek hat
    return [(0.0, -i*d, 0.0) for i in range(N)]

def v_formation(N, d):
    # Lider merkezde, çiftler sağa, tekler sola açılır
    offsets = [(0.0, 0.0, 0.0)]
    for i in range(1, N):
        side = 1 if i % 2 == 0 else -1
        row = math.ceil(i / 2)
        offsets.append((side * row * d, -row * d, 0.0))
    return offsets

def wall(N, d):
    # Yan yana geniş tek sıra
    offsets = []
    center_idx = (N - 1) / 2.0
    for i in range(N):
        offsets.append(((i - center_idx) * d, 0.0, 0.0))
    return offsets

def turan(N, d):
    # 1 öncü, kalanlar arkada hilal şeklinde
    if N == 1: return [(0.0, 0.0, 0.0)]
    offsets = [(0.0, d, 0.0)] # Lider önde
    
    arc_uavs = N - 1
    if arc_uavs == 1:
        offsets.append((0.0, -d, 0.0))
        return offsets
        
    R = d * arc_uavs * 0.4 # Araç sayısına göre dinamik yarıçap
    start_angle = -math.radians(60)
    end_angle = math.radians(60)
    angle_step = (end_angle - start_angle) / (arc_uavs - 1)
    
    for i in range(arc_uavs):
        theta = start_angle + i * angle_step
        # Ön/arka mesafesini ayarlamak için hilal denklemi
        offsets.append((R * math.sin(theta), -R * math.cos(theta) + R, 0.0))
    return offsets

FORMATIONS = {
    "RIGHT_ECHELON": right_echelon,
    "LINE": line,
    "V": v_formation,
    "WALL": wall,
    "TURAN": turan
}

def formation_bounding_radius(formation_name, N, d):
    offsets = FORMATIONS[formation_name](N, d)
    return max(math.hypot(x, y) for x, y, z in offsets)

def formation_envelope(formation_name, N, d):
    """Formasyonun rota-yonlu emniyet zarfini dondur.

    ``x`` rota ekseninin sag/solu, ``y`` ise ileri/geri eksenidir. Ofsetler
    once geometrik merkeze alinir. Dar koridor karari icin kritik olcu
    ``lateral_radius_m``dir: LINE ayni N'de V veya WALL'in gecemedigi bir
    koridordan gecebilir. ``turn_radius_m`` tum ofsetlerin merkezden en uzak
    mesafesidir; donus zarfi icin saklanir.
    """
    offsets = FORMATIONS[formation_name](N, d)
    if not offsets:
        raise ValueError("Formasyon en az bir UAV icermeli.")
    center_x = sum(x for x, _, _ in offsets) / len(offsets)
    center_y = sum(y for _, y, _ in offsets) / len(offsets)
    centered = [(x - center_x, y - center_y) for x, y, _ in offsets]
    return {
        "lateral_radius_m": max(abs(x) for x, _ in centered),
        "longitudinal_radius_m": max(abs(y) for _, y in centered),
        "turn_radius_m": max(math.hypot(x, y) for x, y in centered),
        # Canli split mission'larda rota merkezi formasyon merkezi oldugunda
        # kullanilir.
        "centered_offsets_m": [(x, y, z) for (x, y), (_, _, z) in zip(centered, offsets)],
        # Normal ilk mission'da rota lideri referans alir; bu alanlar o gercek
        # slot konumlariyla sweep denetimi yapmak icindir.
        "leader_lateral_radius_m": max(abs(x) for x, _, _ in offsets),
        "leader_turn_radius_m": max(math.hypot(x, y) for x, y, _ in offsets),
        "leader_offsets_m": offsets,
    }

def rotate_offset(offset, yaw):
    # offset formati: (x_local_sag, y_local_ileri, z_local_asagi)
    x_local, y_local, z_local = offset
    
    # yaw = 0 iken İHA Global +X'e bakıyor demektir.
    # Bu yüzden Local +Y (ileri) -> Global +X'e,
    # Local +X (sağ) -> Global -Y'ye (sağ el kuralı gereği) hizalanmalıdır.
    
    x_rot = y_local * math.cos(yaw) + x_local * math.sin(yaw)
    y_rot = y_local * math.sin(yaw) - x_local * math.cos(yaw)
    
    return x_rot, y_rot, z_local