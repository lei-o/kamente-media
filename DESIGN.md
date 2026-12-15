---
name: Kmedia
description: Kamente Media — a calm, task-first creation workspace inside DeepSeek Harness
colors:
  canvas-dark: "#0c1118"
  topbar-dark: "#0f151e"
  surface-dark: "#131a24"
  control-dark: "#18212d"
  hover-dark: "#202b3a"
  border-dark: "#263244"
  ink-dark: "#eef2f7"
  ink-secondary-dark: "#b8c3d1"
  ink-muted-dark: "#8d9caf"
  action: "#3f5ee8"
  action-hover: "#4d6ff5"
  action-text-dark: "#adc2ff"
  success-dark: "#62d69d"
  warning-dark: "#e9b354"
  danger-dark: "#ff8b82"
  canvas-light: "#f2f5f9"
  surface-light: "#ffffff"
  control-light: "#f6f8fb"
  border-light: "#dce3ed"
  ink-light: "#182231"
  ink-secondary-light: "#47566b"
  ink-muted-light: "#5d6c80"
  action-light: "#3457d6"
  success-light: "#157a4b"
  danger-light: "#b42318"
  overlay-modal: "rgba(3,7,12,.72)"
  overlay-lightbox: "rgba(4,8,13,.9)"
  image-mat: "#000000"
  tag-error-bg: "rgba(86,19,18,.84)"
  tag-error-ink: "#ffd5d0"
  media-overlay: "rgba(5,9,14,.72)"
  media-overlay-strong: "rgba(5,9,14,.78)"
  media-overlay-soft: "rgba(7,11,17,.72)"
  host-overlay: "rgba(8,10,13,.45)"
  host-overlay-strong: "rgba(8,10,13,.72)"
  tint-shadow: "rgba(0,0,0,.12)"
  host-fallback-ink: "#1f2328"
  host-fallback-muted: "#6b7280"
  host-fallback-line: "#d0d7de"
  host-fallback-control: "#e5e7eb"
  host-fallback-secondary: "#4b5563"
  host-fallback-tertiary: "#9ca3af"
  host-fallback-caption: "#a9b3c0"
  host-fallback-focus: "#4c78ff"
  host-fallback-link: "#2f6fed"
  host-fallback-danger: "#cf222e"
  host-danger-wash: "rgba(239,68,68,.08)"
  host-danger-ink: "#ef4444"
typography:
  headline:
    fontFamily: '"Segoe UI Variable Text","Segoe UI","Microsoft YaHei",system-ui,sans-serif'
    fontSize: "23px"
    fontWeight: 600
    lineHeight: "1.25"
    letterSpacing: "-0.01em"
  section:
    fontFamily: '"Segoe UI Variable Text","Segoe UI","Microsoft YaHei",system-ui,sans-serif'
    fontSize: "14px"
    fontWeight: 600
    lineHeight: "1.5"
  body:
    fontFamily: '"Segoe UI Variable Text","Segoe UI","Microsoft YaHei",system-ui,sans-serif'
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "1.5"
  meta:
    fontFamily: '"Segoe UI Variable Text","Segoe UI","Microsoft YaHei",system-ui,sans-serif'
    fontSize: "12.5px"
    fontWeight: 400
    lineHeight: "1.45"
  code:
    fontFamily: '"Cascadia Mono","Consolas",ui-monospace,monospace'
    fontSize: "12.5px"
    lineHeight: "1.5"
  micro:
    fontSize: "11px"
    lineHeight: "1.4"
  caption:
    fontSize: "11.5px"
    lineHeight: "1.45"
  meta-small:
    fontSize: "12px"
    lineHeight: "1.45"
  label:
    fontSize: "13px"
    fontWeight: 500
    lineHeight: "1.45"
  label-strong:
    fontSize: "13.5px"
    fontWeight: 500
    lineHeight: "1.5"
  card-title:
    fontSize: "15px"
    fontWeight: 600
    lineHeight: "1.45"
  dialog-title:
    fontSize: "16px"
    fontWeight: 600
    lineHeight: "1.45"
  empty-metric:
    fontSize: "17px"
    fontWeight: 600
    lineHeight: "1.35"
  boot-title:
    fontSize: "18px"
    fontWeight: 600
    lineHeight: "1.35"
  compact-headline:
    fontSize: "20px"
    fontWeight: 600
    lineHeight: "1.3"
rounded:
  micro: "5px"
  chip: "6px"
  control: "7px"
  control-sm: "8px"
  slot: "9px"
  panel: "10px"
  card: "12px"
  dialog: "14px"
  modal-lg: "16px"
  pill: "999px"
spacing:
  x1: "4px"
  x2: "8px"
  x3: "12px"
  x4: "16px"
  x5: "20px"
  x6: "24px"
  x7: "32px"
components:
  topbar-item:
    rounded: "{rounded.control}"
    padding: "0 12px"
    size: "32px"
    textColor: "{colors.ink-secondary-dark}"
  button-primary:
    backgroundColor: "{colors.action}"
    textColor: "#ffffff"
    rounded: "{rounded.control}"
    height: "34px"
    padding: "0 12px"
  button-primary-hover:
    backgroundColor: "{colors.action-hover}"
  button-secondary:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.ink-dark}"
    rounded: "{rounded.control}"
    height: "34px"
  input:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.ink-dark}"
    rounded: "{rounded.control}"
    height: "36px"
  stage:
    backgroundColor: "{colors.surface-dark}"
    rounded: "{rounded.panel}"
  parameter-rail:
    backgroundColor: "{colors.surface-dark}"
    rounded: "{rounded.panel}"
    padding: "16px"
