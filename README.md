# tokpull desktop

A macOS app that collects coding agent sessions from this Mac and SSH hosts, then shows cost and token use in a dashboard. It does the collection, the analysis, and the database work itself. No cron job, Python, or uv is necessary.

## Parts

- `core/`: the pipeline in Rust. It pulls local and SSH sources into a compressed Zstandard archive, exports OpenCode and Hermes databases, reconciles usage, prices it, and writes `usage.db`. It also has a `tokpull` command for scripts and tests.
- `src-tauri/`: the app shell (Tauri 2). It has the sync scheduler, the menu bar item, the Keychain access, and the commands for the web view.
- `src/`: the dashboard (React, Tailwind, Recharts, sql.js), plus the Sync and Settings screens.

## Build

Requirements: Rust, Bun, and Xcode command line tools.

```sh
bun install
bun run app          # development window with hot reload
./update.sh          # install the optimized local build in /Applications
./update.sh --release  # install the smaller release build
bun run app:build    # target/release/bundle/macos/tokpull.app and a .dmg
bun run test         # UI tests and core tests
```

The local build uses incremental compilation and skips link-time optimization. The first build creates a cache in `target/local`. Later builds reuse it. Both install options reopen the app if it was open. Add `--no-open` to leave it closed.

The build is not signed. To open an unsigned build the first time, right-click the app and choose **Open**.

## Use

