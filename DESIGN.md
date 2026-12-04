---
name: Frithly
description: The buying-moment terminal. Black field, one amber phosphor ink, one green that means checked.
colors:
  terminal-black: "#000000"
  phosphor-amber: "#ffb000"
  checked-green: "#4be38f"
typography:
  display:
    fontFamily: "Martian Mono, ui-monospace, Menlo, monospace"
    fontSize: "clamp(38px, 6.4vw, 92px)"
    fontWeight: 700
    lineHeight: 0.98
    letterSpacing: "-0.03em"
    fontVariation: "'wdth' 75"
  headline:
    fontFamily: "Martian Mono, ui-monospace, Menlo, monospace"
    fontSize: "clamp(30px, 4vw, 56px)"
    fontWeight: 700
    lineHeight: 1.02
    letterSpacing: "-0.02em"
    fontVariation: "'wdth' 75"
  title:
    fontFamily: "Martian Mono, ui-monospace, Menlo, monospace"
    fontSize: "clamp(20px, 2vw, 26px)"
    fontWeight: 800
    lineHeight: 1.1
    letterSpacing: "-0.01em"
    fontVariation: "'wdth' 75"
  name:
    fontFamily: "Martian Mono, ui-monospace, Menlo, monospace"
    fontSize: "15px"
    fontWeight: 700
    lineHeight: 1.5
    fontVariation: "'wdth' 87.5"
  body:
    fontFamily: "Martian Mono, ui-monospace, Menlo, monospace"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.6
    fontFeature: "'tnum' 1"
    fontVariation: "'wdth' 100"
  body-quiet:
    fontFamily: "Martian Mono, ui-monospace, Menlo, monospace"
    fontSize: "13.5px"
    fontWeight: 300
    lineHeight: 1.6
    fontVariation: "'wdth' 100"
  key:
    fontFamily: "Martian Mono, ui-monospace, Menlo, monospace"
    fontSize: "13px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "0.06em"
    fontVariation: "'wdth' 100"
  label:
    fontFamily: "Martian Mono, ui-monospace, Menlo, monospace"
    fontSize: "11.5px"
    fontWeight: 600
    lineHeight: 1.6
    letterSpacing: "0.08em"
    fontVariation: "'wdth' 100"
  wordmark:
    fontFamily: "Martian Mono, ui-monospace, Menlo, monospace"
    fontSize: "16px"
    fontWeight: 800
    lineHeight: 1
    letterSpacing: "0.02em"
    fontVariation: "'wdth' 112.5"
rounded:
  none: "0px"
spacing:
  xs: "8px"
  sm: "12px"
  md: "16px"
  lg: "24px"
  xl: "48px"
  section: "96px"
  section-compact: "72px"
components:
  key:
    backgroundColor: "{colors.terminal-black}"
    textColor: "{colors.phosphor-amber}"
    typography: "{typography.key}"
    rounded: "{rounded.none}"
    height: "44px"
    padding: "0 16px"
  key-hover:
    backgroundColor: "{colors.phosphor-amber}"
    textColor: "{colors.terminal-black}"
  key-pressed:
    backgroundColor: "{colors.phosphor-amber}"
    textColor: "{colors.terminal-black}"
  key-go:
    backgroundColor: "{colors.phosphor-amber}"
    textColor: "{colors.terminal-black}"
    typography: "{typography.key}"
    rounded: "{rounded.none}"
    height: "44px"
    padding: "0 16px"
  key-go-hover:
    backgroundColor: "{colors.terminal-black}"
    textColor: "{colors.phosphor-amber}"
  key-example:
    backgroundColor: "{colors.terminal-black}"
    textColor: "{colors.phosphor-amber}"
    rounded: "{rounded.none}"
    height: "34px"
    padding: "0 12px"
  command-line:
    backgroundColor: "{colors.terminal-black}"
    textColor: "{colors.phosphor-amber}"
    rounded: "{rounded.none}"
    padding: "20px 16px"
  field-label:
    backgroundColor: "{colors.phosphor-amber}"
    textColor: "{colors.terminal-black}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "4px 8px"
  panel-title:
    backgroundColor: "{colors.phosphor-amber}"
    textColor: "{colors.terminal-black}"
    typography: "{typography.headline}"
    rounded: "{rounded.none}"
    padding: "8px 14px"
  plan-row:
    backgroundColor: "{colors.terminal-black}"
    textColor: "{colors.phosphor-amber}"
    rounded: "{rounded.none}"
    padding: "18px"
  checked-mark:
    textColor: "{colors.checked-green}"
    typography: "{typography.body}"
