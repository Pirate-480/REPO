# Sidebar Popup Visual System

Presentation-only rules for sidebar popup surfaces. No behavior, command, data, pinning, resize, keyboard shortcut, or content logic changes are included.

## Typeface

Use Inter, Segoe UI Variable, Segoe UI, sans-serif for popup headers, labels, values, controls, and action rows.

## Semantic colors

| Token | Value | Meaning |
| --- | --- | --- |
| Teal | #58E0D0 | Selected, focused, primary action |
| Green | #57C98A | Healthy and connected |
| Amber | #F2B84B | Attention and warning |
| Red | #FF5C6C | Critical state and destructive action |
| Surface | #10151D | Popup background |
| Primary text | #E6EDF1 | Main reading text |
| Muted text | #98A6B3 | Supporting information |

Teal never communicates a warning or critical state. Red is reserved for genuinely critical conditions, stop commands, and delete actions.

## Layout rules

- 12 px panel corner radius and a cool-gray 1 px border.
- 48 px popup header.
- 36 px minimum input/button target.
- 40 px action rows and 52 px asset rows.
- Destructive actions remain red outlines until their existing confirmation state.
- Toggle ON uses teal; health and alert states use their semantic colors.

