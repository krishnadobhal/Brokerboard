# Brokerboard design rules

These are the rules for how Brokerboard looks, reads and behaves. They cover
the frontend in `src/`. Every UI change follows them, whoever writes it: a
maintainer, a first-time contributor or a coding agent.

They are rules, not suggestions. A reviewer can point at a section number and
ask for a change. If a rule stops you from doing the right thing, change the
rule in the same commit and say why in the message. Don't quietly break it.

Older code doesn't all follow these rules yet. New and changed UI does. Fix
what you touch as you go; don't restyle the app in sweeps.

[`RULE.md`](RULE.md) holds the build and test quirks, and
[`docs/FRONTEND.md`](docs/FRONTEND.md) the component and test details. This
file is the look and the behaviour. Several rules are enforced by tests;
[section 14](#14-what-the-checks-enforce) lists them. The rest rely on review.

## 1. Principles

1. **Calm and safe.** Brokerboard watches Kafka; writes are off by default
   and only writes after the user turns on Allow writes and starts the action
   (produce or delete a consumer group). The resting screen is quiet: nothing blinks
   or competes for attention unless something is actually wrong.
2. **One product.** A new screen looks like it was always there. Use the
   tokens, components and words that already exist. A one-off style is a bug.
3. **Data first.** Topics, lag and messages are the content. Chrome stays thin
   and gets out of the way.
4. **Name it, don't explain it.** A good label beats a paragraph. If a control
   needs a sentence of help text, rename or redesign it first.
5. **Every state is designed.** Empty, loading, error, long names, a narrow
   window, light and dark, animations off. Nobody ships only the happy path.
6. **Everyone can use it.** Keyboard, screen readers and reduced motion are
   part of the design, not a follow-up.
7. **Safe by default.** Passwords live in the OS keychain only. Anything that
   could write to a cluster is explicit and says so.

## 2. Where things go

The app has a title bar, a 48px icon sidebar (Flow, Cluster, Topics, Consumers), the
screens (Connect, Flow, Cluster, Topics, Consumers, Messages) and one Settings
dialog. Consumers is the single home for group details and delete. Put new things
where they belong instead of adding new places.

- **A new top-level view is a sidebar icon.** Add it to `View` and `ICONS` in
  `src/components/Sidebar.tsx`, with a tooltip label. Don't add tabs or a
  second nav.
- **Settings live in the Settings dialog**, in the group that matches their
  screen (Appearance, Flow, Messages, Data display, Connection, Advanced).
  Don't add a second home for the same setting.
- **No new settings without a reason.** Prefer a good default. A setting is for
  a choice people really differ on (theme, time format), not for every number.
- **Writes are explicit.** Producing (`ProduceDialog`) and deleting a consumer
  group are the only writes, both behind the Allow writes setting (default OFF)
  and the `write()` helper in `src/lib/api.ts`. Never add a hidden or automatic
  write. Any badge about writes stays truthful.
- **Don't hide everyday actions.** What most people do (open a topic, filter,
  switch cluster) is one or two clicks from the screen they are on.
- **Flow stays mounted** behind Messages so its poll and hover state survive
  Back. Keep new screens cheap to leave mounted or cheap to remount.

## 3. Colour

Every colour comes from a token. Tokens are CSS custom properties in
[`src/styles/base.css`](src/styles/base.css), bridged to Tailwind in
[`src/styles/tailwind.css`](src/styles/tailwind.css), and rewritten at runtime
by `applyAppearance` in [`src/utils/themes.ts`](src/utils/themes.ts). Use
them through utilities (`bg-panel`, `text-muted`, `text-bad`).

