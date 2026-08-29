// components/icons/Icon.jsx
// Tek, jenerik <Icon name="..."/> bileşeni — ICON_PATHS'teki (paths.js) basit
// primitif tanımlarını (line/rect/circle/path/polyline) currentColor'a bağlı
// bir SVG'ye render eder. Böylece her ikon, bulunduğu butonun metin/aktif
// rengini otomatik devralır (bkz. index.css'teki --tool-* semantik renkler) —
// emoji glyph'lerin aksine platform/font'a bağlı olmayan tutarlı bir görünüm.
import { ICON_PATHS } from "./paths.js";

export default function Icon({ name, size = 18, className = "", title, strokeWidth = 1.8 }) {
  const def = ICON_PATHS[name];
  if (!def) return null;

  return (
    <svg
      className={`icon ${className}`.trim()}
      width={size} height={size} viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth={strokeWidth}
      strokeLinecap="round" strokeLinejoin="round"
      aria-hidden={title ? undefined : "true"}
      role={title ? "img" : undefined}
      focusable="false"
    >
      {title && <title>{title}</title>}
      {def.shapes.map((shape, i) => {
        const { t, fill, ...props } = shape;
        const resolvedFill = fill === true ? "currentColor" : fill === false ? "none" : (def.filled ? "currentColor" : "none");
        return <Tag key={i} tag={t} fill={resolvedFill} {...props} />;
      })}
    </svg>
  );
}

// SVG öğe adı bir değişkendeyken (line/rect/circle/path/polyline) React'in
// bunu bir DOM öğesi olarak render edebilmesi için tag'in kendisi lowercase
// bir string kalmalı — küçük bir sarmalayıcı bunu JSX içinde temiz tutar.
function Tag({ tag: T, ...props }) {
  return <T {...props} />;
}
