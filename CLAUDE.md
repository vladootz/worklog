# ai-worklog — project context

Local-only time & deliverables dashboard. It reads the session data Claude Code, opencode and pi
already write to disk, reconstructs work blocks from event timestamps, and turns them into
per-project / per-client hours plus AI-written deliverable bullets.

## Stack and the one rule that shapes everything

**PHP 8.2+ · SQLite · vanilla JS/CSS/SVG. Zero dependencies, by design.**
No Composer, no npm, no bundler, no CDN, no framework. If a task seems to need a package,
it does not — say so and stop rather than adding one. The charts, the date handling and the
DOM layer are all hand-rolled on purpose.

## Layout

| Path | Role |
| --- | --- |
| `ingest.php` | CLI entry point. Reads sources, writes `ai-worklog.db`, runs digests. **CLI only** — it refuses to run under a web SAPI. |
| `lib/Config.php` | Every tunable: port, gap threshold, presence idle/bridge minutes, Ollama URL/model, `digestDays`, source paths. There is deliberately no config file format. |
| `lib/Db.php` | Thin PDO wrapper. `q()` rows, `one()` row, `val()` scalar, `exec()` write — all take bound params. |
| `lib/Api.php` | All read logic: `summary()`, `days()`, `timeseries()`, `projects()`, `digestsRange()`, `windows()` (projects per fixed window ending today), plus the interval-union maths. |
| `lib/ClaudeSource.php`, `lib/OpencodeSource.php`, `lib/PiSource.php`, `lib/GitCommits.php` | Ingest sources. |
| `lib/Digests.php` | Ollama digest generation, cached by `inputs_hash`. |
| `lib/Coalesce.php` | Event timestamps → work blocks. `blocks()` is the plain gap rule; `presenceBlocks()` adds `fill` and cuts away time. Pure maths — the web layer loads it too, for `Coalesce::subtract()`. |
| `lib/Timeline.php` | Writes a session's raw `events` and its blocks. `writeBlocks()` picks the rule: plain when the session has no presence samples, presence otherwise. |
| `lib/Zones.php` | Moment → calendar day: the local date in the zone you were in then. Change points in the `zones` table. `Api::zones()` is the only way in. |
| `lib/Presence.php` | Reads `presence.log` into `presence_samples` (byte offset in setting `presence_offset`); answers `covered()` and `away()`. |
| `bin/presence` | Sampler: `sample` (launchd runs it every 60 s), `install`, `uninstall`, `status`. LaunchAgent label `com.ai-worklog.presence`. |
| `presence.log` | `<epoch> <idle_seconds> <zone>` per minute (older lines have no zone). Personal data: gitignored, outside `public/`, refused by `archive.sh`. |
| `lib/TimesterExport.php` | Timester sync file: one entry per merged work block, real start/end, `tz` = zone at block start, the day's digest as description, skips projects whose dirs are all `auto = 1`. `sync()` = first day → today + `source: "ai-worklog"`/`through`; `/api/export/timester` always returns it. `skipped()` (same rule, `unmappedIds()`) feeds `/api/export/skipped`, which the Export dialog lists. |
| `lib/TimesterReplace.php`, `bin/timester-replace` | Rebuild a timester backup so every `ai-worklog` entry equals a fresh export (after renames/client changes). Reads a backup, writes a new file, never touches timester. |
| `public/index.php` | Front controller. `/api/*` JSON; `/settings` and `/` serve their HTML through `servePage()`, which appends `?v=<mtime>` to every local CSS/JS link (static files get no `Cache-Control` under nginx, and a cached old script once broke the settings grid); everything else static. |
| `public/index.html`, `app.js`, `charts.js`, `style.css` | The dashboard UI. `app.js` loads the data and renders the readouts, the filters and the work log. `charts.js` is the glue over `KitViz.bars`: the bucket kind, the labels, the cross-filter; it keeps the globals `renderChart`, `repaint`, `escHtml`. `style.css` holds only worklog rules. Both pages link the stylesheets in this order: `/vendor/kit/kit.css`, `/vendor/kit/tokens/lume.css`, `/style.css`. |
| `public/instruments.js` | The worklog side of the instruments: the gauge, the tween and the rhythm are `KitViz.gauge`, `KitViz.tween` and `KitViz.hourCells` + `KitViz.heatmap` with worklog data; the day tapes and the zone maths (`KitViz.clock`) stay here. It draws on the `worklog:render` and `worklog:days` events. |
| `public/fx.js` | Page behaviour on both pages: `KitFx.init` with the worklog key map and chords (calm, paused, ambient, the help dialog and the dispatcher are the kit's), plus the row cursor, the `read` stamp, the title and the favicon (`KitFx.setIcon`). |
| `public/vendor/kit/` | A synced copy of the shared UI kit: `kit.css`, `tokens/lume.css` (the one brand of every app), `kit-viz.js` (`KitViz`: bars, line, gauge, heatmap, tween, mount), `kit-fx.js` (`KitFx`: modes, keys, help), `kit.js` (not loaded) and the JetBrains Mono font. Never edit it by hand. Change the kit in `~/projects/kit`, then run `bin/kit sync` there. |
| `public/settings.html`, `settings.js` | The `/settings` page: tabbed (one tab today — project mappings), built so a new setting is a new panel. The mapping list has four columns; the save state is a full-width line under its row, shown only while it has text; the chips all / unmapped / no client filter the fetched array (`filter`), on top of the search. Self-contained on purpose (no bundler); re-declares `esc`/`announce`/`getJSON`. It also loads `fx.js`. |
| `ai-worklog.db` | SQLite. Gitignored. Your permanent archive — Claude Code deletes transcripts after `cleanupPeriodDays`. |
| `_plans/` | Blueprints. Read the newest before starting related work. Never committed: this repository is public. |
| `_res/` | Task resources and temporary files. Never committed. |

## Running it

```sh
./serve.sh                                          # serve on :8111 (PORT=N to change); ingests once if no DB yet
bin/worklog [--skip-digests] [--digest-days N]      # ingest → serve → open → re-ingest every 5 min
<command> -h | --help                               # usage on stdout, exit 0, touches nothing (all five commands)
php ingest.php                                      # incremental ingest + digests (last 30 days)
php ingest.php --skip-digests                       # time stats only, ~8s
php ingest.php --digests-only                       # Ollama pass only
php ingest.php --digest-from 2026-01-01 --digest-to 2026-06-30   # backfill a range
php ingest.php --recoalesce                         # rebuild all blocks from stored events, then exit
bin/presence install | status | uninstall           # keyboard/mouse presence sampler (LaunchAgent)
php ingest.php --zones                              # print the travel log (zone change points)
bin/timester-replace <timester-backup.json> [--to YYYY-MM-DD] [--out PATH]   # rebuild for a replace import
php ingest.php --zone 2026-07-15=Europe/Bucharest   # you were there from that local midnight (repeatable)
php -S localhost:8111 -t public public/index.php    # serve only
```

**Arguments are checked before any side effect.** An unknown option, a stray word or a missing value
exits 2 (`unknown option: <arg>` / `missing value for --<opt>` + usage on stderr) before the DB opens,
a server starts or launchd changes; runtime errors stay exit 1. `getopt()` alone silently drops unknown
options and stops at the first stray word, which once turned `bin/worklog --help` into a full ingest.
In `ingest.php` the `$options` table drives `getopt()`, `checkArgs()` and `--help`: add a flag there.
`bin/worklog` takes only the every-pass flags and refuses the one-time ones with a pointer to `php ingest.php`.

Under Laravel Valet the repo serves at **https://worklog.test** with no `serve.sh`.
`LocalValetDriver.php` pins the docroot to `public/`, which is what keeps `ai-worklog.db`,
`lib/` and `ingest.php` off the web.

## Load-bearing invariants — do not break these

1. **Ollama is only ever called from `ingest.php`.** Never from a web request. The web layer
   triggers digests by marking a day stale and spawning the detached CLI pass
   (`POST /api/ingest`, `POST /api/digest/generate`). A call site under `public/` is a bug.
2. **The web layer never ingests in-process.** It shells out via `Config::phpCli()` so
   `ingest.php`'s CLI-only guard still holds. Override the binary with `WORKLOG_PHP`.
   `POST /api/ingest` answers at once and runs both passes detached (sources, then digests);
   the page polls `/api/status` until `last_ingest_at` moves. A synchronous source pass took
   20 s and hit the PHP-FPM time limit with a 502. Spawn without `nohup`: under PHP-FPM it
   fails with `can't detach from console` and nothing runs.
3. **Every state-changing request passes `requireSameOrigin()`**, invoked once before the
   router in `public/index.php` so new routes inherit it. This app has no auth; the guard
   stops cross-origin browsers, it is **not** authentication. Do not expose beyond localhost
   without adding real auth.
4. **Every DB write is a bound prepared statement.** Every `exec()` argument is a server-side
   constant through `escapeshellarg` — no request value may reach the shell.
5. **Blocks are the ground truth.** Per-project totals and the wall-clock total are interval
   unions computed at query time, so parallel agent sessions count fully per project and are
   never double-counted globally. Leverage = project time ÷ wall clock. `fill` blocks (gap time
   credited from presence alone) are cut in `Api::blocksInRange()` wherever another project —
   ignored ones included — has a `core` block, before the project filter.
6. **The rule is stored on each block**: `gap_threshold_min` always; `idle_threshold_min` and
   `bridge_max_min` when the presence rule ran (NULL = plain rule). Historical numbers change only
   on `--recoalesce` or when a session's source changes.
7. **Days bucket in the zone you were in at that moment, never where the Mac is now.**
   `Zones` (via `Api::zones()`) maps every moment to a date from the `zones` table: change points
   recorded by `bin/presence` every minute and by every ingest (`Config::systemZone()`), or set
   with `--zone`. Never call `date()`/`strtotime()` on a block, commit or range epoch — a past
   day, and its Timester start time, must not move when you travel. `Config::initTimezone()`
   still overrides php.ini (Homebrew ships UTC) for logs and the empty-table fallback.
8. **Ingestion is idempotent.** Re-runs never double-count. Digests are cached by `inputs_hash`
   and only regenerate when inputs change or the row is marked stale.

## UI conventions

- **One accent for chrome, the palette for data.** The chrome uses one warm-lume accent, `--accent`:
  selected chips, focus rings, the gauge, the tapes, the rhythm cells and the chart's mean, weekend and
  today marks. The chart series use `KitViz.PALETTE` and `KitViz.OTHER_COLOR` (`vendor/kit/kit-viz.js`). State colours come from
  the state tokens only (`--busy` for the tape's now mark and the gauge's over-scale note,
  `--danger` for errors).
- **Tokens.** The 23 brand tokens come from the brand file, `public/vendor/kit/tokens/lume.css`
  (in the kit: `dist/tokens/lume.css`; every app shares it). `style.css` `:root` sets only the worklog tokens
  `--control`, `--chart-grid` and `--raised`, and maps `--k-viz-grid` to `--chart-grid` for the kit chart.
  Never set a brand token in `style.css`; change the brand file in the kit.
- **The `k-` class contract.** The kit owns every component with a `k-` class. A modifier is `is-<word>`
  and goes only on an element that also has a `k-` class (`k-chip is-on`, `k-badge is-warn`,
  `k-btn is-primary`, `k-chip k-legend-item is-off`). The kit rules sit in CSS layers and `style.css` is
  unlayered, so a worklog rule always wins. A new shared component goes into the kit, not into `style.css`.
- **Worklog-only classes** stay unprefixed in `style.css`: `.skip-link .panel .overview .hero .windows
  .window .window-* .chart-section .chart-head .chart-row .chart-main .legend .rhythm .ledger
  .table-scroll .day-head .day-tape .tape .tape-* .day-row .detail .detail-inner .detail-delivered
  .disclosure .chev .time .cross-filter .show-more-host .readout .date-inputs .project-filter
  .project-options .mapping-* .save-state .dialog-actions .sk-*`, plus every `#id`. The chart parts
  (`k-viz-*`, `k-legend-*`), the gauge (`k-gauge-*`), the heatmap (`k-heat-*`), the graticule (`k-grat` on
  `<body>`), the loading sweep (`k-sweep` on the chart card) and the ambient dimming (`k-dim` on the bar, the
  windows panel and the ledger) are kit classes with kit rules. These worklog states use `is-` without a
  `k-` class on the element: `.is-cursor` on `tr.day-row`, `.is-hot` on `.tape-seg`, and the body classes below.
- Contrast is a hard requirement: text tokens ≥ 4.5:1, `--control` and chart fills ≥ 3:1,
  against `--bg`, `--surface` **and** `--raised`. Ratios are recorded in `public/style.css`.
- `--line` is a decorative hairline only. **Every interactive border uses `--control`.** The kit draws
  control borders in `--line`, which is too faint, so `style.css` sets `--control` on `.k-field`,
  `.k-chip`, `.k-btn`, `.k-tab` and the project-filter summary.
- Selection and state must never be conveyed by colour alone. Chips pair `is-on` with `aria-pressed`,
  tabs pair the accent underline with `aria-selected` and weight, hidden legend items are struck through.
- Everything interactive must be keyboard-operable and carry an accessible name. Announce async
  work through `announce()`, which writes to the page-level `#sr-status` region (one per page:
  dashboard and `/settings` each own one). The settings page also has a list-scoped region
  (`#mapping-count`) plus a `.save-state` per row — scoped regions are fine; a second
  *page-level* one is not.
- All interpolated API data goes through `esc()` (`app.js`) or `escHtml()` (`charts.js`).
  `instruments.js` uses the `esc()` of `app.js`. No inline `on*` attributes, no `eval`.
- Query params are untrusted: validate, drop what fails, never echo back.

### Motion

- **Motion means data.** Something moves only when data arrives or work runs: the readout tween
  (500 ms), the chart rise, the gauge pointer and arc. These run once per render. The pointer is a short
  line across the rim (radius 70–96, `KitViz.gauge`), so it never crosses the figure in the middle.
- **Two loops only:** the loading sweep (kit rule `.k-page.is-loading .k-sweep::before`) and the kit skeleton
  pulse (`.k-sk`, first load only). Timers write text or one attribute, never an animation: the `read`
  stamp every 30 s, the tape's now mark every 60 s, the title while digests are pending every 10 s.
- **Reduced motion** (`prefers-reduced-motion: reduce`) stops every animation and transition.
  **Calm** stops the sweep, the rise, the tween, the gauge transitions and the skeleton pulse.
  **Paused** holds every animation while the tab is hidden.
- **The idle page has zero running animations.**

### Body classes

| Class | Set by | Meaning |
| --- | --- | --- |
| `calm` | `kit-fx.js` (`KitFx.init` in `fx.js`), from `localStorage['worklog.calm'] === '1'` | No graticule, no rise, no sweep, no tween, still favicon. |
| `ambient` | `kit-fx.js`, after 5 min without pointer, key, wheel or touch input | Dims every `.k-dim` (the bar, the windows panel, the work log) to .3. Any input removes it. |
| `paused` | `kit-fx.js`, on `visibilitychange` | The tab is hidden; animations hold. |
| `is-loading` | `app.js` `load()` | The three API reads run; the chart sweep runs. |
| `is-refreshing` | `app.js` `refresh()` | An ingest runs; the hero, chart and table dim. |

### Events

`app.js` dispatches these on `document`. `instruments.js` and `fx.js` listen.

| Event | `detail` | When |
| --- | --- | --- |
| `worklog:loading` | none | `load()` starts, before the fetches. |
| `worklog:render` | `{ sum, days, series, first }` | After `renderHero`, `renderDays` and `renderChart`. `first` is true on the first render only. |
| `worklog:days` | `{ groups }`: the visible `[{ date, items: [{ r, i }] }]` | At the end of every `paintDays()`. |
| `worklog:ingest` | `{ state: 'start' \| 'done' \| 'failed' }` | At the start and the end of `refresh()`. |

### Scripts and globals

The dashboard loads classic scripts in this order: `vendor/kit/kit-viz.js`, `charts.js`, `app.js`,
`instruments.js`, `vendor/kit/kit-fx.js`, `fx.js`. The settings page loads `settings.js`,
`vendor/kit/kit-fx.js`, then `fx.js`. The kit scripts define `KitViz` and `KitFx` and read nothing of
the app. Later scripts use these globals of `app.js`: `esc`, `fmtDur`, `reducedMotion`, `announce`,
`allDayRows`, `toggleDetail`, `pendingDigests`, `isoDate`, `isoWeekKey`, `setCrossFilter`. `charts.js` loads
before `app.js`, so it reads them at paint time only. `fx.js` checks that each element and global exists,
because the settings page has none of the dashboard parts.

### Keyboard map

`fx.js` hands this map to `KitFx.init` (`keys` and `chords`); the kit runs the one `keydown` listener. The
help dialog (`?`) in `public/index.html` is the list the user sees; keep it and this map in step.

| Keys | Action |
| --- | --- |
| `1` `2` `3` `4` | Date presets: today, this week, this month (the default), last 30 days |
| `[` `]` | Previous / next period: one day, week or month after a preset, else the range's own length; never past today |
| `d` `w` `m` | Chart bucket: day, week, month |
| `r` | Read data |
| `e` | Export dialog |
| `/` | Open the project filter and focus its search |
| `j` `k` | Move the row cursor down / up |
| `Enter` `o` | Open or close the cursor row |
| `Esc` | Close the open dialog, else clear the cursor |
| `g s` | Settings |
| `g m` | Calm mode |
| `?` | The help dialog |

Keys do nothing while a field has focus, with Cmd, Ctrl or Alt, or (except `Esc`) while a dialog is
open. A `g` chord waits one second. On `/settings` only `g s`, `g m`, `?` and `Esc` do something.

### Test hooks

- `window.__wl = { gauge, tapes, rhythm, tween }`: the draw functions of `instruments.js`.
- `window.__fx = { toggleCalm, cursor }`: calm and the current cursor row.
- `window.__ambient = { enter, leave }`: forces ambient on or off without a 5-minute wait.

## Gotchas

- **`assignSlots()` in the kit's `kit-viz.js` must stay bounded.** It probes for a free palette slot; an
  unbounded loop there freezes the browser tab the moment the series count reaches
  `PALETTE.length`. This has already happened once, in the old `charts.js`.
- **Displayed totals must reconcile.** Summing raw seconds for a group while each row rounds
  independently produces headers that disagree with the rows beneath them. Use
  `displayedMinutes()` / `fmtMins()`.
- **A date regex is not a date check.** `/^\d{4}-\d{2}-\d{2}$/` accepts `2026-13-99`. Use
  `validDate()` (`checkdate`) on anything that reaches the DB.
- **Never override a `<dialog>`'s display when closed.** An author rule like
  `#foo-dialog { display: flex }` beats the UA's `dialog:not([open]) { display: none }` and the
  closed dialog renders inline at the page bottom (the settings dialog did exactly that).
  `dialog:not([open]) { display: none }` is pinned in `style.css` — keep it.
- **`first_prompt` is truncated to 160 chars in `Api::sessionInfo()`.** It is only the UI's
  fallback for a missing title, and the UI shows ≤110 chars of that; shipping whole prompts made
  a 30-day `/api/days` response ~85 KB heavier. Don't "fix" the truncation without a reason.
- **Session `title` is not a deliverable.** Claude Code seeds it from the first prompt, so it
  often *is* prompt text. `looksLikePrompt()` in `app.js` filters it, and a title equal to the first line of
  `first_prompt` counts as a prompt; commits rank above it.
- `Config::digestDays` must cover the dashboard's default range (month to date, up to 31 days;
  the digest window is today and the 30 days before), or visible days can never have a digest.
