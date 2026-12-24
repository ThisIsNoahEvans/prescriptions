---
name: Prescription Tracker for iPhone
description: Native stock and reorder estimates with a seven-day blister strip.
colors:
  action-blue: "rgb(10% 30.5% 81%)"
  action-blue-dark: "rgb(41.4% 67.5% 100%)"
typography:
  stock:
    fontFamily: "SF Pro Rounded"
    fontWeight: 700
    fontFeature: "tnum"
  headline:
    fontFamily: "SF Pro"
    fontWeight: 600
  order:
    fontFamily: "SF Pro"
    fontWeight: 500
  quantity:
    fontFamily: "SF Pro"
    fontFeature: "tnum"
rounded:
  thumbnail: "12pt"
  strip: "14pt"
spacing:
  compact: "4pt"
  row: "6pt"
  overview: "10pt"
  label: "14pt"
  welcome: "26pt"
components:
  button-prominent:
    backgroundColor: "{colors.action-blue}"
  button-bordered:
    textColor: "{colors.action-blue}"
  number-row:
    typography: "{typography.quantity}"
  order-summary:
    typography: "{typography.headline}"
    padding: "4pt 0"
  prescription-row:
    typography: "{typography.headline}"
    padding: "6pt 0"
  coverage-strip:
    rounded: "{rounded.strip}"
    padding: "10pt 5pt"
  coverage-well:
    size: "24pt"
    backgroundColor: "{colors.action-blue}"
  category-swatch:
    size: "32pt"
  library-tabs:
    textColor: "{colors.action-blue}"
---

# Design System: Prescription Tracker for iPhone

## Overview

**Creative North Star: The blister pack**

A prescription row shows when to reorder and how many full days are left. Open it to see the estimated balance and seven wells representing the next seven days.

The overlapping blue heart appears on the welcome and privacy screens. Its source is `public/logo.png` at `6d631d9`, recorded in the Source field of both shipping PNGs.

**Key Characteristics**

- Order status expressed in words and a symbol.
- Full days of cover alongside the tablet count.
- Native navigation and forms that respect the system appearance.

## Colors

Use the `AccentColor` asset for actions, selected controls and covered wells. SwiftUI chooses between its two sRGB values as the appearance changes. Use the primary label colour at 76% opacity for supporting text. Let iOS draw the grouped backgrounds and separators.

The outlined blue cart marks a future order. The filled orange cart marks an order due today or overdue. The red exclamation mark signals exhausted stock. On the calendar, system blue marks deliveries, orange marks reorders and red marks last covered days. Always put the category name beside its coloured dot.

**The Status Rule.** Read the row without its colours. The order label and remaining supply must still explain what needs attention.

## Typography

Use SwiftUI text styles with Dynamic Type, leaving tracking and line height to iOS. The estimated balance uses a bold rounded `.largeTitle` with monospaced digits. Its unit and timing use a separate `.subheadline`. Use `.headline` for prescription names and reorder counts. The order date uses medium `.subheadline` in the list and `.headline` in detail.

Monospaced digits keep quantities easy to compare. Use `.footnote` for explanations and `.caption` for weekday initials, categories and photo counts.

## Layout

Keep Prescriptions, Calendar and Settings in that order. Each tab has its own navigation stack. Lists and forms own the section insets. The welcome screen scrolls and limits content width to 420 pt before padding. Use `ViewThatFits` so the unit and calendar legend can move below their neighbours at narrow widths.

## Elevation & Depth

Grouped surfaces, separators and faint fills distinguish sections without custom shadows. The app icon has its own shadow in Icon Composer. Covered wells use a blue gradient and a short diagonal highlight.

## Shapes

The strip has a 14 pt radius and a quaternary fill at 60% opacity. Each circular well sits in an equal-width column. Category labels have a 10 pt dot with a fine outline. Each colour swatch has a 44 pt square target and shows a checkmark when selected.

## Components

- **Entry points.** Use `.borderedProminent` for Sign In and the first prescription, and `.bordered` for Use This iPhone Only. Keep system states for focus and touch. Editors use sheets with Cancel and Save in the toolbar.
- **Order summary.** Show the number due and let the user switch between the due list and the full list. With nothing due, show the next order date if available.
- **Prescription row.** Pair the name with any photo count. Show category, order status and supply, then one optional line of notes. Group the row for VoiceOver. Make Log Delivery available from the trailing swipe, context menu, accessibility action and details.
- **Coverage strip.** Count seven days beginning tomorrow. With Differentiate Without Colour, replace the well highlight with a checkmark. Hide weekday initials at accessibility text sizes and announce the covered count once.
- **Delivery form.** Keep the field label visible beside the amount. Offer one, two or three packs and accept a custom quantity. Preview the balance and dates before saving. Explain invalid quantities inline, disable Save for them and confirm matching deliveries.
- **Delivery correction.** After saving, offer Undo in a bar above the tab bar for ten seconds. With VoiceOver on, keep it until the next delivery is logged. Tap an entry in the delivery history to reuse the delivery form for its date and amount, or to remove it after a confirmation. Keep the first logged values visible under a corrected or removed entry.
- **Calendar.** Put the legend and agenda below `UICalendarView`. Identify which estimates depend on a future delivery.
- **Sync.** Link the current status to Sync when a change needs attention. Name the affected record when known.

The HTML samples in `.impeccable/design.json` illustrate these tokens for a design viewer. The app uses SwiftUI and the asset catalogue.

## Do's and Don'ts

### Do

- **Do** keep “Last covered day” separate from “Reorder by”.
- **Do** allow units to wrap below the stock figure.
- **Do** indicate which estimates depend on a future delivery.

### Don't

- **Don't** use the seven wells as a dose log.
- **Don't** rely on colour alone for urgency or selection.
- **Don't** include scheduled deliveries in today’s balance.
