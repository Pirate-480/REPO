import math
import numpy as np
import rasterio
from pyproj import CRS, Transformer

class TerrainMap3D:
    def __init__(self, tiff_path, clearance_margin=5.0, gamma_max_deg=20.0):
        self.tiff_path = tiff_path
        self.clearance_margin = clearance_margin
        self.gamma_max = math.radians(gamma_max_deg)
        self._load_terrain()

    def _load_terrain(self):
        with rasterio.open(self.tiff_path) as src:
            self.z_matrix = np.copy(src.read(1)).astype(float)
            self.transform = src.transform
            self.crs = src.crs
            self.width = src.width
            self.height = src.height
            self.bounds = src.bounds
            
        print(f"[Arazi Yüklendi] Çözünürlük: {self.width}x{self.height}")
        
        if self.crs.is_geographic:
            print("-> Coğrafi koordinat sistemi algılandı (Derece). UTM Projeksiyonuna dönüştürülüyor...")
            lon_center = (self.bounds.left + self.bounds.right) / 2.0
            utm_zone = int((lon_center + 180) / 6) + 1
            
            self.src_crs = CRS.from_user_input(self.crs)
            self.dst_crs = CRS.from_string(f"+proj=utm +zone={utm_zone} +ellps=WGS84 +datum=WGS84 +units=m +no_defs")
            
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
            self.transformer = None

        # =================================================================
        # YENİ: DAĞLARI YATAYDA (HORIZONTAL) ŞİŞİRME (OBSTACLE INFLATION)
        # =================================================================
        from scipy.ndimage import maximum_filter

        # İHA'nın dağ yamaçlarına yatayda en fazla kaç METRE yaklaşabileceğini seçin
        # İhtiyacınıza göre bu değeri (örn: 30.0, 50.0, 70.0) değiştirebilirsiniz.
        horizontal_safety_distance = 50.0  
        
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
            return dz <= 1e-6
        gamma = math.atan2(dz, horizontal_dist)
        return abs(gamma) <= self.gamma_max

    def line_of_sight_3d(self, c1, c2):
        p1 = np.array(c1)
        p2 = np.array(c2)
        dist = np.linalg.norm(p2 - p1)
        if dist < 1e-3:
            return True
            
        step_size = 5.0 
        steps = max(1, int(dist / step_size))
        for i in range(steps + 1):
            t = i / steps
            current_pt = p1 + t * (p2 - p1)
            if self.is_colliding(current_pt[0], current_pt[1], current_pt[2]):
                return False
        return True