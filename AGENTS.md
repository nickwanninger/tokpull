# Agent guide: tokpull desktop

This folder is a standalone project. It will move to its own repository. Do not import or reference files outside `app/`. The parent folder holds the original Python tool, which is the reference for pipeline behavior.

Read `README.md` for what the app does. This file tells you how to change it safely.

## Layout

| Path | Contents |
| --- | --- |
| `core/` | Rust pipeline crate `tokpull-core`. No Tauri dependency. |
| `core/src/summary.rs` | Scan, reconciliation, and aggregation (port of `build_summary` and `reconcile_claude`). |
| `core/src/pricing.rs` | LiteLLM prices, overrides, aliases, per-request estimates. |
| `core/src/run.rs` | One sync: lock, rsync/SSH pulls, source indexes, summary, database. `RunReport` and `LogEvent`. |
| `core/src/config.rs` | `config.toml` format (`Config`) and validation (`Config::resolve`). |
| `core/src/database.rs`, `core/src/usage_schema.sql` | `usage.db` writer and schema. |
| `core/src/export.rs`, `core/src/export/*.py` | OpenCode and Hermes exporters. Rust for local databases; the Python scripts run on remote hosts over SSH. |
| `core/src/session_files.rs` | Find and read the files of one session for the transcript view. |
| `core/src/bin/tokpull.rs` | CLI for tests and scripts. |
| `src-tauri/src/core.rs` | App state, scheduler thread, log buffer. |
| `src-tauri/src/commands.rs` | Commands the web view calls. Register new ones in `lib.rs`. |
| `src-tauri/src/tray.rs`, `popover.rs`, `keychain.rs` | Menu bar item and its popover window (label `today`); API key in the Keychain. |
| `core/src/today.rs`, `src/components/today/` | Popover data (today and the last 7 days from `usage.db`) and its page. `src/main.tsx` picks the page by window label. |
| `src/` | React dashboard. `src/lib/native.ts` is the only bridge to the shell. `src/components/app/` has the Sync and Settings screens. |
| `src/lib/transcript/` | Adapters from Claude, Codex, and Pi files to one message format. `src/components/sessions/transcript-*.tsx` shows it. |
| `src/components/ui/{trace,code-block,message,bubble}.tsx`, `src/styles/shadcn-utilities.css` | shadcn AI Elements parts, copied from the `radix-vega` style (the project style `new-york` does not have them). The CSS file holds the variants and utilities they need. |
| `tools/diff_databases.py` | Table-by-table comparison of two `usage.db` files. |
| `update.sh` | Build and install to `/Applications`. |

## Commands

```sh
bun install
bun run typecheck                  # TypeScript
bun run test                       # UI tests and core tests
cargo build -p tokpull-app         # shell compile check (fast)
./update.sh                        # release build, install to /Applications, reopen if it was open
./update.sh --no-open              # install only
```

After a change the user should see, run `./update.sh`. It reopens the app only if it was open. Report what the script printed.

## Rules

### User data

- The app's data is in `~/Library/Application Support/dev.tokpull.desktop/` (config, collected sessions, database, logs). It is the user's real data. Do not delete, move, or rewrite it. Do not run a sync against it to test a change.
- To test the app or the CLI, use a temporary data folder: `tokpull --data-dir <tmp>`, or start the app binary with `HOME=<tmp>`. The shell finds the data folder from `HOME`.
- Do not change the user's crontab, Keychain entries, or SSH settings.
- Session files can contain credentials and private code. Do not print their contents into logs or reports.

### UI work

Build the change, then hand it to the user for feedback. Do not drive the UI with a browser, Puppeteer, or screenshots. `bun run typecheck` and `bun run build` must pass.

### Pipeline changes need evidence

The pipeline numbers are spend figures. A subtle change can move them without an error. Before and after a change to `core/src/summary.rs`, `pricing.rs`, `records.rs`, `time.rs`, `money.rs`, or `models.rs`:

1. Build a database from the same session files with the old code and the new code. Use a temporary output path and `--summarize-only --offline`.
2. Compare them with `tools/diff_databases.py`.
3. Explain every table that changes. An unexplained change is a bug.

Example (the collected sessions are read only; the output goes to a temporary file):

```sh
cargo build --release -p tokpull-core
D="$HOME/Library/Application Support/dev.tokpull.desktop"
./target/release/tokpull --config "$D/config.toml" --sessions "$D/sessions" \
  --database /tmp/after.db --summarize-only --offline
python3 tools/diff_databases.py /tmp/before.db /tmp/after.db
```

`--summarize-only` takes the same lock as a sync. If the app syncs at that time, the command stops with "another sync uses …". Run it again.

The port matched the Python tool on all 21 tables. Keep that parity unless the user approves a change. Two differences are intended: dates use the IANA zone with daylight saving time, and the app does not poll live Codex limits.

### Behavior that depends on order

`summary.rs` follows Python dict order where order changes output:

- `observations` is an `IndexMap`. A replaced key keeps its position.
- Removals are deferred: `reconcile_claude` sets `removed`, then `retain` runs. Do not use `swap_remove`.
- Files are scanned in component-wise path order (`PathBuf` sort). Record numbers count only object records.

Money uses `rust_decimal`. `money::dollars` copies Python `Decimal(str(value))`. Do not compute costs in `f64`; convert only at output with `round12`.

### Schema and config changes

- `usage_schema.sql` is shared by the Rust writer and the UI (`src/lib/usage-db.ts`, `src/lib/usage-db.test.ts`). Change all three together. Increase `PRAGMA user_version` when the UI must reject an old database.
- A new config field needs: a field in `core/src/config.rs` with a serde default (old files must still load), validation in `Config::resolve`, the TypeScript type in `src/lib/native.ts`, a control in `settings-view.tsx`, and a test in `config.rs`. `deny_unknown_fields` is on, so an older app rejects a file with a field it does not know.
- `Config::save` validates before it writes. Never write `config.toml` without it.

### Shell

- The scheduler runs syncs on one background thread at utility priority. Do not run a sync or file I/O on the main thread or in a command handler. Send work to `Core::request`.
- New events go through `AppHandle::emit` with the `sync://`, `db://`, or `config://` prefixes. Listen in `src/lib/native.ts`.
- The window hides on close; the app stays in the menu bar. `Quit` in the menu ends the app.
- External programs come from `core/src/tools.rs`, which adds Homebrew and user folders to PATH. A GUI app has a short PATH; do not depend on the inherited one.

## Before you finish

- `bun run typecheck`, `bun run test`, and `cargo build -p tokpull-app` pass with no new warnings.
- Pipeline changes: the database comparison and an explanation of each difference.
- `README.md` is current if behavior, files, or settings changed.
- Install with `./update.sh` if the user should see the change.
- Do not commit unless the user asks.

## Writing style

The user wants ASD-STE100 Simplified Technical English in docs, comments, UI text, and commit messages: one term per meaning, simple tenses, noun groups of three words or fewer, and no filler or marketing words.