- Press **⌘,** (Command–comma) to open Settings from the dashboard or the menu bar popover.
- Press **⌘+** or **⌘=** to zoom in, **⌘−** to zoom out, and **⌘0** to reset to 100%. Each step changes the zoom by 10 percentage points from 50% to 200%. The dashboard keeps its zoom level after you quit. The menu bar popover stays at 100%.
- Drag the open area of the title bar to move the window. Use the sidebar to switch views. Use the sidebar button to collapse the sidebar. Choose **Light**, **Dark**, or **System** in **Settings**.
- Closing the window keeps the app in the menu bar; syncs continue.
- View controls keep their values when you switch pages or hide the dashboard. For example, Benchmarks keeps your axes, model selection, and zoom until you quit the app.
- **Left click** the menu bar icon for a popover with today's spend and the last 7 days: tokens, cache hit rate, sessions, a bar for each day, and spend by harness. Spend is recorded plus estimated cost, and the numbers are as new as the last sync. **Right click** for the menu: the last sync, **Sync Now**, **Open Dashboard**, and **Quit**.
- **Settings** edits `config.toml`: the schedule, machines, custom sources, subscriptions, price overrides, program paths, and the time zone. The app validates each change before it saves. You can also edit the file directly in Settings.
- **Sync** shows the current run, the last report per source, a live log, and the external programs that the app found.
- **Open at login** starts the app in the menu bar without a window.
- Tokpull excludes automatic Codex safety reviews from all usage reports. It identifies these sessions by the `guardian` subagent marker in Codex metadata. The collected files stay on disk. The next sync applies this rule to the full history.
- Antigravity CLI sessions (`~/.gemini/antigravity-cli/brain`) and Orca Antigravity sessions (`~/Library/Application Support/orca/agy-sessions`, `~/.config/orca/agy-sessions`) are opt-in via the `antigravity` agent on each machine in **Settings**. Sync collects only `transcript_full.jsonl` files, so duplicate `transcript.jsonl`, `chunks/`, and non-transcript files do not enter the archive. Tokpull separates trailing effort suffixes (such as `-high`) from Antigravity model names into thinking effort, and matches unprefixed Gemini models against `gemini/` LiteLLM price entries. Antigravity desktop `.pb` conversation files are not supported.
- **Spend over time** and **Model share** show each model that has spend in the selected range. Known models use their provider color family with distinct shades per model; other models use all-time spend rank colors. Hover over the chart to see model names, provider icons, and spend. Select a model in **Filters** to show only that model.
- In **Models**, **Cache hit rate** shows the share of prompt tokens read from cache for each model. The chart uses up to 35 points and selects how many hours or days each point covers. Hourly points use timestamped usage in the summary time zone. The chart uses daily counts if hourly counts are unavailable. Hover over a point to see its time range. Click a point to filter to that model.
- In **Overview**, the daily calendar shows the full history and dims days outside the date range. The totals above the calendar use the date range. The **Tokens** tile shows the full count with commas. Click a day to show its hourly spend without changing the date range. A one-day range also selects a day in the strip. The calendar outlines the day shown in the strip. Hover over an hour to see its spend. The red line marks the current time on **Today**. The strip uses the summary time zone and splits daily spend by hourly request count.
- **Activity** shows a centered view with stacked fixed-size calendars for all harnesses and each harness. Each calendar displays a fixed number of weeks that fits the available width, with earlier/later controls when history spans more than one window. Claude Code, Codex, and Antigravity appear first, followed by other harnesses by the selected metric (tokens, spend, requests, or sessions). Each row has a compact info block with a color gradient bar beside its calendar and can collapse or expand; Hermes starts collapsed. Days outside the date range are dimmed while totals use the date range. Hover over a day to highlight it across all harnesses, mark its rank on each gradient bar, and update the compact per-harness hourly spend breakdown live. Click a day to pin it in the hourly breakdown without changing the date range. Click a harness name to filter. Below the calendars, **When you work** uses color to show requests by weekday and hour in the summary time zone. The week view marks 9 AM, noon, and 5 PM. Hover over an hour to see its request count.
- **Model mix by hour** blends green for GPT, coral for Claude, and blue for other models. It splits each model's daily spend across hours by request count. Spend with no matching hourly requests does not enter the chart.
- Hover over or click the spend strip in the title bar to open the date slider. The strip outlines the selected dates. The dashboard updates when you release the slider. Open **Filters** to select a host, harness, model, or spend mode, or to include undated usage.
- **Sessions** lists each session with spend, tokens, and cache hit rate (cache read ÷ all prompt tokens). Click a row to open the transcript: messages, thinking, tool calls with their input and result, edit diffs, and Claude subagents. The view also has a search inside the session.
- **API Prices** shows rates from the local LiteLLM cache and your overrides in USD per million tokens. Search model IDs or names from your usage. Sort by release date, selected token usage, mix cost, input rate, output rate, or name. Release dates come from the Artificial Analysis cache when a model matches.
- In **API Prices**, select a service, context range, and cache write duration. Each model has a row of price dots on a shared log scale. Switch to **Linear scale** for an axis that starts at zero. The axis fits the rates on the current page. Drag the overview at the right to scroll or jump to another page. Hover over a dot for its full rate. Pin up to four models and choose **Compare models** to see how the output and cache shares affect cost. Choose **Use my token mix** to use the dashboard filters.
- **What If** estimates what each model would cost for the same input, output, and cache token counts in the dashboard filters. Compare the estimates with selected spend or search for a model. The estimates use current standard rates for the base context tier. Cache tokens use the regular input rate when the catalog has no separate cache rate.
- **Benchmarks** uses the available window height for the chart. Scroll down for model usage and score history. Compare cost or release date, select an index, and search or select families in the model sidebar. Use **Highlight** to find plotted names. Hover over points, effort lines, or labels for details. Use **Drag to zoom** to select an area, or pinch or hold ⌘/Ctrl and scroll to zoom at the pointer. Drag to pan after zoom. The **Pareto line** marks cost and score leaders. In the release date view, the **Record line** marks new highs for the selected Y axis.
- When you select a date range, **Benchmarks** dims chart points for models released after the end date. The model sidebar dims a family when all its listed variants came out after that date.
- In **Benchmarks**, click **Reload benchmarks** to fetch scores from Artificial Analysis and rebuild the dashboard from collected files. This requires an API key and is unavailable in offline mode.

### Transcripts

The app does not copy conversations into a database. When you open a session, it reads that session's collected files and converts them in memory (`src/lib/transcript/`, one adapter per format). Nothing is kept after you close the view.