| Job | Tokens |
|---|---|
| Surfaces | `bg` (page), `panel` (cards, fields' outer surface), `track` (filled inputs, switch off), `chip` / `chip-off` (selected and quiet fills) |
| Text | `text` (primary), `muted` (supporting, hints, placeholders), `on-accent` (text on an accent fill) |
| Lines | `--bar-border`, `--pill-border`, `--card-border`; `card-hover` for a hovered border |
| Accent | `accent` (selection, focus, links, the on state), `sel` / `seltext` (text selection) |
| Status | `ok`, `warn`, `bad` |
| Shadow | `--shadow`, `--knob-shadow` |

Rules:

- **A theme is eight colours per mode:** `bg`, `panel`, `text`, `muted`,
  `accent`, `ok`, `warn`, `bad`. Everything else is derived from them in
  `tokens()`. A new token is derived there; it is not a ninth colour in every
  theme.
- **No raw colours.** No hex, `rgb()` or Tailwind palette classes in
  components. A theme can't restyle them. Mix with `color-mix(in srgb, var(--x)
  N%, ...)` when you need a tint.
- **Light and dark both work.** Dark follows the system unless Settings forces
  a scheme. Surfaces step up: `bg` < `panel` < `track` / `chip-off`. Check both
  modes, and at least Classic plus one other theme.
- **Text on an accent fill uses `on-accent`,** never plain white or black.
- **Hierarchy comes from `text` and `muted` and from size,** not from extra
  opacity or a third grey.
- **Status colours mean status.** `ok` is healthy or connected, `warn` is
  approaching a threshold, `bad` is an error or over the limit. Never decorate
  with them. Pair colour with a word or shape; colour alone is not the signal.
- **Accent is rare.** Selection, focus and the on state. One accent-filled
  control per view at most (the primary button is a `text` / `bg` inversion, not
  an accent fill).

## 4. Type

Fonts are `Geist` and `Geist Mono`, bundled with `@fontsource`. The person can
switch to the system fonts in Settings, so components never set `font-family`.
Use `font-ui` and `font-mono`. Code, keys, offsets, payloads and hex are
monospace.

Sizes are tokens (`--fs-*`), used as `text-xs`, `text-base` and so on. The
body is 14px (`text-lg`). The Font size setting scales the whole app by zoom,
so never size text in `vw` or `vh` without dividing by `--zoom`.

| Token | Size | Use |
|---|---|---|
| `3xs` / `2xs` | 10 / 11px | Tiny badges, sidebar sub-labels. Nothing smaller |
| `xs` | 12px | `small` hints, meta, field labels |
| `sm` / `base` | 12.5 / 13px | Dense UI: rows, buttons, table cells |
| `md` / `lg` | 13.5 / 14px | Body text (`lg` is the page default) |
| `title` | 15px, 600 | Section titles (`h3`), the brand |
| `xl` and up | 17 to 28px | Dialog and hero titles, large numbers |
| `display` | 26px, 600 | `h1`, once per screen at most |

Rules:

- **No `text-[Npx]`.** Use a token. If none fits, add one to `base.css` and
  `tailwind.css`, not a one-off.
- **Three weights:** 400 for text, 500 for labels and buttons, 600 for titles.
  No 700 except `b` on a value that must read as a value.
- **Sentence case** for titles, buttons, labels and menu items. No ALL CAPS and
  no Title Case.
- **Titles and rows stay on one line.** Truncate with ellipsis and keep the
  full text reachable (`title` attribute, tooltip or the opened view). Body
  text wraps. Long errors use `overflow-wrap: anywhere`.
- **Numbers that change in place** (lag, rates, counters) use `tabular-nums` or
  the mono font so they don't jitter.
- **Headings track tight:** `h1` at -0.02em, `h3` and the brand at -0.01em, set
  in `base.css`. Don't track other text.

## 5. Shape

Radii come from two tokens and a short list of fixed steps. Use the class for
the element's job; don't invent a value.

| Element | Radius | Class |
|---|---|---|
| Buttons, pills, chips | `--pill-r` (8px) | `rounded-pill` |
| Fields | 8px | `rounded-[8px]` (via `Input`, `TextField`) |
| Cards, inspector, nav buttons | `--radius` (12px) | `rounded-card` |
| Popovers | 10px | `rounded-[10px]` (via `Popover`) |
| Dialogs | 14px | `rounded-[14px]` (via `Modal`) |
| Switch, scrollbar thumb, round dots | full | `rounded-[99px]` |

- **No other values.** No `rounded-[7px]` or `rounded-[6px]` on a new element.
  Pick the step for its job, or reuse the component that already has it.
- **A nested shape is no rounder than its container.** A field (8px) in a card
  (12px) is right; a 12px card inside a 10px popover is not.
- **Window panes have no radius.** The title bar and sidebar sit flush.

## 6. Space and layout

- **Explicit pixel spacing in even steps.** The codebase writes `px-[14px]`,
  `gap-[8px]`. Use 2, 4, 6, 8, 12, 14, 16, 24 and 28; don't introduce odd
  values like 5 or 7 in a new component.
- **One inset per surface.** Everything in a card or dialog starts at the same
  left edge and ends at the same right edge. Cards use `16px / 14px`.
- **Fixed chrome:** title bar 36px, sidebar 48px wide, nav buttons 36px square.
  The body clears the title bar with `padding-top: 36px`; screens clear the
  sidebar with `pl-[48px]`. Don't re-measure them; extend the layout.
- **Control heights follow the shared components.** Buttons and fields get
  their padding from `Button`, `Input` and `TextField`. Don't set a height on
  them.
- **Group with space before lines.** Add a divider only where space alone can't
  separate groups. Never a divider under a heading.
- **No cards inside cards.** If a card needs sections, use spacing and a label.
- **Design for a normal desktop window and check it narrow.** Nothing may clip
  or overlap at the smallest window the app allows. Wide tables scroll inside
  their own container, never the page.
- **Use `fixed` and `z-index` sparingly.** The stack today: sidebar 100,
  popovers 2000, title bar 3000. A new layer goes in that order, with a reason.

## 7. Icons

- **Inline SVG, no icon library.** Icons are small outline SVGs on a 24px
  viewBox with `fill="none"` and `stroke="currentColor"`, so they take the text
  colour and every theme. Don't add an icon dependency, an icon font or emoji.
- **Sizes:** 20px in the sidebar, 16px in the title bar brand, 14px beside
  small text, 12px in the window controls. Stroke 1.5 to 1.6 on 14 to 20px
  icons.
- **Icons are bare.** No tinted square or circle behind them.
- **Decorative icons get `aria-hidden="true"`.** An icon-only button needs an
  `aria-label` from `t()`, and a `Tooltip` when the meaning isn't obvious.
- **One icon, one meaning.** Don't reuse an icon for a different action.
- **The Brokerboard mark** (`Mark` in `src/screens/Flow.tsx`) is the product's
  only logo. Don't recolour or redraw it.

## 8. Surfaces and depth

- **Only floating things cast shadows:** popovers, tooltips and dialogs. Cards
  in the page are flat with `--card-border`, plus the faint `--shadow` that is
  `none` in dark mode.
- **Borders come from tokens:** `--bar-border` for bars, `--pill-border` for
  controls, `--card-border` for cards. Don't write `1px solid #...`.
