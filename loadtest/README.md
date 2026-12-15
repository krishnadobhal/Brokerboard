# Load test

Real Kafka in Docker, a few million messages, then measure poll time, memory and UI frame rate.

## Requirements
- Docker with Compose (Docker Desktop on Windows/macOS, or Docker Engine) and either PowerShell (`.ps1` scripts, Windows) or a POSIX shell (`.sh` scripts, macOS/Linux). Every script exists in both forms and does the same thing; examples below show both.
- About 1 GB of free disk. Broker data is bind-mounted to `loadtest/data` (gitignored), so it lives wherever the repo does. Docker's own disk image lives wherever Docker is configured to keep it (Docker Desktop: Settings → Resources → Advanced → *Disk image location*).

## Run
```sh
./loadtest/fill.ps1                      # Windows (PowerShell)
./loadtest/fill.sh                       # macOS / Linux: up, topic `load` (6 partitions), 3M x 200 B, group `load-lagging` half behind
cd src-tauri
cargo test --release --test all load -- --ignored --nocapture   # poll time + memory, asserts the budgets in tests/all/load.rs
```
Tear down: `docker compose -f loadtest/docker-compose.yml down` (delete `loadtest/data` to reclaim ~1 GB).

## UI frame rate (manual)
The Rust test cannot see the webview. Run the app (`pnpm tauri dev`, or the installed build), connect to `localhost:9092`, press **Ctrl+Shift+F** for the fps overlay, then for 60 s:

1. leave the Flow screen open (2 s polling, lag-coloured curves);
2. open `load` partition 0, scroll the table end to end, jump to offset, turn on live tail.

Pass: ≥ 55 fps while scrolling, worst frame < 50 ms while idle on Flow.

## Extra topics

`./loadtest/topics.ps1` (or `./loadtest/topics.sh`) adds small topics of different shapes (`orders`, `payments`, `events`, `clicks`, `audit`, `notifications`, and an empty one) and consumer groups in different states: caught up, partly behind, spanning two topics, and barely started. Message values (`payloads.txt`) mix JSON, plain text and one very long line. Re-running it adds the messages again; topics are kept.

## Write rate

`./loadtest/write.ps1 -Rate 1000 -Seconds 60` (or `./loadtest/write.sh 1000 60`) writes at a fixed rate. In the app, topic `load` should show about that many msg/s on Flow (give it two polls, ~4 s), split roughly evenly over P0-P5, and the line gets thicker. Try 100, 1000 and 5000; when the script ends the rate must fall back to 0. The producer prints its own measured rate, which is the number to compare with.
