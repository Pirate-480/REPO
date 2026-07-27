"""Sürü formasyon geometrisi — İHA'ların lidere göre yerel (x_sağ, y_ileri,
z_aşağı) offsetlerini üreten fonksiyonlar ve bunları rota yönüne çeviren
yardımcılar.

`main.py#SwarmEngine` ve `skypath_adapter.py` (formasyonun yatay tampon
olarak yasak bölgelere eklenmesi, arazi/zone sweep doğrulaması için) bu
modülü ORTAK kullanır — offset üretimi tek bir yerde tanımlıdır. Her
formasyon fonksiyonu ``(N, d) -> [(x, y, z), ...]`` imzasındadır: N uçak
sayısı, d formasyona özgü temel aralık (metre); dönen liste N adet yerel
offset içerir (bkz. `rotate_offset`'in bunları global koordinata çevirmesi,
`formation_envelope`'ın da güvenlik zarfı ölçülerini türetmesi).
"""
import math

def right_echelon(N, d):
    """Sağ eşkiya (echelon) — her araç bir öncekinin sağ-gerisinde art arda
    dizilir (çapraz bir hat)."""
    # Her araç bir öncekinin sağ-gerisinde
    return [(i*d, -i*d, 0.0) for i in range(N)]

def line(N, d):
    """Tek hat — tüm araçlar lider ekseninde art arda (kalkış/iniş ve
    terminal yaklaşım formasyonu olarak da kullanılır, bkz. SwarmEngine)."""
    # Arka arkaya tek hat
    return [(0.0, -i*d, 0.0) for i in range(N)]

def v_formation(N, d):
    """Klasik V formasyonu — lider en önde/merkezde, kalan uçaklar sırayla
    sağa/sola açılan çiftler halinde geriye doğru dizilir."""
    # Lider merkezde, çiftler sağa, tekler sola açılır
    offsets = [(0.0, 0.0, 0.0)]
    for i in range(1, N):
        side = 1 if i % 2 == 0 else -1
        row = math.ceil(i / 2)
        offsets.append((side * row * d, -row * d, 0.0))
    return offsets

def wall(N, d):
    """Duvar (WALL) — tüm araçlar lider ekseninde yan yana, tek geniş bir
    sırada (merkez ortalanmış) dizilir."""
    # Yan yana geniş tek sıra
    offsets = []
    center_idx = (N - 1) / 2.0
    for i in range(N):
        offsets.append(((i - center_idx) * d, 0.0, 0.0))
    return offsets

def turan(N, d):
    """Hilal (TURAN) — 1 öncü uçak en önde, kalan uçaklar onun gerisinde
    ±60° açılan bir yay (hilal) üzerinde dizilir."""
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
    """Formasyonun (merkezlenmemiş, ham) offsetlerinden lidere göre en uzak
    yatay mesafe — basit bir sınırlayıcı yarıçap tahmini."""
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
    """Lidere göre yerel bir formasyon offsetini (x_sağ, y_ileri, z_aşağı),
    liderin o anki yaw'ına (matematik açısı, atan2 kuralı) göre global
    (UTM/metrik) x/y offsetine döndürür — her tick liderin yönü değiştikçe
    yeniden çağrılır (bkz. `SwarmEngine.update`/`set_formation`), böylece
    formasyon şekli lider dönerken de korunur."""
    # offset formati: (x_local_sag, y_local_ileri, z_local_asagi)
    x_local, y_local, z_local = offset
    
    # yaw = 0 iken İHA Global +X'e bakıyor demektir.
    # Bu yüzden Local +Y (ileri) -> Global +X'e,
    # Local +X (sağ) -> Global -Y'ye (sağ el kuralı gereği) hizalanmalıdır.
    
    x_rot = y_local * math.cos(yaw) + x_local * math.sin(yaw)
    y_rot = y_local * math.sin(yaw) - x_local * math.cos(yaw)
    
    return x_rot, y_rot, z_local