- **A dialog dims the page behind it** with its `::backdrop` (a 45% black mix)
  and nothing else dims the app.
- **Banners are inline.** An error banner is a `bad` tint
  (`color-mix(in srgb, var(--bad) 10%, var(--bg))`) with a `bad` text line
  and a matching border, directly above what failed.
- **Toasts report what happened off-screen.** Use `toast.error / warning /
  success / info` from `src/lib/toast.tsx` (sileo, top-centre, tinted dark fill)
  when an action finishes or fails somewhere the user is not looking: a
  background call that fails, a copy, export, save, delete or replay result.
  Title says what happened (a `toast.*` key), description carries the error.
  Errors that belong to a form or panel stay inline; a toast adds to them, never
  replaces them. A repeating failure (a poll) toasts once per streak. No toast
  for something the screen already shows changing.

## 9. Components

Reuse what exists. If something is missing, add it once to
`src/components/` and use it everywhere, rather than styling a one-off.

| You need | Use |
|---|---|
| A button | `Button` with `variant` `default`, `primary`, `danger` or `small` |
| A card | `Card` or the `CARD` class string |
| A text field | `TextField` (outlined, `pill` or compact, `mono`), `Input` (filled), `Search` |
| A labelled control | `FormField` |
| A dropdown | `Dropdown`; never a native `<select>` |
| A switch | `Switch` |
| A dialog | `Modal` (native `<dialog>`: inert page, focus trap, Esc, backdrop click) |
| A floating panel | `Popover` |
| A table | `Table` (sticky header via `head`, offset below the 60px TopBar), `Th`, `Td`, `GroupRow` in `src/components/Table.tsx`; never a raw `<table>` |
| The top bar | `TopBar` once in `src/App.tsx` (sticky, cluster switch, live pill, Settings); a screen adds controls with `TopBarSlot at="start"\|"end"`, never its own header |
| A hover hint | `Tooltip`, `TooltipTrigger`, `TooltipContent` |
| An empty message | `EmptyState` |
| An inline error | `ErrorText` |
| A toast | `toast.*` in `src/lib/toast.tsx` |
| Loading placeholder | `Skeleton` |
| Settings rows | `Row`, `Pick`, `Num`, `Seg` in `src/screens/Settings.tsx` |
| Cluster picker | `ClusterSwitch` |
| Backend calls | typed wrappers in `src/lib/api.ts`, never `invoke` in a screen |
| Settings values | `useSettings()` / `setSettings()`, never `localStorage` directly |

