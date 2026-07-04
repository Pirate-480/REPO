import os
import pickle
import numpy as np
import networkx as nx
import random
from scipy.spatial import KDTree
from TerrainMap3D import TerrainMap3D
from ibitstar import IBITStar3D

def main():
    print("[1/4] Arazi haritası yükleniyor...")
    terrain_map = TerrainMap3D(
        tiff_path='terrain.tif', 
        clearance_margin=5.0,
        gamma_max_deg=20.0
    )

    try:
        min_terrain_z = float(np.min(terrain_map.z_matrix))
        max_terrain_z = float(np.max(terrain_map.z_matrix))
    except Exception:
        min_terrain_z = 0.0
        max_terrain_z = 1500.0

    print(f"--> Harita Analiz Edildi: En alçak zemin: {min_terrain_z:.1f}m, En yüksek tepe: {max_terrain_z:.1f}m")

    print("[2/4] Gökyüzünde serbest açılı akıllı uçuş düğümleri (PRM) üretiliyor...")
    nodes = []
    
    # Nokta sayısını 10.000 yapalım ki ağ daha sıkı ve güvenli örülsün
    num_samples = 10000 
    random.seed(42) 
    
    attempts = 0
    while len(nodes) < num_samples and attempts < num_samples * 8:
        attempts += 1
        x = random.uniform(terrain_map.utm_left, terrain_map.utm_right)
        y = random.uniform(terrain_map.utm_bottom, terrain_map.utm_top)
        
        h = terrain_map.get_height(x, y)
        if h is None or np.isnan(h) or np.isinf(h):
            h = min_terrain_z
            
        z_floor = h + terrain_map.clearance_margin + 5.0
        z_ceil = max_terrain_z + 300.0
        
        if z_floor < z_ceil:
            z = random.uniform(z_floor, z_ceil)
            if not terrain_map.is_colliding(x, y, z):
                nodes.append([float(x), float(y), float(z)])

    print(f"--> Her yöne serbest açılı {len(nodes)} adet güvenli uçuş noktası üretildi.")

    print("[3/4] Noktalar arası engelsiz hava koridorları (3D Edges) örülüyor...")
    spatial_index = KDTree(nodes)
    G = nx.Graph()

    dummy_planner = IBITStar3D(
        start=[0,0,0], goal=[1,1,1], terrain_map=terrain_map, randArea=[0,1],
        energy_params={
            'mass': 1.5, 'g': 9.81, 'c_parasitic': 0.05, 'c_induced': 15.0, 
            'c_climb_extra': 100.0  # Tırmanma maliyeti makul seviyede
        }
    )

    # Bağlantı yarıçapı: 4000 metre (4 km). 
    # Bir nokta 4 km çapındaki tüm komşularıyla bağ kurmaya çalışacak.
    connection_radius = 4000.0 

    for i, p_curr in enumerate(nodes):
        G.add_node(i, coords=p_curr)
        
        # KRİTİK DEĞİŞİKLİK: Sabit 'k' adet komşu yerine yarıçap içindeki TÜM komşuları çekiyoruz
        indices = spatial_index.query_ball_point(p_curr, r=connection_radius)
        
        for idx in indices:
            if idx == i: 
                continue # Kendini atla
                
            p_next = nodes[idx]
            
            # Tırmanma açısı (gamma) kontrolü
            dx, dy, dz = p_next[0]-p_curr[0], p_next[1]-p_curr[1], p_next[2]-p_curr[2]
            dist_2d = np.hypot(dx, dy)
            if dist_2d > 1e-3:
                pitch_angle = np.degrees(np.arctan2(abs(dz), dist_2d))
                if pitch_angle > terrain_map.gamma_max :
                    continue
            
            if terrain_map.line_of_sight_3d(np.array(p_curr), np.array(p_next)):
                energy_cost = dummy_planner.calculate_energy_between_coords(p_curr, p_next)
                # NetworkX default olarak un-directed (çift yönlü) ekler
                G.add_edge(i, idx, weight=energy_cost)

    print("[4/4] Şebeke haritası diske yazılıyor...")
    output_filename = "precomputed_map.pkl"
    with open(output_filename, "wb") as f:
        pickle.dump((nodes, G), f)
        
    print(f"\n[BAŞARILI] Kesintisiz PRM şebekesi '{output_filename}' başarıyla güncellendi!")

if __name__ == '__main__':
    main()