- Ollama being down is not an error — digests are skipped and everything else works. The server is
  the Mac mini over Tailscale (`Config::$ollamaUrl`), with the model opencode and pi use; this laptop
  runs no Ollama.
- **Keep `'think' => false` in `lib/Ollama.php`.** The digest models reason; on `qwen3:14b` with thinking on it
  spent 82s / 261 eval tokens on a prompt that takes 3.2s / 27 tokens with it off, which pushed most digests
  past the curl timeout. Measured, not guessed.
- **Never swallow a failed generation.** `Digests::run()` counts and logs failures; a run that reports only
  `generated` and `cached` will look healthy while most of the work silently timed out.
- **Do not mark a day stale that has no recorded work.** `dayHasWork()` guards both digest routes — such a
  row can never be satisfied and stays stale forever.
- **Background digest results must land in place.** `watchDigests()` polls `/api/digests` and calls
  `patchDigests()` → `paintDeliveredCell()`, which rewrites only the Delivered cell and the open
  detail's `.detail-delivered` block. Calling `load()` there repaints the table and throws away the
  user's expanded rows, "show more" page and cross-filter mid-generation.
- **The "Projects worked on" panel drops a window that repeats the previous one** (same project count and displayed total, in `renderWindows()`), so "Past 2 years" hides until the data is older than a year; `/api/windows` still returns all six. The panel ignores the range and project filter. `loadWindows()` runs at
  start and in `reloadAll()` only; `renderWindows()` re-opens the lists that were open. Its month
  row is 30 days (the "Last 30 days" preset), and the hero's project time sums displayed
  per-project minutes so the two figures agree side by side on that preset.