---

# Design System: Frithly

## Overview

**Creative North Star: "The Buying-Moment Terminal"**

Frithly reads as one terminal session, not a website. A black field carries a single amber phosphor ink; everything the visitor sees, from the F-key bar to the quote board, is set in that ink or reversed out of it. Hierarchy never comes from a third color or a gray. It comes from size, from the width axis of one monospace family, from case, from weight, and from blocks of solid amber with black type punched through them.

The system is ruled, not layered. Panels are drawn with 1px amber lines; nothing floats, nothing is rounded, nothing casts a shadow. State is carried by line style: what is chosen is solid, what is unchosen is dashed. The one place the system breaks its two-ink economy is green, and green means exactly one thing: this was checked.

Density is that of a working instrument: tabular figures, named fields, short lines, wide gutters between sections. Motion is mechanical and brief, the way a terminal prints and a key goes down.

**Key Characteristics:**
- Two inks on black: amber for everything, green only for "checked".
- One family, Martian Mono, used across its width axis: condensed for headings and names, normal for running text, wide for the wordmark.
- Hierarchy by size, width, case, weight and reversed amber blocks; no grays, no tints, no opacity steps.
- 1px amber rules; solid means chosen or structural, dashed means unchosen or subordinate.
- Square everything. No radius, no shadow, no gradient (the logo excepted).
- Every control is a key.

## Colors

Two inks and a field: a phosphor terminal, not a palette.

### Primary
- **Phosphor Amber** (`phosphor-amber`): the only ink. All text, all rules, all key faces, the caret, the scrollbar thumb, selection, focus rings. Reversed, it becomes the system's emphasis: amber blocks with black type mark the commit point, the chosen key, field labels, panel titles, the highlighted phrase inside a quoted buying moment, and the Frithly column in a comparison.

### Secondary
- **Checked Green** (`checked-green`): appears only on the word "Checked" or "Matches your buyer", always paired with the small square-capped tick. Never a button, never a heading, never a background, never decoration.

### Neutral
- **Terminal Black** (`terminal-black`): the field. Page background, key faces at rest, and the type color inside every reversed amber block.

### Named Rules
**The Two Inks Rule.** Amber carries everything; green means one thing: checked. There are no grays, no tints and no transparency steps. If a third value seems needed, use size, width, case, weight or a reversed block instead.

**The Green Means Checked Rule.** Green may only label a verification that actually happened. Using it for success toasts, prices, "live" dots or calls to action breaks the one meaning it has.

**The Logo Exception Rule.** The gradient Frithly "F" (peach to pink to lavender) is a binding brand asset and the only multi-color pixel on the page. It appears small (about 20px tall) beside the amber wordmark and is never recolored, enlarged into a hero, or echoed in the palette.

## Typography

**Display Font:** Martian Mono at 75% width (with ui-monospace, Menlo, monospace)
**Body Font:** Martian Mono at 100% width
**Label/Mono Font:** Martian Mono, uppercase and tracked

**Character:** One variable monospace family does all the work by moving along its width axis. Condensed bold reads as a headline set on a terminal; normal-width regular reads as output; uppercase tracked small sizes read as the terminal's own chrome.