---

## Overview

Kmedia is an **Operate** surface: creators need to describe, generate, inspect and reuse media with as little ceremony as possible. The interface has one job per area and keeps results louder than controls. It lives inside the DeepSeek Harness conversation view, in both dark and light host themes.

The visual posture is a quiet desktop instrument: cool neutral layers, one blue action colour, precise borders, and typography that stays out of the way. No gradient decoration, glass effects, oversized marketing headlines or card grids used as page structure.

## Colors

Dark is the primary creation context (low-light desktop); light mirrors it for daylight use. Both are defined under `.kc-root[data-theme]` in `panel/styles.css` and never leak into the host page.

- **Surfaces**: canvas → topbar → surface → control → hover, each a small tonal step. Panels are separated by 1px `border` lines rather than drop shadows.
- **Action blue** is used for primary buttons, active navigation, selected controls and progress only. Its text-bearing variants: `#ffffff` on `#3f5ee8` (dark) and `#ffffff` on `#3457d6` (light), both ≥5:1.
- **Semantic colours** (`success`, `warning`, `danger`) appear on state dots, notices, validation and destructive affordances only.
- Muted text is `ink-muted-*` (≥5.3:1 on its surface). Placeholders use the same token, never a lighter grey.

## Typography

One workhorse family (Segoe UI Variable / Microsoft YaHei on Windows, system sans fallback), with Cascadia Mono only for paths, keys, commands and IDs. Page title 23px/600; section title 14px/600; body and controls 13–14px; metadata 12–12.5px. Numbers use tabular figures. Headings never use display fonts or gradients.

## Layout

- **App shell**: one 50px right-aligned top navigation row (工作台 / 作品 / 灵感 / 收藏 / 设置); there is no persistent left rail. The nav can wrap at very narrow container widths without taking a column from the canvas. Content is a single scroll container per view.
- **Workbench**: left `minmax(0,1fr)` column holds result stage then composer; right column is a 320px parameter rail. Collapses to one column at ≤1024px. The order in DOM follows the same logic (result → prompt, with settings after).
- **Cut studio**: result and clip list left, film settings and the one primary action right.
- **Library**: fluid `repeat(auto-fill, minmax(230px, 1fr))` grid; cards keep a 4:3 matte media window and a single 30px icon-action row (contextual action, regenerate, download, favorite). There is no timestamp row and no second action row. Regenerate opens a focused prompt dialog whose primary button is `生成`; every icon has an `aria-label` and `title`.
- **Settings**: one 960px-max column with four bordered sections; the save bar only sticks while there are unsaved changes. The version chip and update affordance live in the settings header only.
- Breakpoints are **container queries on `.kc-root`** (`@container kc`), because the usable width comes from the DSH pane, not the window.

## Elevation & Depth

The product is nearly flat. Depth comes from tonal surfaces, 1px borders and a single shadow for floating things (`--shadow`: dark `0 18px 48px rgba(0,0,0,.45)`, light `0 18px 48px rgba(16,24,40,.14)`). Dialogs and the lightbox use a full-screen backdrop and are portalled out of clipped host panes. No coloured glows or hard offset shadows.

## Shapes

Controls use 7px corners, panels 10px, dialogs and previews 14px, and status/selection pills 999px. Borders are 1px and consistent. Square reference slots use 9px corners. Avoid nesting rounded cards inside rounded cards; sections inside panels are separated with hairlines.

## Components

- **Buttons**: `.btn` (secondary), `.primary` (one per area), `.danger` (destructive only), `.quiet` (toolbar/icon actions), `.only-icon` (34px square, accessible label required). Hover is a tonal step, never a glow.
- **Segmented controls**: `.seg` with `aria-pressed` buttons; active segment is a raised surface with semibold text. Used for modes, sizes, counts, durations, aspect filters and range filters.
- **Inputs/selects**: `.inp` / `.sel`, 36px tall, focus shows blue border plus a 2px soft ring; errors are written beside the control in `.field-error` or `.notice.error`.
- **Stage**: `.stage-card` contains a `surface-2` header and a matte body. Empty, loading (progress + ETA + cancel), error (message + retry) and result states share the same footprint.
- **Composer**: one bordered block with reference slots, a borderless textarea, prompt chips, the keyboard hint and the primary generate button; focus-within lights the border.
- **Parameter rail**: `.rail-card` with `.param-row` rows (`62px` label + control column) so every control aligns to one vertical line.
- **Work card**: media button with whole-image `object-fit: contain`, status tags, a real-pixel badge, and one compact icon-action row with contextual action, regenerate, download and favorite.
- **Dialogs**: `Sheet`/`Modal` with `role=dialog`, `aria-modal`, initial focus, Tab trap, Esc close and focus restoration. Destructive confirms use `.danger`.

## Do's and Don'ts

- Do keep the primary action adjacent to the content it creates; do not move it into a distant footer.
- Do use exact user-facing terms: `图片 / 视频 / 编排`, `合成成片`, `剪这条视频`, `参考图 / 首帧 / 尾帧`.
- Do not add an explanatory paragraph under every control; label state and recovery instead.
- Do not add gradient text, neon glows, decorative badges, icon-only unlabeled controls, or a modal for inline work.
- Do not reimplement a second settings form or a second capability table; server `/api/caps` and `SettingsForm` are single sources.
- Do not introduce layout-direction-specific copy such as “在右侧设置”; the rail stacks at narrow widths.
- Keep source volume honest: `test/plugin.mjs` enforces the handwritten-line budget against `docs/source-baseline.json`.