- **A repaint of the same range must preserve the user's page state.** `renderDays()` compares
  `currentQueryKey()`; on a match it keeps `shownDays` and the cross-filter and re-opens the detail
  rows by project+date (`openRowKeys()` / `restoreOpenRows()`), never by index. Only a real range or
  project-filter change resets them.
- **Stale is the start of a generation, not the end.** `/api/digest/generate` sets `stale = 1` before
  the model runs, so a row only leaves `pendingDigests` once it has a digest *and* `stale` is clear —
  and `markPending()` re-applies the disabled "Generating…" button after any repaint in between.
  `watchDigests()` stops on the pending rows, not on `last_digest_at`: a pass already in flight when
  the user clicks ends seconds later and would otherwise cut the watch short.
- **Two ingest passes overlap by design.** `ingest.php` takes `.ingest.lock` before its first write and
  `.ingest-digests.lock` for `--digests-only`; a second run prints `already running — skipped`. The git
  phase holds a write transaction for ~15 s, so `Db` sets `busy_timeout` to 60 s; at 5 s the digest pass
  died with `database is locked`. Write transactions go through `Db::begin()` (`BEGIN IMMEDIATE`): a
  deferred transaction that has read and then writes gets `database is locked` at once, with no wait.
- `archive.sh` refuses to build if anything database-like (or `presence.log`) is staged. Keep it that way.
- **Apple's `sqlite3 -readonly` cannot open the WAL database when no `-wal` file exists** (macOS ships
  3.43.2, which fails with `unable to open database file (14)`; so does `file:…?mode=ro`). The two side
  files vanish whenever the last read-write connection closes, so the check works one minute and fails the
  next. Homebrew's sqlite3 (3.55, linked with `brew link --force sqlite`, so `which sqlite3` must print
  `/opt/homebrew/bin/sqlite3`) creates the side files itself and works; so does PHP's SQLite, so
  `OpencodeSource` and the web layer are not affected. On a Mac without the link, use
  `sqlite3 "file:ai-worklog.db?immutable=1"` while no ingest runs.
