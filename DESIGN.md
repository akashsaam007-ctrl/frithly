---
name: Frithly
description: Graphite and sand. A calm light workspace: warm off-white, graphite ink, one amber for action, green only for checked.
colors:
  canvas: "#F6F6F4"
  surface: "#FFFFFF"
  surface-soft: "#FBFBFA"
  line: "#E4E4E0"
  line-strong: "#D6D6D1"
  ink: "#111827"
  ink-2: "#374151"
  muted: "#4B5563"
  faint: "#6B7280"
  graphite: "#121316"
  amber: "#D97706"
  amber-hover: "#B45309"
  amber-soft: "#FDE9C8"
  amber-tint: "#FDF3E3"
  amber-text: "#92400E"
  checked: "#16A34A"
typography:
  family: "Inter (Google Fonts, opsz 14..32, wght 400..700); headings use the Inter Display optical size"
  display: { size: "clamp(40px, 5.2vw, 68px)", weight: 600, letterSpacing: "-0.035em", lineHeight: 1.03 }
  h2: { size: "clamp(30px, 3.4vw, 46px)", weight: 600, letterSpacing: "-0.03em" }
  body: { size: "16px landing, 14.5px app", lineHeight: 1.55 }
radius: { button: "10px", card: "16px", chip: "999px" }
---

# Frithly design system

One look across the landing page (`apps/web/public/landing/index.html`, source in `design/landing-v6/`) and the app (`apps/web/app/globals.css`). Change a colour in one, change it in the other.

## Rules

- **Canvas is warm off-white** (`#F6F6F4`), content sits on white cards with a 1px warm line (`#E4E4E0`). No glows, gradients or tinted shadows except one soft drop shadow under a featured card.
- **Amber means "act"**: primary buttons, the selected option, the active nav item (on an amber tint), the one highlighted phrase in a quote. Never for decoration.
- **Green means "checked"** (a verified email, a passed check). Nothing else is green.
- **Graphite** (`#121316`) is for the one or two dark bands on the landing page (proof, closing call to action). The app stays light.
- **Status colours** (warn orange, bad red, LinkedIn blue) appear only as small chips and step markers, with a text label.
- **Type is Inter only.** Headings 600 weight with tight tracking; no 800 weights, no second display face.
- **Example data is always labelled** with a dashed "Example data" chip until real app data replaces it.
- **The logo is the amber F** (`/landing/logo-amber.png`), never the old pink-lavender gradient.

## Voice in the interface

Plain words a busy founder reads in one pass. Buttons are verb + object ("Find companies", "Read the PDF"). No hype, no promises of results, no technical detail on public pages.