Pure logic (formatting, parsing, thresholds) stays out of components, in
`src/utils/`. If a pattern appears twice, extract it.

## 10. Motion

Motion explains a change. It never decorates.

- **Short and quiet.** Transitions are 150ms on colour, background and
  position (`Switch` knob, checkbox). Menus and popovers fade in over 140ms
  (`dd-in`) and settle from about 98%. Nothing scales in from zero.
- **No long animations.** Keep every one-shot under 300ms. Don't animate
  layout; the only exception is the collapsing panel (`extra-open` and
  `extra-close`).
- **Loops only for something live.** The skeleton shimmer and the connected
  pulse are the loops. Never animate something just to draw the eye.
- **Animations off means off.** Settings > Animations sets
  `html[data-anim="off"]`, and `base.css` kills every animation and transition
  under it. Put new keyframes in `base.css` so that rule covers them.
- **Respect reduced motion.** Anything not caught by `data-anim` is gated on
  `prefers-reduced-motion: reduce`.

## 11. Words

The words are part of the design. Write the way a calm colleague talks.

- **Sentence case, short sentences, no exclamation marks.** No marketing
  excitement.
- **Buttons say what they do:** "Connect", "Add cluster", "Delete rule". Not
  "OK", "Submit" or "Yes".
- **Errors say what happened and what to do next.** Backend errors arrive in
  English; map them to a key on the frontend and show a sentence, not a raw
  code. Never blame the person.
- **Use Kafka's words.** "Topic", "partition", "offset", "consumer group",
  "broker", "lag", "ISR". Never rename them and never translate them.
- **Show values, not explanations.** "Lag over 2,000" beats a sentence about
  lag. Empty states are one line ("No saved clusters yet.") with the action
  next to it.
- **Never promise.** No "coming soon" and no teasers for unbuilt features.
- **Use "…" (one character)** for work in progress ("Connecting…") and for a
  command that asks for more before acting ("Add cluster…"). No "...".
- **Every string goes through `t("area.key")`** with its English in
  `src/locales/en.json`, sorted by key. Components that render `t()` call
  `useLocale()`. Add the key, then `pnpm i18n:gen <code> "<Language>"` for every
  pack. A placeholder is never the only label: a field has a visible label or an
  `aria-label`.