### Hierarchy
- **Display** (700, 75% width, `clamp(38px, 6.4vw, 92px)`, line-height 0.98, tracking -0.03em): the hero headline across the full width; the closing headline uses the same voice slightly smaller (`clamp(36px, 6vw, 84px)`, line-height 1).
- **Headline** (700, 75% width, `clamp(30px, 4vw, 56px)`, line-height 1.02, tracking -0.02em): section heads, balanced wrapping. Panel titles set into a rule use a smaller step (`clamp(22px, 2.6vw, 34px)`).
- **Title** (800, 75% width, `clamp(20px, 2vw, 26px)`): plan names on the quote board; prices sit beside them at 700, 75% width, `clamp(22px, 2.4vw, 32px)`.
- **Name** (700, 87.5% width, 13 to 17px): company names in the tape, row heads in tables, pipeline stage names (uppercase), FAQ questions (17px).
- **Body** (400, 100% width, 15px, line-height 1.6, tabular figures): running text; the hero subline steps up to 16px. Measure 50 to 70ch.
- **Body Quiet** (300, 100% width, 12 to 14.5px): sources, explanations under fields, table cells, plan taglines. Weight 300 is the system's way of saying "secondary" without a gray.
- **Key** (700, 13px, tracking 0.06em, uppercase): every button and key-like link.
- **Label** (600, 11 to 12.5px, tracking 0.05 to 0.08em, uppercase): column heads, field names, the F-key nav, data-list terms, the footer.
- **Wordmark** (800, 112.5% width, 16px, tracking 0.02em): "FRITHLY" beside the logo; the only use of the wide end of the axis.

### Named Rules
**The Width Axis Rule.** Hierarchy moves along `font-stretch` before it moves to a new family. Headings condense (75%), names half-condense (87.5%), text stays normal (100%), the wordmark widens (112.5%). Never add a second typeface.

**The Tabular Rule.** Figures are always tabular. Prices, counts, ages and credits line up like a quote board.

## Layout

A single centered column, `min(1320px, 100% - 40px)` wide, holds every section. Sections are full-width bands separated by a solid 1px amber rule, with 96px vertical padding (72px under 900px). A section head is a two-column grid (7fr headline, 5fr supporting line, aligned to the baseline end) that collapses to one column under 900px; content starts 48px below it.

Inside panels, content is tabular: the tape is a five-column grid (company, where, age, why now, decision maker) that reflows to a two-column card under 900px; the anatomy strip is five equal fields (two under 1040px, one under 600px); the pipeline is ten equal stages (five under 1100px, a stacked list under 600px). Tables become labelled stacked cards under 700px, each cell carrying its column name.

The F-key bar is sticky, 52px tall, ruled beneath; its numbered links hide under 1040px and "Sign in" hides under 560px, leaving the wordmark and the amber Start trial key. Number keys 1 to 5 jump between sections, matching the bar.

Spacing steps are 8, 12, 16, 24 and 48px, with 96px between sections. Gaps inside grids are 16px; text blocks under rules start 12 to 14px below the line.

## Elevation & Depth

There is no elevation. The system is flat and ruled: depth is replaced by containment (1px amber borders) and by inversion (a reversed amber block reads as "in front"). The only box-shadows in the build are a 1px amber spread that doubles a border to 2px on focus-within and on the chosen plan; they thicken a line, they never lift a surface.

### Named Rules
**The Ruled, Not Raised Rule.** Never use a drop shadow, a blur, a glow or a translucent layer. To make something stand forward, reverse it; to group things, rule them.

## Shapes

Every corner is square (0px). Form language is the rule: solid 1px amber for structure and for the chosen state, dashed 1px amber for subordinate dividers and for the unchosen state. Panels may carry their title set into the top-left of the rule as a reversed amber block that overlaps the border by 1px. The only drawn mark is the small square-capped tick (12px viewBox, 2px stroke) that accompanies "Checked". The text caret in the command line is a solid amber block, 9 by 18px, blinking in two steps.

### Named Rules
**The Solid Chosen, Dashed Unchosen Rule.** Selection is a change of line, not of color alone. The chosen key or plan is solid (and a chosen key fills amber); every alternative beside it is dashed. Toggling swaps the dash.

**The Prompt Rule.** The `>` prompt belongs to places where the visitor types or where the page answers like a terminal: the command line, and a heading set as a command. It is a typed character in the ink, never an icon.

## Components

### Keys (buttons)
Every control is a key on the terminal: rectangular, tracked uppercase, ruled in amber.
- **Shape:** square (0px), 1px solid amber border, 44px tall (34px for example keys, 48px for mode keys).
- **Key (default):** black face, amber legend. Hover and pressed (`aria-pressed="true"`) invert to an amber face with black legend.
- **Go key:** the primary action. Amber face, black legend; hover inverts to black face. Used for GO, Start trial, and the plan follow-through.
- **Dashed key:** the unchosen member of a toggle group, or an optional example. Same key with a dashed border.
- **Grouped keys:** sit edge to edge and share a border (the left border of each following key is removed).
- **Motion:** background and color change over 120ms; `:active` drops the key 1px.
- **Focus:** 2px solid amber outline, 3px offset.

