// engine/egm96Placeholder.js
//
// PROTOTİP UYARISI: Gerçek bir EGM96 jeoit ondülasyon grid'i/veri kaynağı
// KULLANILMIYOR. Bu modül yalnızca UI'da "iki irtifa referansı var" kavramını
// göstermek için enleme göre yumuşak, sabit-benzeri bir yaklaşık ofset üretir.
// Coğrafi olarak doğru bir jeoit hesaplaması DEĞİLDİR — bu fonksiyonları
// tüketen paneller (TargetDetailsPanel/RouteDetailsPanel) kullanıcıya bunu
// "yaklaşık/kaba" olarak açıkça etiketlemelidir.

export function approxEgm96OffsetMeters(lat) {
  return -34 + (lat - 38) * 0.15; // Türkiye enlem aralığı için kaba, keyfi eğim
}

export function orthometricAltitudeM(ellipsoidalAltitudeM, lat) {
  return ellipsoidalAltitudeM + approxEgm96OffsetMeters(lat);
}
