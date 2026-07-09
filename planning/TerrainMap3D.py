import math
import json
import numpy as np
import rasterio
from rasterio.features import rasterize
from rasterio.transform import from_origin
from pyproj import CRS, Transformer

class TerrainMap3D:
    def __init__(self, tiff_path, clearance_margin=5.0, gamma_max_deg=20.0,
                 horizontal_safety_distance=50.0, restricted_geojson_path=None,
                 restricted_area_height=None):
        self.tiff_path = tiff_path
        self.clearance_margin = clearance_margin
        self.gamma_max = math.radians(gamma_max_deg)
        self.horizontal_safety_distance = horizontal_safety_distance
        self.restricted_geojson_path = restricted_geojson_path
        self.restricted_area_height = restricted_area_height
        self._has_restricted_obstacles = False
        # Opsiyonel: disaridan set edilebilir "guvenli seyir tavani". Set edilirse,
        # line_of_sight_3d, iki nokta da bu tavanin ustundeyse zemin taramasini
        # tamamen atlar (daglarin en yuksegi + clearance'in ustunde carpisma
        # geometrik olarak imkansizdir). None ise bu kisayol devre disidir.
        self.safe_cruise_ceiling = None
        # Opsiyonel: sabit MSL (deniz seviyesinden) irtifa tavani. Set edilirse,
        # bu deger, zeminden bagimsiz SERT bir ust sinir olarak is_colliding ve
        # line_of_sight_3d icinde uygulanir -- yani "tavani asmak" da tam
        # "zemine carpmak" gibi bir carpisma sayilir. None ise tavan yoktur
        # (eski davranis: sadece zemin/clearance kontrolu).
        self.altitude_ceiling = None
        self._load_terrain()

    def _load_terrain(self):
        with rasterio.open(self.tiff_path) as src:
            self.z_matrix = np.copy(src.read(1)).astype(float)
            self.raw_z_matrix = np.copy(self.z_matrix)
            self.transform = src.transform
            self.crs = src.crs
            self.width = src.width
            self.height = src.height
            self.bounds = src.bounds
            
        print(f"[Arazi Yüklendi] Çözünürlük: {self.width}x{self.height}")
        
        if self.crs.is_geographic:
            print("-> Coğrafi koordinat sistemi algılandı (Derece). UTM Projeksiyonuna dönüştürülüyor...")
            lon_center = (self.bounds.left + self.bounds.right) / 2.0
            lat_center = (self.bounds.bottom + self.bounds.top) / 2.0
            utm_zone = int((lon_center + 180) / 6) + 1
            
            self.src_crs = CRS.from_user_input(self.crs)
            epsg = (32600 if lat_center >= 0 else 32700) + utm_zone
            self.dst_crs = CRS.from_epsg(epsg)
            
            self.transformer = Transformer.from_crs(self.src_crs, self.dst_crs, always_xy=True)
            self.utm_left, self.utm_bottom = self.transformer.transform(self.bounds.left, self.bounds.bottom)
            self.utm_right, self.utm_top = self.transformer.transform(self.bounds.right, self.bounds.top)
            
            self.res_x = abs(self.utm_right - self.utm_left) / self.width
            self.res_y = abs(self.utm_top - self.utm_bottom) / self.height
        else:
            print("-> Harita zaten metrik/iz düşürülmüş (Projected) yapıda.")
            self.utm_left, self.utm_bottom = self.bounds.left, self.bounds.bottom
            self.utm_right, self.utm_top = self.bounds.right, self.bounds.top
            self.res_x = src.res[0]
            self.res_y = src.res[1]
            self.src_crs = CRS.from_user_input(self.crs)
            self.dst_crs = CRS.from_user_input(self.crs)
            self.transformer = None

        # =================================================================
        # YENİ: DAĞLARI YATAYDA (HORIZONTAL) ŞİŞİRME (OBSTACLE INFLATION)
        # =================================================================
        from scipy.ndimage import maximum_filter

        # İHA'nın dağ yamaçlarına yatayda en fazla kaç METRE yaklaşabileceğini seçin
        # İhtiyacınıza göre bu değeri (örn: 30.0, 50.0, 70.0) değiştirebilirsiniz.
        horizontal_safety_distance = self.horizontal_safety_distance
        
        # Seçilen mesafenin haritada kaç piksele denk geldiğini hesaplıyoruz
        pixel_radius = int(np.ceil(horizontal_safety_distance / self.res_x))
        
        if pixel_radius > 0:
            print(f"-> Dağlar yatayda {horizontal_safety_distance} metre ({pixel_radius} piksel) şişiriliyor...")
            
            # Şişirmenin her yöne eşit (dairesel) olması için maske matrisi (footprint) üretiyoruz
            y, x = np.ogrid[-pixel_radius:pixel_radius+1, -pixel_radius:pixel_radius+1]
            mask = x**2 + y**2 <= pixel_radius**2
            
            # Maksimum filtresi uygulayarak arazi matrisini sanal olarak genişletiyoruz
            self.z_matrix = maximum_filter(self.z_matrix, footprint=mask)
            print("-> Şişirme işlemi başarıyla tamamlandı.")

        self._apply_restricted_geojson()

    def _geojson_crs(self, data):
        crs_info = data.get("crs")
        if isinstance(crs_info, dict):
            name = crs_info.get("properties", {}).get("name")
            if name:
                return CRS.from_user_input(name)
        return CRS.from_epsg(4326)

    def _transform_geometry_coords(self, geom, transformer):
        def tx(coord):
            x, y = transformer.transform(coord[0], coord[1])
            return [x, y, *coord[2:]] if len(coord) > 2 else [x, y]

        def tx_ring(ring):
            return [tx(coord) for coord in ring]

        gtype = geom.get("type")
        coords = geom.get("coordinates")
        if gtype == "Polygon":
            new_coords = [tx_ring(ring) for ring in coords]
        elif gtype == "MultiPolygon":
            new_coords = [[tx_ring(ring) for ring in polygon] for polygon in coords]
        else:
            return geom

        out = dict(geom)
        out["coordinates"] = new_coords
        return out

    def _iter_geojson_geometries(self, data):
        gtype = data.get("type")
        if gtype == "FeatureCollection":
            for feature in data.get("features", []):
                geom = feature.get("geometry")
                if geom:
                    yield geom
        elif gtype == "Feature":
            geom = data.get("geometry")
            if geom:
                yield geom
        elif gtype:
            yield data

    def _apply_restricted_geojson(self):
        if not self.restricted_geojson_path:
            return

        try:
            with open(self.restricted_geojson_path, "r", encoding="utf-8") as f:
                data = json.load(f)
        except FileNotFoundError:
            print(f"!!! UYARI: Restricted GeoJSON bulunamadi: {self.restricted_geojson_path}")
            return

        source_crs = self._geojson_crs(data)
        transformer = Transformer.from_crs(source_crs, self.dst_crs, always_xy=True)
        geoms = []
        for geom in self._iter_geojson_geometries(data):
            if geom.get("type") not in {"Polygon", "MultiPolygon"}:
                continue
            geoms.append(self._transform_geometry_coords(geom, transformer))

        if not geoms:
            print(f"!!! UYARI: Restricted GeoJSON icinde Polygon/MultiPolygon bulunamadi: {self.restricted_geojson_path}")
            return

        metric_transform = from_origin(self.utm_left, self.utm_top, self.res_x, self.res_y)
        mask = rasterize(
            [(geom, 1) for geom in geoms],
            out_shape=(self.height, self.width),
            transform=metric_transform,
            fill=0,
            dtype=np.uint8,
            all_touched=True,
        ).astype(bool)

        if not np.any(mask):
            print(f"!!! UYARI: Restricted GeoJSON harita grid'i ile kesismedi: {self.restricted_geojson_path}")
            return

        if self.restricted_area_height is None:
            finite = self.z_matrix[np.isfinite(self.z_matrix)]
            base_height = float(np.nanmax(finite)) if finite.size else 0.0
            restricted_height = base_height + self.clearance_margin + 100.0
        else:
            restricted_height = float(self.restricted_area_height)

        self.z_matrix[mask] = restricted_height
        self._has_restricted_obstacles = True
        print(f"-> Restricted GeoJSON uygulandi: {int(np.count_nonzero(mask))} hucre sanal engel yapildi.")

    def get_height(self, x, y):
        if not (self.utm_left <= x <= self.utm_right and self.utm_bottom <= y <= self.utm_top):
            return float('inf')
        col = int((x - self.utm_left) / self.res_x)
        row = int((self.utm_top - y) / self.res_y)
        col = max(0, min(col, self.width - 1))
        row = max(0, min(row, self.height - 1))
        val = self.z_matrix[row, col]
        return 0.0 if math.isnan(val) else val

    def is_colliding(self, x, y, z):
        # SERT TAVAN: irtifa MSL tavanini asiyorsa, zemine bakmadan direkt
        # "carpisma" say. Bu sayede is_colliding'i kullanan HER YER (PRM
        # ornekleme, fillet-arc collision_check_fn, validate_path_against_terrain,
        # vs.) otomatik olarak tavani da hesaba katar -- ayrica kod yazmaya
        # gerek kalmaz.
        if self.altitude_ceiling is not None and z > self.altitude_ceiling:
            return True
        terrain_z = self.get_height(x, y)
        if terrain_z == float('inf') or z <= (terrain_z + self.clearance_margin):
            return True
        return False

    def check_climb_rate(self, node_start, node_end):
        dx = node_end[0] - node_start[0]
        dy = node_end[1] - node_start[1]
        dz = node_end[2] - node_start[2]
        horizontal_dist = math.hypot(dx, dy)
        if horizontal_dist < 1e-6:
            return abs(dz) <= 1e-6
        gamma = math.atan2(dz, horizontal_dist)
        return abs(gamma) <= self.gamma_max

    def line_of_sight_3d(self, c1, c2, step_size=None):
        """
        Vektorize edilmis versiyon. Eskiden bu fonksiyon Python for-loop icinde
        her 5m'de bir is_colliding() cagiriyordu -- yani her aday cift icin
        onlarca/yuzlerce ayri Python seviyeli cagri. Bu, PRM/shortcut asamalarinda
        O(n^2) aday taramasinin ici oldugu icin ana performans darbogaziydi.
        Simdi tum ornekleme noktalari tek bir numpy islemiyle uretilip zemine
        tek seferde indeksleniyor (10-50x hizlanma beklenir).
        """
        p1 = np.asarray(c1, dtype=float)
        p2 = np.asarray(c2, dtype=float)
        dist = np.linalg.norm(p2 - p1)
        if dist < 1e-3:
            return True

        if step_size is None:
            step_size = max(5.0, min(abs(self.res_x), abs(self.res_y)) * 0.5)

        # SERT TAVAN kontrolu: z, iki uc nokta arasinda DOGRUSAL interpole
        # edildigi icin (duz hat varsayimi), ara noktalarin z'si daima iki
        # uc noktanin z'sinden kucuk-esittir (max(z1,z2)). Yani tavan asimini
        # yakalamak icin TUM ornekleme noktalarini taramaya gerek yok --
        # sadece iki uc noktayi kontrol etmek matematiksel olarak yeterli.
        if self.altitude_ceiling is not None:
            if p1[2] > self.altitude_ceiling or p2[2] > self.altitude_ceiling:
                return False

        # Hizli-cikis: iki nokta da bilinen "guvenli seyir tavaninin" ustundeyse,
        # zemine hic bakmadan True donebiliriz (geometrik olarak carpisma imkansiz).
        if (self.safe_cruise_ceiling is not None
                and p1[2] > self.safe_cruise_ceiling
                and p2[2] > self.safe_cruise_ceiling
                and not self._has_restricted_obstacles):
            return True

        steps = max(1, int(dist / step_size))
        t = np.linspace(0.0, 1.0, steps + 1)[:, None]   # (N,1)
        pts = p1 + t * (p2 - p1)                        # (N,3)

        # Harita disina tasan noktalari da "carpisiyor" say (get_height ile ayni davranis)
        out_of_bounds = (
            (pts[:, 0] < self.utm_left) | (pts[:, 0] > self.utm_right) |
            (pts[:, 1] < self.utm_bottom) | (pts[:, 1] > self.utm_top)
        )
        if np.any(out_of_bounds):
            return False

        cols = np.clip(((pts[:, 0] - self.utm_left) / self.res_x).astype(int), 0, self.width - 1)
        rows = np.clip(((self.utm_top - pts[:, 1]) / self.res_y).astype(int), 0, self.height - 1)

        terrain_z = self.z_matrix[rows, cols]
        terrain_z = np.where(np.isnan(terrain_z), 0.0, terrain_z)

        colliding = pts[:, 2] <= (terrain_z + self.clearance_margin)
        return not np.any(colliding)