- **Don't translate:** Kafka terms, payloads, JSON/hex/CSV, cluster names.

## 12. States

Before a UI change is done, it handles each of these:

- **Default, hover, focus-visible, pressed, disabled.** Disabled controls use
  `opacity: 0.5` and `cursor: default`, and drop their hover. Say why when the
  reason isn't obvious.
- **Loading.** Keep the layout steady. A `Skeleton` or a visually hidden
  `role="status"` line (`sr-only`), not a spinner that shifts things.
- **Empty.** One line from `EmptyState`.
- **Error.** Inline, next to what failed, with `role="alert"`, and a way to
  retry or disconnect. A lost connection keeps the last data on screen and
  says it is retrying. Failures the user cannot see (background calls) also
  get a toast.
- **Long and odd content.** A 60-character topic name, 2,000 partitions, a
  binary or empty payload, a null key, a very large message. Virtualize or
  truncate; never freeze the UI.
- **Light and dark, animations off, a different font size, a narrow window.**

## 13. Accessibility

- **Never remove the focus ring without a replacement.** Controls show
  `outline: 2px solid var(--accent)` with a 2px offset on `:focus-visible`.
- **Everything works from the keyboard.** Dropdowns, dialogs, Search (Escape
  clears) and the sidebar are all reachable and operable. Tab never lands on
  something hidden.
- **Dialogs trap focus and give it back.** Use `Modal`; Escape and a backdrop
  click close it. Destructive confirmations don't run on a stray Enter.
- **Use the right role:** `role="switch"` with `aria-checked`, `aria-current`
  for the active nav item, `role="alert"` for errors, `role="status"` or
  `aria-live="polite"` for messages that appear on their own.
- **Every control has a name.** Icon-only buttons and bare inputs carry an
  `aria-label` from `t()`.
- **Contrast:** text 4.5:1 and borders and focus rings 3:1 on `bg` and `panel`,
  in light and dark, for every preset theme. Custom themes are the person's
  call.

## 14. What the checks enforce

| Check | Rule |
|---|---|
| `npx tsc --noEmit` | Types, including `t()` keys |
| `pnpm test` | Behaviour of every screen and component (Vitest, jsdom) |
| `src/locales/parity.test.ts` | Every pack has every key, and keys are sorted |
| `src/locales/usage.test.ts` | Every literal `t("key")` in code exists in `en.json` |
| `pnpm i18n:check` | Stale or missing translations |
| `src/components/Table.test.tsx` | Table renders headers, group rows and cells |
| `src/components/TopBar.test.tsx` | TopBar shows switch, live pill and Settings; slot content appears only while active |
| `src/components/Dropdown.test.tsx` | Dropdown behaviour and keyboard |
| `src/lib/settings.test.ts` | Settings and custom themes validate on load and write |
| `pnpm build` then `pnpm check:dist` | The production bundle is sound |
| `cargo test` in `src-tauri` | Backend, run by the pre-push hook |
| `.githooks/pre-commit`, `pre-push` | Typecheck and tests before commit and push |

Nothing automated checks colour contrast, hard-coded colours, the radius
scale or the font-size tokens yet. Those rely on review.

## 15. Before you commit a UI change

- [ ] It follows sections 1 to 13, or the commit changes this file and says why.
- [ ] Only tokens, the radius steps, the type tokens and existing components.
- [ ] Checked in **light and dark** and in at least two themes, with
      **Animations off**, and at a narrow window.
- [ ] Every state in [section 12](#12-states) handled.
- [ ] Works from the keyboard alone, and focus is visible throughout.
- [ ] New strings go through `t()` and every locale pack is generated;
      `pnpm i18n:check` passes.
- [ ] Test written first and seen failing, then green: `pnpm test` and
      `npx tsc --noEmit` (and `cargo test` if Rust changed).
- [ ] Screenshots use demo data, never a real cluster, topic or payload.