- **No presence samples → the plain rule, byte for byte.** `Timeline::writeBlocks()` sends such sessions
  through `Coalesce::blocks()`; `presenceBlocks()` must also equal it when nothing is covered. History
  from before the sampler was installed depends on this. Away time is cut from `core` too (agent
  working while you are away does not count) — a decision, not a bug.
- **A day is 19–28 h long around travel and DST.** Step through dates with `Zones::addDays()`,
  never `+= 86400`. Flying west, `Zones::record()` keeps the old zone until the new zone's date
  catches up, so dates never run backwards.
- **The export is a sync file, never a merge file.** Timester's "Sync from ai-worklog" (in
  ~/projects/timester, `src/utils/worklogSync.ts`) replaces every `ai-worklog` entry with it, using
  the same rules as `TimesterReplace`; keep the two in step. It must stay the whole history: a
  range would delete the days outside it. Timester's merge and replace refuse files carrying
  `source: "ai-worklog"`.
- **A timester project is a name under a client.** "project management" exists once per client, so
  `TimesterReplace` matches on name + client — name-only matching put an entry under the wrong
  client once. An ai-worklog export has the same JSON shape as a timester backup: `bin/timester-replace`
  refuses input holding only ai-worklog entries, because a replace import of it wipes timester.
- **opencode 2.x moved its tables.** On 2026-10-13 `session`, `message` and `part` froze and
  `session_v2`, `session_message` and `session_part` took over (the old rows were copied with the
  same timestamps). `OpencodeSource::pickTables()` reads the new set when `session_v2` exists, else
  the old one. Differences: the role is the `type` column (`json_extract(data, '$.role')` before), a
  user message carries its prompt in `data.text` (no join on parts), and `session_message` also logs
  `idle`, `system`, `synthetic` and switch rows, so only `user` and `assistant` rows become events.
