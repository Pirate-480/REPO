import argparse
import os
import rasterio
from rasterio.plot import show, plotting_extent
import numpy as np
import matplotlib.pyplot as plt
import geopandas as gpd
import pandas as pd
from pyproj import CRS
from shapely.geometry import Point, LineString
from pipeline_config import CONFIG, require_map_path


def _first_existing(paths):
    for path in paths:
        if path and os.path.exists(path):
            return path
    return None


def read_trajectory(path, default_xy_crs=None):
    if path.lower().endswith('.csv'):
        df = pd.read_csv(path)
        # Sütun isimlerini normalize edelim (küçük harfe çevirip boşlukları temizleyelim)
        df.columns = df.columns.str.strip().str.lower()
        source_crs = 'EPSG:4326'
        
        # Öncelik sırasına göre boylam (x) ve enlem (y) tespiti
        if {'lon', 'lat'}.issubset(df.columns):
            x_col, y_col = 'lon', 'lat'
        elif {'longitude', 'latitude'}.issubset(df.columns):
            x_col, y_col = 'longitude', 'latitude'
        elif {'lng', 'lat'}.issubset(df.columns):
            x_col, y_col = 'lng', 'lat'
        elif {'x', 'y'}.issubset(df.columns):
            x_col, y_col = 'x', 'y'
            source_crs = default_xy_crs or 'EPSG:4326'
        else:
            # Fallback: İlk iki numerik sütun
            cols = [c for c in df.columns if pd.api.types.is_numeric_dtype(df[c])]
            if len(cols) >= 2:
                x_col, y_col = cols[0], cols[1]
                source_crs = default_xy_crs or 'EPSG:4326'
            else:
                raise ValueError('CSV içinde uygun koordinat sütunları bulunamadı (lon/lat veya x/y).')
        
        gdf = gpd.GeoDataFrame(df, geometry=gpd.points_from_xy(df[x_col], df[y_col]), crs=source_crs)
        return gdf
    else:
        # GeoJSON veya diğer vektör formatları
        gdf = gpd.read_file(path)
        return gdf


def _read_raster_for_plot(src, max_grid):
    if not max_grid or max(src.width, src.height) <= max_grid:
        return src.read(1, masked=True), plotting_extent(src)

    scale = max(src.width, src.height) / float(max_grid)
    out_width = max(1, int(src.width / scale))
    out_height = max(1, int(src.height / scale))
    arr = src.read(1, out_shape=(out_height, out_width), masked=True)
    return arr, plotting_extent(src)


def _default_xy_crs_for_raster(src):
    if src.crs and not src.crs.is_geographic:
        return src.crs

    lon_center = (src.bounds.left + src.bounds.right) / 2.0
    lat_center = (src.bounds.bottom + src.bounds.top) / 2.0
    utm_zone = int((lon_center + 180) / 6) + 1
    epsg = (32600 if lat_center >= 0 else 32700) + utm_zone
    return CRS.from_epsg(epsg)


