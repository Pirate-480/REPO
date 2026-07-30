// services/config.js
// Dış servis URL'leri için tek değişim noktası — Cesium harita sağlayıcısı
// bu uydu karo şablonunu kullanır. Sağlayıcı değişirse (API anahtarı, farklı
// sağlayıcı vb.) yalnızca bu satır güncellenir.

// Cesium'un UrlTemplateImageryProvider'ı {x}/{y}/{z} yer tutucularını kendi
// içinde değiştirir — bu template'i olduğu gibi bekler.
export const SATELLITE_TILE_URL_TEMPLATE = "https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}";

// Used exclusively by the Cesium imagery provider.