- **opencode can move a session to another directory without bumping `time_updated`**, so the
  watermark never re-ingests it and the old project keeps the time. A full re-ingest (delete
  `ingest_state` rows and the `opencode_watermark` setting) picks it up. Deleting the
  `events_backfilled` setting does both on the next run.
- **pi `usage` entries are not activity.** pi's default `cacheWarming: "idle"` writes one about
  every 4 min for up to 30 min after the last turn. `PiSource` adds their tokens and cost but makes
  no event of them; as events they stretched an idle session's blocks. Re-ingest pi after a rule
  change: delete its `ingest_state` rows (`path LIKE '<home>/.pi/agent/sessions/%'`).
- **The chart has one Tab stop.** `svg.k-viz` has `tabindex="0"`; every `.k-viz-seg` has `tabindex="-1"` and the
  arrow keys move focus between them (a roving tabindex, in `KitViz.bars`). Never give a segment `tabindex="0"`: every bar
  becomes a Tab stop. Focus on the svg goes on to the last focused segment, except on Shift+Tab out of a
  segment, where that jump would trap the keyboard.
- **The tape draws in the day's zone.** `drawTapes()` places each block at its hour and minute in the
  tape's `data-tz` (the day's `tz` from `/api/days`), never in the browser's zone. The rhythm heatmap uses
  each row's `tz` the same way. With the browser's zone, a travel day draws at the wrong hours.
