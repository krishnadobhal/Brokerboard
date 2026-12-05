# Screenshot baseline for the Tailwind migration

BEFORE set: `.shots/tw/before/` (60 PNGs, captured from the pre-migration styling, branch `tailwind` == master code).
Naming: `<state>[-textsize|-customtheme]-<light|dark>.png`. Window 1440x900 @ DPR 1.25 -> 1800x1055 PNGs.

## How to reproduce (AFTER run)
Harness: `.shots/tw/harness/` (capture.mjs, compare.mjs, fixtures/). It is NOT a repo dependency: it needs
`playwright-core`, `pixelmatch`, `pngjs` installed in a scratch dir (`npm i playwright-core pixelmatch pngjs`;
copy the three files + `fixtures/` next to that `node_modules`).

1. Run the real Tauri debug exe in an isolated WebView2 profile with CDP on 9222 (the user's own instance is untouched):
   `$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222"; $env:WEBVIEW2_USER_DATA_FOLDER="<tmp>\wv2data"; Start-Process src-tauri\target\debug\kafka-visualizer.exe`
   (it loads `http://localhost:1420/`, i.e. `pnpm dev` must be serving the working tree).
2. `node capture.mjs <outDir>`                       -> 44 base PNGs
   `node capture.mjs <outDir> --variant textsize`    -> 8 PNGs (font size 18)
   `node capture.mjs <outDir> --variant customtheme` -> 8 PNGs (fixture custom theme)
3. `node compare.mjs .shots/tw/before <outDir> <diffDir>` -> per-file diff %, largest differing region, PASS/FAIL, diff PNGs.
   PASS = <=0.1% differing pixels (pixelmatch threshold 0.1) AND every 8-connected differing region fits in 5x5.

## Determinism
- Demo backend data is wall-clock/random, so `snapshot` and `read_messages` IPC responses are recorded once and replayed from
  `harness/fixtures/` (`--record` re-records; never needed unless the IPC shape changes). `list_clusters` is answered from a
  fixture list, so the user's real saved clusters are never shown or modified.
- Live-tail polls get the one recorded 50-row page on the first poll after load, then empty pages.
- CSS transitions/animations are frozen and the caret hidden during capture only.
- Noise floor measured: two full runs self-diff 44/44 at 0.000%; textsize and customtheme variants self-diff 0.000%.

## States (name -> how it is reached; all demo cluster `demo` unless noted)
| state | how |
|---|---|
| connect-empty (variants) | no saved clusters; "No saved clusters yet." |
| connect-with-saved | 3 fixture clusters listed |
| connect-error | click Connect on fixture `unreachable` -> real "unknown cluster" alert |
| flow-loaded (variants) | Open demo cluster; wait for Flow graph |
| flow-skeleton | `snapshot` never answered -> "Loading cluster" skeleton |
| flow-hover-topic | flow-loaded + hover heading `orders` (edge highlight/dim) |
| badge-flow | flow-loaded (fixed bottom-left "Read-only" badge; kept as a separate file) |
| clusterswitch-focused | flow-loaded + focus on the Cluster `<select>` (native popup not capturable) |
| messages-loaded | `kv.last`=orders/0 remembered, 200 rows loaded |
| messages-skeleton | snapshot hung, "Loading…" skeleton rows |
| messages-selected (variants) | messages-loaded + click 6th row -> detail pane |
| messages-search | filter box "PAID" (filtered) |
| messages-groups | orders/0 with consumer-group dots, dividers, gaps |
| messages-tail | "Live tail" toggled on, wait 2.5 s |
| settings-appearance (variants) | Settings dialog, Appearance group |
| settings-custom-theme | Appearance + "Create theme" editor open |
| settings-flow / -messages / -data-display / -connection / -advanced / -about | Settings dialog sidebar groups |

Variants flagged "(variants)": connect-empty, flow-loaded, messages-selected, settings-appearance.
Not captured (not capturable / not a distinct state): native `<select>` dropdown popup, dialog `::backdrop` is visible in
all settings-* shots (it dims the page behind).
