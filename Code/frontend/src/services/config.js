// services/config.js
// Dış servis URL'leri için tek değişim noktası — harita (MapWindow, Cesium
// imagery provider) ve kamera beslemesi (CameraFeed) AYNI uydu karo kaynağını
// kullanır; sağlayıcı değişirse (API anahtarı, farklı sağlayıcı vb.) tek satır
// burada güncellenir.

// Cesium'un UrlTemplateImageryProvider'ı {x}/{y}/{z} yer tutucularını kendi
// içinde değiştirir — bu template'i olduğu gibi bekler.
export const SATELLITE_TILE_URL_TEMPLATE = "https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}";

// CameraFeed gibi tek bir karo URL'sine ihtiyaç duyan tüketiciler için hazır
// x/y/z değerleriyle template'i doldurur.
export function satelliteTileUrl(x, y, z) {
  return SATELLITE_TILE_URL_TEMPLATE
    .replace("{x}", x)
    .replace("{y}", y)
    .replace("{z}", z);
}