- **`is-rising` only on data arrival.** Only `renderChart()` asks the kit for the rise (`KitViz.bars` with
  `rise: true`, then `handle.update(data, true, opts)`). The kit's `repaint()` (legend toggle, drill in and out)
  does not, or the chart jumps on every click. Calm and reduced motion skip the rise too. An update keeps the
  drill and the hidden series, as the old `chartState` did.
- **The readout tween keeps the previous value by position.** `renderHero()` rebuilds the `#readouts`
  elements on every render, so a value kept per element always starts from 0. `KitViz.tween` keeps the
  last target per readout position per host and ends on the exact text that `app.js` wrote.
- **`PiSource` reads only `settings.json` `sessionDir`**, not `PI_CODING_AGENT_SESSION_DIR`: ingest
  runs from `bin/worklog` and the web Refresh button, which do not get your shell's environment.

## Before saying a change is done

Run the gate: `php -l` every touched PHP file, `node --check` every touched JS file, then load
`https://worklog.test` at **1440 and 390** — console clean, no PHP notice in the page, no
horizontal page scroll, keyboard path intact. Update this file in the same task when a change
affects anything documented here.

Two more checks for UI work:

- In `~/projects/kit`, run `bin/kit check`. It must print `up to date` for this repo.
- On the loaded dashboard, with calm off, wait 2 s without input. Then
  `document.getAnimations().filter(a => a.playState === 'running').length` must be 0.

README's `## Commands` blocks are the verbatim `--help` output of each command, between
`<!-- help: <cmd> -->` and `<!-- /help -->`. A changed usage text means a changed block, in the
same task. This must print `ok` for every command (it runs each `--help`, which writes nothing):

```sh
grep -o "<!-- help: .* -->" README.md | sed "s/<!-- help: \(.*\) -->/\1/" | while read -r cmd; do if diff <(sh -c "$cmd" </dev/null) <(awk -v m="<!-- help: $cmd -->" '$0==m{f=1;next} f&&/^```$/{if(++n==2)exit;next} f' README.md) >/dev/null; then echo "ok    $cmd"; else echo "DIFF  $cmd"; fi; done
```
