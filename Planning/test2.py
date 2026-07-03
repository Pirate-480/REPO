import os
import json
import numpy as np
import pandas as pd
import rasterio
import plotly.graph_objects as go
from rasterio.warp import calculate_default_transform, reproject, Resampling

def main():
    # Dosya yolları
    geotiff_path = "terrain.tif" 
    csv_path = "smoothed_path.csv"
    json_path = "saved_paths.json"
    
    if not os.path.exists(geotiff_path):
        print(f"[HATA] Harita bulunamadı: {geotiff_path}")
        return
    if not os.path.exists(csv_path) or not os.path.exists(json_path):
        print("[HATA] 'smoothed_path.csv' veya 'saved_paths.json' bulunamadı! Lütfen önce fast_create_path.py çalıştırın.")
        return

    # -------------------------------------------------------------------------
    # 1. VERİLERİ YÜKLE VE LOKAL METREYE DÖNÜŞTÜR
    # -------------------------------------------------------------------------
    print("[1/4] Rota verileri yükleniyor...")
    
    # Fillet-Arc ile yumuşatılmış ana rotayı yükle
    df_path = pd.read_csv(csv_path)
    df_path_m = df_path.copy()
    
    # Ofsetleme için ilk koordinatı merkez (0,0) baz alıyoruz
    x_offset, y_offset = df_path_m['x'].iloc[0], df_path_m['y'].iloc[0]
    
    # Eğer CSV'deki veriler ham UTM ise offset çıkar, zaten lokal metreye düşürülmüşse dokunma
    if df_path_m['x'].max() > 100000:
        df_path_m['x'] -= x_offset
        df_path_m['y'] -= y_offset

    # Sınır tespiti için rotanın kapsadığı alanı hesapla
    min_x, max_x = df_path['x'].min(), df_path['x'].max()
    min_y, max_y = df_path['y'].min(), df_path['y'].max()

    # -------------------------------------------------------------------------
    # 2. HARİTAYI DİNAMİK PROJEKSİYONLA OKU (EVRENSEL KISIM)
    # -------------------------------------------------------------------------
    print("[2/4] Coğrafi harita analiz ediliyor ve metrik UTM izdüşümüne alınıyor...")
    with rasterio.open(geotiff_path) as src:
        if src.crs.is_geographic:
            lon_center = (src.bounds.left + src.bounds.right) / 2.0
            utm_zone = int((lon_center + 180) / 6) + 1
            dst_crs = f"EPSG:326{utm_zone}" if src.bounds.bottom >= 0 else f"EPSG:327{utm_zone}"
            print(f"[DİNAMİK] Coğrafi harita için otomatik belirlenen UTM: {dst_crs}")
        else:
            dst_crs = src.crs
            print(f"[DİNAMİK] Haritanın kendi metrik CRS'i kullanılıyor: {dst_crs}")
        
        transform, width, height = calculate_default_transform(
            src.crs, dst_crs, src.width, src.height, *src.bounds
        )
        
        utm_elevation = np.full((height, width), np.nan, dtype=np.float32)
        reproject(
            source=rasterio.band(src, 1),
            destination=utm_elevation,
            src_transform=src.transform,
            src_crs=src.crs,
            src_nodata=src.nodata,
            dst_transform=transform,
            dst_crs=dst_crs,
            dst_nodata=np.nan,
            resampling=Resampling.bilinear,
        )
        
        fill_val = np.nanmin(utm_elevation) if np.isnan(utm_elevation).sum() < utm_elevation.size else 0.0
        utm_elevation = np.nan_to_num(utm_elevation, nan=fill_val)
        utm_elevation = np.flipud(utm_elevation)
        
        utm_left = transform.c
        utm_top = transform.f
        utm_right = utm_left + width * transform.a
        utm_bottom = utm_top + height * transform.e
        
        x_grid_full = np.linspace(utm_left, utm_right, width)
        y_grid_full = np.linspace(utm_bottom, utm_top, height)

    # -------------------------------------------------------------------------
    # 3. SAHNEYİ ROTA ÇEVRESİNE KIRP VE OFSETLE
    # -------------------------------------------------------------------------
    print("[3/4] 3D Görev odası rota çevresine kırpılıyor...")
    padding = 3000  # Rotanın etrafında kaç metre harita payı kalacağı
    crop_min_x = min_x - padding
    crop_max_x = max_x + padding
    crop_min_y = min_y - padding
    crop_max_y = max_y + padding
    
    x_mask = (x_grid_full >= crop_min_x) & (x_grid_full <= crop_max_x)
    y_mask = (y_grid_full >= crop_min_y) & (y_grid_full <= crop_max_y)
    x_idx = np.where(x_mask)[0]
    y_idx = np.where(y_mask)[0]
    
    if x_idx.size == 0 or y_idx.size == 0:
        print("[UYARI] Rota harita sınırlarının dışında kaldı! Tüm harita yükleniyor...")
        elevation_data = utm_elevation[::10, ::10]
        x_grid_m = x_grid_full[::10] - x_offset
        y_grid_m = y_grid_full[::10] - y_offset
    else:
        cropped_elev = utm_elevation[np.ix_(y_idx, x_idx)]
        view_step = max(1, min(cropped_elev.shape) // 300)
        
        elevation_data = cropped_elev[::view_step, ::view_step]
        x_grid_m = x_grid_full[x_idx][::view_step] - x_offset
        y_grid_m = y_grid_full[y_idx][::view_step] - y_offset

    # -------------------------------------------------------------------------
    # 4. PLOTLY SAHNESİ
    # -------------------------------------------------------------------------
    print("[4/4] Plotly 3D Etkileşimli Görev Kontrol Odası hazırlanıyor...")
    fig = go.Figure()

    # 3D Arazi Katmanı
    fig.add_trace(go.Surface(
        x=x_grid_m, y=y_grid_m, z=elevation_data,
        colorscale='earth', showscale=True,
        colorbar=dict(title="Yükseklik (m)", x=1.05),
        lighting=dict(ambient=0.6, diffuse=0.8, fresnel=0.2, specular=0.05, roughness=0.8)
    ))

    # Fillet-Arc ile Yumuşatılmış Akıllı Rota (Yol boyunca küçük işaretçilerle birlikte)
    fig.add_trace(go.Scatter3d(
        x=df_path_m['x'], y=df_path_m['y'], z=df_path_m['z'],
        mode='lines+markers', 
        line=dict(color='#007BFF', width=6),
        marker=dict(size=3, color='#0056b3', symbol='circle'),
        name='Fillet-Arc Kesintisiz Rota'
    ))

    # Ekran Düzeni ve Ölçek Ayarları
    fig.update_layout(
        title=dict(text='UAV Mission Suite: Yıldırım Hızlı 3D Görev Kontrol Odası', font=dict(size=20, color='white')),
        template='plotly_dark',
        margin=dict(l=0, r=0, b=0, t=50),
        scene=dict(
            xaxis=dict(title='X [Metre]', gridcolor='rgba(255,255,255,0.1)'),
            yaxis=dict(title='Y [Metre]', gridcolor='rgba(255,255,255,0.1)'),
            zaxis=dict(title='Z [Metre]', gridcolor='rgba(255,255,255,0.1)'),
            
            aspectmode='manual',
            aspectratio=dict(
                x=1.0, 
                y=float((crop_max_y - crop_min_y) / (crop_max_x - crop_min_x)) if (crop_max_x - crop_min_x) > 0 else 1.0, 
                z=0.45  # Dağların dikey keskinlik oranı
            )
        )
    )

    print("--> Tarayıcı penceresi açılıyor, temizlenmiş rotanızı inceleyebilirsiniz.")
    fig.show()

if __name__ == "__main__":
    main()