def plot(geotiff_path, traj_path=None, restricted_path=None, output=None, verbose=False, max_grid=None):
    with rasterio.open(geotiff_path) as src:
        bounds = src.bounds
        transform = src.transform
        crs = src.crs

        fig, ax = plt.subplots(figsize=(12, 12))

        if verbose:
            print(f'[INFO] Raster CRS: {crs}')
            print(f'[INFO] Raster Bounds: {bounds}')
            print(f'[INFO] Bant Sayısı: {src.count}')

        # Robust raster plotting
        try:
            extent = plotting_extent(src)
            if src.count == 1:
                # Tek kanallı DEM / Yükseklik verisi (SRTM vb.)
                arr, extent = _read_raster_for_plot(src, max_grid)
                
                # Fiziki harita görünümü için 'terrain' renk paleti çok uygundur.
                # Verideki ekstrem outlier'ları temizlemek için %2 - %98 kırpması yapıyoruz
                percentile_source = arr.compressed() if np.ma.isMaskedArray(arr) else arr
                img_min, img_max = np.nanpercentile(percentile_source, (2, 98))
                
                # imshow ile araziyi profesyonel bir paletle çizdiriyoruz
                im = ax.imshow(arr, cmap='terrain', extent=extent, origin='upper', vmin=img_min, vmax=img_max)
                # Renk skalası barı ekleyelim (Yükseklik göstergesi)
                cbar = fig.colorbar(im, ax=ax, shrink=0.7, label='Yükseklik (Metre / Değer)')
            else:
                # Çok kanallı (RGB / Uydu Görüntüsü)
                bands = min(src.count, 3)
                data = src.read(list(range(1, bands + 1)), masked=True)
                img = np.moveaxis(data, 0, 2)
                
                # Normalizasyon
                if img.dtype.kind != 'f':
                    img = img.astype('float32')
                    img_min, img_max = np.nanpercentile(img, (2, 98))
                    if img_max > img_min:
                        img = (img - img_min) / (img_max - img_min)
                img = np.clip(img, 0, 1)
                ax.imshow(img, extent=extent, origin='upper')
            
            # Eksen sınırlarını raster boyutuna sabitleyelim
            ax.set_xlim(extent[0], extent[1])
            ax.set_ylim(extent[2], extent[3])
            
        except Exception as e:
            if verbose:
                print(f'[WARNING] Gelişmiş raster çizimi başarısız oldu, fallback yapılıyor: {e}')
            show(src, ax=ax, cmap='terrain')
            extent = plotting_extent(src)

        # Restricted alanları çizdirme (Yarı şeffaf kırmızı dolgu)
        if restricted_path and os.path.exists(restricted_path):
            g_restricted = gpd.read_file(restricted_path)
            if g_restricted.crs is None:
                g_restricted = g_restricted.set_crs('EPSG:4326')
            if crs and g_restricted.crs != crs:
                try:
                    g_restricted = g_restricted.to_crs(crs)
                except Exception as e:
                    if verbose: print(f'[ERROR] Restricted CRS dönüşüm hatası: {e}')
            
            g_restricted.plot(ax=ax, facecolor='red', edgecolor='darkred', linewidth=1.5, alpha=0.3, label='Restricted Area', zorder=5)

        # Trajectory çizdirme
        if traj_path and os.path.exists(traj_path):
            g_traj = read_trajectory(traj_path, default_xy_crs=_default_xy_crs_for_raster(src))
            if g_traj.crs is None:
                g_traj = g_traj.set_crs(crs or 'EPSG:4326')
            
            if crs and g_traj.crs != crs:
                if verbose:
                    print(f'[INFO] Trajectory CRS ({g_traj.crs}) -> Raster CRS ({crs}) dönüştürülüyor.')
                try:
                    g_traj = g_traj.to_crs(crs)
                except Exception as e:
                    if verbose: print(f'[ERROR] Trajectory CRS dönüşüm hatası: {e}')

            # Nokta verisi ise sırayla birbirine bağlayıp çizgi oluşturalım veya görünür belirgin nokta basalım
            if all(g_traj.geometry.type == 'Point'):
                xs = [p.x for p in g_traj.geometry]
                ys = [p.y for p in g_traj.geometry]
                
                # Arka planda arazi üzerinde patlaması için 'crimson' veya 'bright orange'
                ax.plot(xs, ys, '-', color='orange', linewidth=3, label='Trajectory Path', zorder=10)
                ax.scatter(xs, ys, color='yellow', s=15, edgecolors='black', zorder=11, label='Waypoints')
                
                # Başlangıç ve Bitiş Noktalarını Vurgula
                if len(xs) >= 1:
                    ax.plot(xs[0], ys[0], marker='s', color='lime', markersize=10, markeredgecolor='black', label='Start', zorder=12)
                if len(xs) >= 2:
                    ax.plot(xs[-1], ys[-1], marker='X', color='red', markersize=12, markeredgecolor='white', label='End', zorder=12)
            else:
                # Eğer zaten LineString formatındaysa doğrudan plot et
                g_traj.plot(ax=ax, color='orange', linewidth=3, label='Trajectory', zorder=10)

        ax.set_xlabel('Doğu Değeri (Easting / X)', fontsize=10)
        ax.set_ylabel('Kuzey Değeri (Northing / Y)', fontsize=10)
        ax.set_title(f'Arazi ve Rota Analizi: {os.path.basename(geotiff_path)}', fontsize=12, fontweight='bold')
        
        # Duplicate etiketleri engellemek için akıllı legend yönetimi
        handles, labels = ax.get_legend_handles_labels()
        by_label = dict(zip(labels, handles))
        ax.legend(by_label.values(), by_label.keys(), loc='upper right', framealpha=0.9)

        plt.grid(True, linestyle='--', alpha=0.5)
        plt.tight_layout()
        
        if output:
            plt.savefig(output, dpi=300, bbox_inches='tight')
            print(f'[SUCCESS] Figür kaydedildi: {output}')
        else:
            plt.show()

def main():
    parser = argparse.ArgumentParser(description='GeoTIFF üzerine trajectory ve restricted alanları çizdirme')
    parser.add_argument('--geotiff', '-g', default=CONFIG.map_path, help='GeoTIFF dosya yolu')
    parser.add_argument('--trajectory', '-t', default=None, help='Trajectory dosyası (CSV veya GeoJSON).')
    parser.add_argument('--restricted', '-r', default=CONFIG.restricted_geojson_path, help='Restricted areas GeoJSON yolu')
    parser.add_argument('--output', '-o', help='Kaydetme yolu (opsiyonel)')
    parser.add_argument('--max-grid', type=int, default=CONFIG.visualization_max_grid, help='Raster gorsellestirme icin maksimum piksel boyutu')
    parser.add_argument('--verbose', '-v', action='store_true', help='Verbose debug output')
    args = parser.parse_args()

    geotiff_path = args.geotiff or require_map_path(CONFIG)
    if not os.path.exists(geotiff_path):
        raise FileNotFoundError(f'GeoTIFF bulunamadı: {geotiff_path}')

    trajectory = args.trajectory or _first_existing([
        CONFIG.smoothed_csv,
        CONFIG.smoothed_latlon_csv,
        CONFIG.output_json,
    ])

    restricted = args.restricted if args.restricted and os.path.exists(args.restricted) else None
    
    if args.verbose:
        print(f'[INFO] GeoTIFF: {geotiff_path}')
        print(f'[INFO] Trajectory: {trajectory}')
        print(f'[INFO] Restricted: {restricted}')
        print(f'[INFO] Max grid: {args.max_grid}')

    plot(
        geotiff_path,
        traj_path=trajectory,
        restricted_path=restricted,
        output=args.output,
        verbose=args.verbose,
        max_grid=args.max_grid,
    )

if __name__ == '__main__':
    main()