- Agent text renders as Markdown (GFM). Code, tool input, and output use highlighted code blocks (Shiki, loaded on first use). Links do not open, and remote images do not load.
- Antigravity, Claude, Codex, and Pi have transcripts. OpenCode and Hermes sources hold usage rows only.
- The app finds the files by the session ID in the file path, including `" 2"` copies and Claude `subagents/` files.
- Claude and Pi sessions are trees. The view shows the newest branch and marks where a rewind left other branches.
- Open a session from **Sessions** or **Projects**. Each session has a page at `#/sessions/<harness>/<id>`. **Back** returns to the previous view and its filters.
- **Recent sessions** lists sessions by start date within the dashboard filters. Select a session to switch conversations. Search by folder, branch, host, harness, model, or session ID. The sidebar button hides the list. **Back** returns to the original list after any number of switches.
- Select a tool summary to see the calls. Open a call to see its input, result, diff, or subagent. **Context** shows injected messages, including Claude XML. **Thinking** shows recorded reasoning. Search includes both and tool results.
- **Profile** shows one bar per assistant response, from oldest to newest. Select cost, prompt tokens, output tokens, cache hit rate, tool activity, or subagent usage. Hover to inspect a response. Click or use the arrow keys to go to it. **Peak** selects the highest value. Red marks errors. Orange marks the first response after compaction. Result size counts text characters and excludes images.
- Session totals come from `usage.db`. The profile uses the session files. It shows recorded response costs when available. Otherwise it estimates cost from current standard rates and prompt size. Missing cache rates use the input rate. A dash indicates missing data. Subagent costs appear separately. Claude totals can include extra requests for titles and compaction.

### Files

All data is in `~/Library/Application Support/dev.tokpull.desktop/`:

| Path | Contents |
| --- | --- |
| `config.toml` | Settings |
| `sessions/` | Compressed session archive (`.zst` hot files, `.tokpull/packs/*.tpk` solid cold packs, `.tokpull/archive.db` index) and price and benchmark caches |
| `usage.db` | The dashboard database. Each sync replaces it atomically. |
| `logs/sync.log` | Sync log (5 MB, one old copy) |
| `last-run.json` | The last sync report |

Session files can contain credentials and private code. Protect this folder.

The Artificial Analysis API key is in the macOS Keychain (service `dev.tokpull.desktop`). It does not enter `config.toml`, the caches, or the database.

### External programs

- `ssh` with key access for remote machines.
- `python3` on each **remote** host. Local sources need no Python or rsync.

A macOS app starts with a short PATH. The app searches Homebrew, `~/.local/bin`, and the system folders. Set exact paths in **Settings → Programs** if necessary.

### Import from a tokpull.yaml setup

**Settings → Data → Import** converts `tokpull.yaml`, moves `ARTIFICIAL_ANALYSIS_API_KEY` from `.env` to the Keychain, and imports the `sessions/` folder into the compressed archive (preserving modification times). The old setup is not changed. After the import, remove the old cron job so that two tools do not pull the same hosts.

## Changes from the Python tool

The pipeline is a port of `tokpull.py`, `benchmarks.py`, `usage_database.py`, and the exporters. The rules for reconciliation, pricing, and verification are the same. Differences:

- **Time zone.** Without a `timezone` setting, Python used the current UTC offset for all dates, so summer activity moved by one hour in winter. The app uses the system IANA zone with daylight saving time. `summary_run.timezone` contains the IANA name.
- **Codex limits.** The app does not poll `codex app-server`. The Limits view uses the `rate_limits` blocks in collected Codex logs and old `limits.jsonl` rows. It also shows the API-rate spend on `gpt-` models in each weekly window, and that spend scaled to 100% of the window.
- **Config.** TOML replaces YAML. New fields: `[sync]`, `[tools]`, and `enabled` on machines and sources. The output folder and the price cache path are fixed.

## Parity check

`tools/diff_databases.py` compares two `usage.db` files table by table (rows as multisets, REAL values to 9 decimal places, JSON columns parsed). To compare with the Python tool on the same data:

```sh
cargo build --release -p tokpull-core
./target/release/tokpull import-yaml ../tokpull.yaml > /tmp/config.toml
(cd .. && uv run tokpull.py --summarize-only --offline-pricing)
./target/release/tokpull --config /tmp/config.toml --sessions ../sessions \
  --database /tmp/rust.db --summarize-only --offline --timezone Etc/GMT+5
python3 tools/diff_databases.py ../dist/usage.db /tmp/rust.db
```

Use the fixed-offset zone that Python used (here `Etc/GMT+5` for EST) to compare dates exactly.
`OPENCODE_DB=~/.local/share/opencode/opencode.db cargo test -p tokpull-core --test export_parity` compares the OpenCode exporter with the Python script.
