# PROJECT-UAV Diagram Companion - Version 1.0 (Layout-Fixed)

This package contains the editable Mermaid JS source (`mmd/`) and high-resolution rendered previews (`png/`, `jpg/`) for all 20 architecture diagrams.

## Layout corrections
- All sequence diagrams use explicit Mermaid sequence spacing (`actorMargin`, `messageMargin`, and `noteMargin`) and short message labels so that labels do not collide with participant headers, lifelines, notes, or other message labels.
- Each PNG/JPG sequence preview was rebuilt with dedicated lane spacing, wrapped labels, a fixed note area, and no clipped participant headers.
- Flow, ER, decision, and wire-format diagrams were audited for clipping and retained at high resolution.

## Export quality
- PNG: lossless, 600 DPI metadata.
- JPG: quality 100, 4:4:4 sampling, 600 DPI metadata.
- Mermaid `.mmd`: editable source of truth.

Use the `.mmd` file for changes; regenerate preview images after modifying the source.