### Command Line (input)
- **Style:** a ruled three-part strip: the `>` prompt cell with a blinking block caret, a borderless textarea in 500-weight 16px type, and the Go key flush right sharing the border.
- **Placeholder:** the same amber at weight 300, full opacity. Weight, not fading, separates hint from input.
- **Focus:** the caret stops blinking and hides; the strip's rule thickens to 2px. No glow.

### The Tape (signature component)
A ruled panel listing example companies as rows. Header carries the title and a reversed "Example data" tag; columns are named in uppercase labels above a dashed rule; rows are separated by dashed rules. Each row: company name (Name style), place, age, the company's own sentence in curly quotes with its decisive phrase reversed in amber, the source and age in Body Quiet beneath, and the decision maker with a masked address and a green Checked mark. Rows print in with a left-to-right clip reveal (380ms, `cubic-bezier(.16, 1, .3, 1)`, 90ms stagger), suppressed under reduced motion. Example data is always labelled as such.

### Field Strip
Five equal ruled cells, each opened by a reversed amber uppercase label naming the field, then the value, then a dashed rule and a Body Quiet explanation. Every field of a row is named.

### Pipeline
Ten equal stages in a ruled strip, separated by dashed rules. Exactly one stage, the commit point, is a reversed amber block. When the mode switches to autopilot the commit stage turns black with a dashed amber outline inset 6px: still marked, no longer a stop.

### Quote Board (plan rows)
- **Style:** full-width row buttons on black: plan name (Title), price (with first-month or billing note in Body Quiet), four labelled figures, a tagline.
- **State:** unchosen rows are dashed; hover and the chosen row are solid, the chosen row doubled to 2px. The Go key below names the chosen plan.

### Comparison Table
Ruled container; header row under a solid rule, body rows under dashed rules. The Frithly column is a reversed amber column (black type at weight 500) so the answer reads as one solid bar. Under 700px each row becomes a ruled card with column names over each cell.

### Panel with Inset Title
A ruled box whose title is a reversed amber block set into the top-left corner of the rule; contents are a definition list with uppercase terms and Body Quiet values, each row opened by a dashed rule. A "Soon" tag is a small dashed-border uppercase label.

### Navigation (F-key bar)
Sticky black bar ruled beneath. The wordmark sits in its own ruled cell. Numbered links show the number in a small reversed amber block before an uppercase label; hover inverts the whole link (and flips the number block back to black). The Start trial Go key closes the bar flush right with a single left rule.

### Checked Mark
Green text with a 11px square-capped tick, no wrapping. The only green on the page.

## Do's and Don'ts

### Do:
- **Do** keep every pixel in two inks: amber (`phosphor-amber`) on black (`terminal-black`), or black on amber.
- **Do** reserve green (`checked-green`) for a verification that happened, always with the tick.
- **Do** build hierarchy from size, the width axis (75%, 87.5%, 100%, 112.5%), case, weight 300 to 800, and reversed amber blocks.
- **Do** rule panels with 1px solid amber; use 1px dashed amber for dividers inside them.
- **Do** mark selection by line style: chosen solid (a chosen key fills amber), alternatives dashed.
- **Do** make every control a key: square, 1px amber, tracked uppercase legend, inverting on hover.
- **Do** give a flow exactly one reversed commit point where the user decides.
- **Do** name every field a row carries, with a reversed uppercase label.
- **Do** label example data as example data, in a reversed tag.
- **Do** keep figures tabular and quotes in curly quotes with the decisive phrase reversed.

### Don't:
- **Don't** introduce grays, tints, opacity steps, or a third hue (the gradient logo is the single exception).
- **Don't** use green for calls to action, prices, success banners or status dots.
- **Don't** round any corner, cast any shadow, blur any surface, or add a gradient.
- **Don't** add a second typeface; move along Martian Mono's width axis instead.
- **Don't** signal selection by color alone without the solid/dashed change.
- **Don't** use icon glyphs or icon sets; the tick is the only drawn mark and the `>` prompt is a typed character.
- **Don't** lay out sections as a hero over a grid of floating cards; content sits in ruled panels and tables.
