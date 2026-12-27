# AGENTS.md — Kanban Board for OpenChamber

Technical reference and working notes for coding agents and contributors. The README is the short, persuasive, user-facing landing page. Keep it scannable and benefit-led; put detailed internals here.

## Working rules

- Ask the user for explicit permission before running `bun run build`. It overwrites the committed bundles `panel/main.js` and `service/main.js`.
- Typecheck, unit tests, smoke tests, and package checks can run freely.
- Commit directly on `main` with detailed conventional commit messages. Push only when asked.
- After source changes that affect the panel or service, rebuild the bundles (with permission) and commit `panel/main.js` and `service/main.js` with the source change.
- Update `README.md` when user-facing behavior, setup, or limits change. Update `AGENTS.md` for architecture, API, storage, and contributor details.
- Keep the user-facing screenshots in `docs/screenshots/` current with the built panel (dark theme, real UI).
- `.scratch/` is ignored and untracked. On the author's machine it holds the local mock-host browser harness used to verify the panel and produce screenshots; do not commit it.

## Project overview

Kanban Board is an OpenChamber rail-panel extension (`openchamber.id = kanban-board`) with a loopback service process. It turns prompt ideas into real OpenChamber sessions and tracks cards across all projects on one board:

**Draft → Ready → In Progress → Review → Done**

- Every card carries its own project scope (`openchamber:chats` or an added project). There is no board-level project selector; changing a chip never moves an existing session.
- OpenChamber session state is mirrored both ways (see Sidebar sync).
- The service persists state to one atomic JSON file and talks to OpenChamber's local desktop API for session starts with attachments, model metadata, dictation, project registration, In work marks, session title sync, and session sync.

## Repository layout

- `src/shared/domain.ts` — pure rules: state machine, locking, validation, event mapping, reconciliation mapping, sidebar sync, stored-state validation. No Node or DOM APIs.
- `src/service/` — loopback service:
  - `main.ts` — env validation, service host, startup, shutdown.
  - `app.ts` — `KanbanService`: card CRUD, start/retry/return flows, marks, reconcile, sidebar sync, model catalog cache, effects/background tasks.
  - `http.ts` — loopback HTTP routes and error mapping.
  - `store.ts` — `state.json` load/save, atomic writes (temp file + rename), serialized mutations, corruption refusal.
  - `attachments.ts` — attachment file storage and local-API session start with file parts.
  - `work.ts` — marks a linked session done in OpenChamber's In work list.
  - `titles.ts` — renames a linked OpenChamber session when its card title changes.
  - `sessions.ts` — reads OpenChamber sessions and projects for sidebar sync, plus all session titles for linked card title sync.
  - `models.ts` — reads and compacts OpenChamber's model catalog.
  - `projects.ts` — adds a project folder through OpenChamber's local API.
  - `project-picker.ts` — native OS folder picker (Windows PowerShell/IFileDialog, macOS osascript, Linux zenity/kdialog) and the in-memory pick-job manager/poll endpoints.
  - `dictation.ts` — proxies recorded audio to OpenChamber's dictation WebSocket.
  - `defaults.ts` — reads OpenChamber defaults/agents/settings; desktop port parsing.
  - `agents.ts` — discovers agents from OpenCode config files.
- `src/panel/` — `main.ts` (panel UI/state), `dom.ts` (DOM helpers, icons, anchored menus).
- `panel/` — committed built bundles and static assets the extension serves (`main.js`, `index.html`, `styles.css`, icons).
- `service/` — committed built service bundle (`main.js`).
- `test/` — Bun unit tests: `domain.test.ts`, `attachments.test.ts`, `work.test.ts`, `titles.test.ts`, `sessions.test.ts`, `defaults.test.ts`, `agents.test.ts`, `dictation.test.ts`, `models.test.ts`, `projects.test.ts`, `project-picker.test.ts`, `picker-http.test.ts`, `panel-sandbox.test.ts`.
- `scripts/` — `build.ts` (guest bundle builds), `smoke.ts` (end-to-end loopback service smoke test with mock host/local API, sections 1–14), `patch-openchamber-newtab.ts` (local patch for an installed OpenChamber 2.12.1: pins extension-opened sessions into new header tabs and handles the panel's request to close a session tab when its card moves to Done; publishes changed chunks under content-versioned `-kb-<tag>.js` names so immutable caches cannot keep an older patch; re-run after OpenChamber updates; backups/manifest stay in ignored `.scratch/openchamber-patch/`).
- `docs/screenshots/` — README screenshots generated from the current built panel in the mock harness.
- `.opencode/` — committed Impeccable design skill for OpenCode (`skills/impeccable/`, `commands/impeccable.md`), installed with `npx impeccable install --providers=opencode --scope=project`; gives the `/impeccable` command.
- `PRODUCT.md` — product truth captured by `/impeccable init`; every Impeccable command reads it. `.impeccable/config.json` — shared Impeccable settings (`buildPath: "code"`); runtime files under `.impeccable/` are ignored via `.gitignore`.
- `AGENTS.md` — this file. `README.md` — user-facing page. `.github/workflows/check.yml` — CI typecheck, unit tests, package check, smoke.

## Commands

```bash
bun install
bun run typecheck     # tsc --noEmit
bun test src test     # unit tests
bun run build         # bundles panel/main.js and service/main.js (ask permission)
bun run check         # openchamber-guest-check
bun run smoke         # built service on loopback with a mock OpenChamber host
bun run verify        # typecheck, tests, build, check, smoke (includes build)
npx impeccable detect panel/index.html panel/styles.css   # Impeccable slop/accessibility scan (no hook on OpenCode)
npx impeccable update # refresh the committed .opencode skill after updating Impeccable
```

The repository does not commit a browser harness. On the author's machine an ignored `.scratch/ui-harness/` folder provides focused browser tests and screenshot generation. When present, run from that directory:

```bash
bun run add-project-test.mjs
bun run composer-test.mjs
bun run autosave-test.mjs
bun run attachments-test.mjs
bun run dictation-test.mjs
bun run docs-shots.mjs   # regenerate docs/screenshots from the built panel (if present)
```

## Design tooling (Impeccable)

- The project uses [Impeccable](https://github.com/pbakaus/impeccable) (`.opencode/`), `PRODUCT.md`, and `.impeccable/config.json`. In OpenCode, run `/impeccable <command> <target>` (for example `/impeccable critique the board panel`, `/impeccable audit the card modal`, `/impeccable polish the card modal`, `/impeccable document` to capture `DESIGN.md`).
- OpenCode has no automatic Impeccable design hook, so after panel UI changes run `npx impeccable detect panel/index.html panel/styles.css` (or `/impeccable audit <target>`) once before finishing. Point the detector at HTML/CSS/TS; `src/panel/main.ts` gets pattern rules only, rendered checks need a URL.
- `PRODUCT.md` is the durable product truth (users, purpose, positioning, constraints, voice); keep it current when user-facing behavior, constraints, or brand commitments change. `DESIGN.md` has not been generated yet — run `/impeccable document` before a large visual change so tokens, components, and layout rules are recorded.

## Core domain rules

- **Columns:** `draft`, `ready`, `in-progress`, `review`, `done`.
- **Manual moves:** Draft → Ready, Ready → Draft, Review → Done, Ready → In Progress (starts a session via `start`), and failed/interrupted In Progress → Ready (`return-to-ready`). Moving to Ready requires a title, a non-empty prompt, and an available project chip (unless the card is imported). Prompt locks when the card enters Ready. Project/model/variant/agent lock once work starts; returning a failed/interrupted card to Ready re-enables project/model/agent edits, while the prompt stays locked until it returns to Draft.
- **Click behavior:** Draft/Ready cards and unlinked cards open the card modal. Linked In Progress, Review, and Done cards open their OpenChamber session directly.
- **Done:** Review → Done is manual and final. It marks the linked session done in OpenChamber's In work list and asks the patched host to close that session's header tab (without the local host patch, the tab simply stays open). Events and reconciliation never move Done cards; sidebar sync may move a Done card back to Review if its session re-enters In work. Done cards are read-only and never show Model or model/agent settings. The Done column is displayed newest-finished first: `cardsForColumn` sorts Done by `doneAt` descending, where imported Done cards carry OpenChamber's done time (`session.doneAt`, falling back to `session.updatedAt`, then import time). Equal `doneAt` values keep creation/import order. Storage order is unchanged.
- **Column order:** `cardsForColumn(cards, column)` (`src/shared/domain.ts`) is the single display-order rule. Draft, Ready, In Progress, and Review keep the board queue order (storage order, newest created/imported first) and cards keep their position when moved between columns; only Done is re-sorted by `doneAt`.
- **Start:** dragging Ready → In Progress creates an in-flight attempt and replies `202` before launching the host call. A card with attachments uses the local desktop API (create session, then send prompt with files); text-only cards use guest `sessions.start`. Title stays editable until Done; everything else is frozen. If the title changes while the start is in flight, the new title is pushed to the session once it links.
- **Start failures:** a failed start leaves the card In Progress with a **Start failed** badge/error. `retry-start` warns first because OpenChamber may have created a session the card never learned about. `return-to-ready` clears the failure and unlocks project/model/agent edits (prompt stays locked). Interrupted attempts after service restart show **Start interrupted** and wait for the user. Nothing retries automatically.
- **Events:** `question-asked` / `permission-asked` → Review · Needs input (+ sidebar warning mark); `turn-finished` → Review · Finished; `turn-failed` → Review · Failed; `turn-started` on a Review card → In Progress; `session-deleted` removes every card linked to that session (board-created and imported, including Done cards), cleans up their attachments, and clears sidebar marks. While in Review, events can update the reason, but only a new turn changes the column. Moving to Review never stops, pauses, or archives the session.
- **Sidebar marks:** one `Needs input` warning mark remains on a session while any linked card in Review · Needs input points to it. Marks are rebuilt on service start and on open/reconcile; they live only while the service process runs.
- **Reconciliation:** runs once on service start and once whenever the board opens (no timers/polling). Checks linked In Progress / Review cards with `sessions.status`: `waiting` → Review · Needs input; `busy` → Review card moves to In Progress; `idle` → In Progress moves to Review · Finished and Review · Needs input moves to Finished. Failed checks leave cards unchanged and show a notice with **Check again**.
- **Title sync:** linked card titles and session titles stay in sync two ways. Editing a linked card's title pushes `PATCH /api/session/:sessionId` to OpenChamber; session renames (including OpenChamber's **Rename with AI**) copy onto the card title on reconcile. Empty session titles never overwrite a card title. A failed local push stays pending, keeps the card title through reconciliation, and retries on the next reconcile.
- **Auto-save:** the modal has no Save/Cancel buttons. Text edits debounce 600 ms; project/model/thinking/agent selections save immediately. X, Esc, or outside click flushes pending edits first. New cards auto-create once title, prompt, or an attachment has content; a blank new modal creates nothing. Editing an existing card shows Saving…/Saved and Delete in the footer. Conflicts offer **Reload latest**.

## Sidebar sync

Mirrors OpenChamber's sidebar session state across all projects; backfills on reconcile and follows changes while the board is open. Rules mirror OpenChamber's In work/Done behavior and also pick up new sidebar sessions:

- In work (`open`) sessions import as cards in Review initially; reconciliation then moves busy ones to In Progress and waiting ones to Review · Needs input. Marked-done (`done`) sessions import into Done.
- **New sidebar sessions** — top-level sessions the user starts from OpenChamber's sidebar that are not in In work/Done (project sessions before OpenChamber writes work metadata, and new **Chats** sessions, which OpenChamber never auto-marks In work) — also import automatically once their turn starts. Chats sessions map to the **Chats** project chip. The first successful sync records `sidebarSyncSince` (the newest existing sidebar-eligible session creation time) in state; only sidebar sessions created at or after it are imported, so older session history is not backfilled. A chat card moved to Done writes `work.state: 'done'` metadata, which keeps mapping it as Done instead of letting it leave the tracked set.
- Existing linked cards follow the same state. A Done card moves back to Review · Finished when its session re-enters In work (new message or **Track as in work**). Reopening a marked-done session moves its card back; archiving it removes an auto-imported card.
- Matching OpenChamber's In work rule, chat directories, child sessions, archived sessions, and pinned sessions (unless `sessionWorkIncludesPinned` is on) are skipped for In work/Done membership. `review`/`btw`/`scheduled` side threads and extension-started sessions (`startedByExtension`) are skipped for sidebar-session auto-import. When `sessionWorkEnabled` is off, no In work sessions are imported (new sidebar sessions still import after the baseline).
- Auto-imported cards are flagged `imported: true` in state, may have an empty prompt, and have no prompt field in the editor. Their title follows session title sync (manual renames and AI-generated titles update the card); their model and agent are captured at import and later model switches do not rewrite them. Deleting an auto-imported card does not delete the session; it can return on a later reconcile while the session is still In work or done.
- Deleting a session in OpenChamber removes its linked card from the board, including board-created and Done cards. The `session-deleted` guest event handles this immediately; reconcile also removes any linked card whose session is missing from a complete `/api/session` list (skipped for cards linked after the list fetch started, and skipped if the list fetch was incomplete). Archived sessions still exist, so board-created linked cards stay; auto-imported cards still mirror In work/Done. Deleting a card still never deletes its session.
- Imported sessions map to board projects by OpenChamber's project list and `settings.json` project paths (worktrees map to their project root; chat directories map to Chats; unknown paths get a `path_<base64url>` project id).
- Live updates rely on two paths: the open panel's `onSessions` workspace subscription (best-effort, debounced 500 ms, includes session titles in the snapshot signature so title-only renames trigger reconcile), and the service's existing `sessionEvents` grant. When `turn-started`, `turn-finished`, or `turn-failed` arrives for a session with no linked card, the service schedules a coalesced background reconcile; it is deferred while a board-created start is in flight so the new session is not imported as a second card. This picks up new Chats sessions live even though they belong to no registered project. A closed board catches up on its next reconcile.
- Reads sessions and projects from the local desktop API (`GET /api/session` with cursor pagination and `GET /api/project`) plus `projects`, `sessionWorkEnabled`, and `sessionWorkIncludesPinned` from `settings.json`. Session titles and the set of existing session IDs are collected for every returned session (including chats, archived, and sessions outside In work/done) so linked cards keep their titles current and deleted sessions are detected. If the local API is unavailable or password-protected, sync is skipped and logged once per error; board-created cards keep working.

## Model catalog, Thinking, agents, defaults

- Default model/thinking/agent values come from `~/.config/openchamber/settings.json` (`defaultModel` / `defaultVariant` / `defaultAgent`). If unreadable or unset, UI falls back to "OpenChamber default" (or `default` for thinking).
- Model metadata comes from the local API: `GET /api/model` and `GET /api/model/default`, reduced to `modelCatalog: { defaultModel, variants: Record<provider/model, string[]> }` returned with `GET /state`. Cached for 60 s with a 20 s failure cooldown and stale fallback. If unreachable, `modelCatalog` is empty and the Thinking menu falls back to `default/none/low/high/max` without blocking edits.
- Effective Thinking model resolves from the card model override, else `board.defaults.model`, else the catalog default. Known empty variants are distinct from unknown models.
- Models with no thinking levels show only `default` plus a disabled "No thinking levels for this model" item. Opening the modal, picking a model, resetting the model, or refreshing state resets any saved thinking value the resolved model does not support and auto-saves it.
- Agents are discovered from `~/.config/opencode/agents`, `~/.config/opencode/agent`, and inline `opencode.json` `agent`/`agents` entries; subagent-only, hidden, or disabled entries are skipped. Display names: built-ins `build` → **Build**, `plan` → **Plan**, `general` → **General**, `explore` → **Explore**; custom names such as `ask` stay as-is. Underlying values stay lowercase. Unknown agents already on a card still display and make start fail cleanly.
- Agent, Thinking, Project, and model menus use the panel's dark anchored menu (`toggleAnchoredMenu`), not native `<select>`. Menus support colored dots, checkmarks, `ariaLabel`, Escape before modal, Tab focus restore, Arrow/Home/End. Focus trap skips while `.kb-menu` is open.
- There is no extension-managed default model/agent and no "Save as default" control. Unset card values are omitted at start so OpenChamber applies its own defaults.
- Card faces shorten Draft/Ready model labels to the last ID segment (`deepseek-v4.1-flash-1214 / max`); cards on host defaults show `OpenChamber default` (plus `/ variant` only when a default variant is set); the modal shows full `provider/model` and thinking. In Progress/Review/Done cards hide the Model field and model/agent controls.
- OpenChamber's model picker follows the currently open project, not necessarily the card's chip. A model unavailable in the target project fails at start and the card can return to Ready.

## Attachments

- Draft-only editing; locked on Ready and later. Limits: 8 files per card, 10 MiB each, 25 MiB total. PNG/JPEG/GIF/WebP/AVIF get thumbnails; other files show a file icon. Files are sent as OpenCode file parts with their filename.
- Attach button sits in composer toolbar below prompt next to Dictate; picking files inserts `[filename]` markers at cursor (with spacing). Pasting images attaches them and inserts markers; if clipboard has text too, text is inserted above markers. Removing a chip removes its marker from the prompt.
- File bytes live in `OPENCHAMBER_SERVICE_DATA_DIR/attachments/<attachmentId>`; only `{ id, filename, mimeType, size }` is stored in `state.json`. Removing an attachment or deleting its card removes the file.
- Panel uploads via `host.serviceRequest` bytes (base64 JSON fallback for small files) and reads previews from `GET /attachments/:id/content`, with `GET /attachments/:id` data-URL fallback for files ≤5 MiB if host service bytes are unavailable.
- A card with attachments cannot use text-only guest `sessions.start`. The service calls the local desktop API: `POST /api/openchamber/sessions` without prompt (title, project, overrides) then `POST /api/session/<sessionId>/prompt?directory=…` with `{ text, files: [{ uri: data:<mime>;base64,…, name: filename }] }`. If session creation succeeds but sending files fails, the card shows **Start failed** naming the session (so Retry start's warning applies). Cards without attachments still use guest `sessions.start`.

## Dictation

- Draft/new-card only. Button in composer toolbar; uses OpenChamber's microphone sharing (`host.openMicrophone`) and OpenChamber's own speech-to-text settings (`dictationEnabled`, `sttProvider`, `sttLanguage`, `sttLocalModel`, `sttOpencodeModel`, related keys).
- Panel records microphone stream and converts to 16 kHz mono PCM16 in the browser; service streams it to OpenChamber over `ws://127.0.0.1:<desktopLocalPort>/api/dictation/ws` using the same `start` / `chunk` / `finish` protocol as OpenChamber's dictation UI. Wait for `final { text }`; errors (`model_download_in_progress`, `stt_not_configured`, etc.) map to clear messages.
- No live partial text; transcript inserts once at cursor/selection with spacing, then auto-saves. Shows live elapsed timer/status; auto-stops at 2 minutes. Esc cancels dictation before closing modal; closing modal cancels recording. No second speech model or speech API key is bundled or called.
- No dictation button on Ready+ cards (locked prompt) or imported cards (no prompt field).

## Adding a project from the modal

- `+` button (`#kb-add-project`) sits in `.project-picker-row` beside the Project chip (`#kb-project`), enabled only on Draft/Ready and locks once work starts.
- Clicking `+` behaves like Attach, but for a folder: it opens the system folder picker directly (no inline path input or panel). While choosing or adding, the button shows a spinner, the Project chip and other modal actions are disabled, and the modal stays open; a cancelled dialog leaves the card unchanged.
- Panel calls `POST /projects/pick` to start a picker job, then long-polls `GET /projects/pick/:pickId` (the service holds a pending poll for up to 10 s, under the host's 20 s text timeout) until `picked`, `cancelled`, or an error. Only one picker can be open at a time (`PICKER_IN_FLIGHT`, 409). Finished jobs are one-shot and forgotten after the result is read; service shutdown aborts the active dialog.
- The service opens the OS picker on the machine running OpenChamber: Windows uses hidden PowerShell with the modern `IFileDialog` (`FOS_PICKFOLDERS`, owned by OpenChamber's main window) and falls back to WinForms `FolderBrowserDialog`; macOS uses `osascript` `choose folder`; Linux uses `zenity --file-selection --directory` or `kdialog --getexistingdirectory`. Output paths are read as UTF-8 (base64 on Windows).
- After a folder is picked, panel calls `POST /projects/add`; service calls OpenChamber local API `POST /api/openchamber/directory` with `{ path }`. Response carries `{ success, path, settings }`; service returns `{ ok: true, path, project: { id, label, directory } }` using the matching row from `settings.projects` or a `path_<base64url>` fallback. Panel refreshes `host.listProjects()`, selects the new project on the card, and auto-saves without creating a blank card. Errors show under the Project row (`.project-add-error`) and leave the card unchanged.
- The picker lives in the service because the guest SDK exposes no folder-picker call and a sandboxed web folder input cannot give an absolute path (Electron removed `File.path`). If the picker cannot open (for example a headless Linux host without zenity/kdialog, or OpenChamber's local API is unreachable), the panel shows the error and leaves the card unchanged.

## Marking Done in OpenChamber

- OpenChamber stores In work state in session metadata (`openchamber.work`). OpenChamber 2.12 has no guest host call for writing it, so the service posts the Mark done metadata patch to the local desktop API: `POST http://127.0.0.1:<desktopLocalPort>/api/openchamber/sessions/:sessionId/metadata` with `{ patch: { openchamber: { work: { state: 'done', doneAt, suggestDoneAt: null } } }, directory? }` when a card moves to Done and for Done cards not yet marked during reconcile.
- `desktopLocalPort` comes from OpenChamber's `settings.json`; `OPENCHAMBER_DATA_DIR` overrides the data directory when set. If local API is unreachable or password-protected, card still moves and failure is only logged; Done cards are retried once per service run.
- When the panel moves a linked card Review → Done, it also posts `{ channel: 'openchamber.sdk', v: 1, type: 'kb-close-session-tab', payload: { sessionId } }` to its parent frame. The local OpenChamber patch handles that message in `PluginPane` for the `kanban-board` guest: if the session is the active tab it closes the tab through OpenChamber's session-tab close helper (focusing a neighboring tab or new draft), otherwise it removes the session from the stored per-workspace tab sets. Unpatched hosts ignore the unknown message and the card still moves.

## UI implementation notes

- Panel runs in a sandboxed iframe (`sandbox allow-scripts`, no `allow-forms`). Dialogs use `<div role="dialog">`, button click handlers, and Enter handlers on single-line inputs; never native `<form>` submission.
- Modal ("Option A · Composer"): borderless headline title input (`Session Title`, no dialog heading/subtitle/body title), Project chip below title, prompt composer as primary canvas with attachments inside and Attach/Dictate in its footer, one-row `Agent | Model | Thinking` config strip, Model stacks below Agent/Thinking at `max-width: 520px`. Footer shows Saved/Delete for edit cards; no Save/Cancel buttons.
- Board ("Signal"): there is no top bar; the board opens directly on five unboxed lanes with stage icon tiles (pencil, list checks, activity, eye, circle check), sentence-case titles, and right-aligned counts. When the board has zero cards, all five lanes are replaced by the Flowline empty state (`renderEmptyFlow()`): a five-step stage strip (tiles connected by a hairline, stage labels), the headline "From prompt to done.", a short line explaining Ready → In Progress, the primary New card button, and a sync note. When the board has cards but Draft is empty, the Draft lane shows its inline primary New card button inside a slim drop slot (`.drop-rail-draft`, followed by "or drop a card here"); once Draft has cards, a `+` icon button (`.column-add`, aria-label "New card") in the Draft lane header opens the same modal. All `button[data-new-card]` buttons share disabled/busy state through `syncNewCardButtons()`. Every color/tint derives from the OpenChamber `--oc-*`/`--kb-*` theme tokens.
- Sparse lanes ("Wide lanes"): a lane holding exactly one card stretches that card to fill the lane (`.column-body.is-solo` + `.card.is-wide`, capped at 560px; Model and Agent share one row at panel widths ≥400px). Lanes with two or more cards keep fixed 230px cards in a horizontal row that never wraps. Empty stages show a slim dashed drop slot (`.drop-rail`, "Drop a card here"); the per-lane rule applies to Done too, so a lone Done card also stretches.
- Board gallery: lanes with two or more cards are one horizontal row of fixed 230px cards that never wrap; cards are the only surfaces. Drag sideways on card/row to scroll (6px scrollbar under the row, Shift+wheel scrolls); scrolling or resizing toggles `.fade-left` / `.fade-right` mask fades on `.column-body`. Drag a card up/down onto another section to move; drop targets outline `.column-body` (dashed target, solid hover, min-height on empty lanes). No card-face action buttons; Delete/Open session live in the modal (Open session direct on linked In Progress/Review/Done click).
- Card faces: bolder 14px title (Done 13px and quieter), Draft prompt preview (or "No prompt yet"), reason/attempt badges with a tone dot (`mini-spinner` hides the dot), ghost project control (`.chip`; locked on In Progress+) with an attachment paperclip count (icon + count + `sr-only` "file(s)"), `dl.card-meta` Model/Agent spec rows (uppercase micro labels, mono override model), one footer timestamp (`Updated` / `Started` / `Done`; full Created + end time in the title tooltip), and a muted `arrowUpRight` open hint on linked cards. Needs input / Start interrupted tint the whole card with warning tokens (`.is-alert-warning`); Review failed / Start failed use error tokens (`.is-alert-error`); Done cards use a quieter surface and title.
- Auto-save request conflicts/state checks: card mutations send `expectedRevision`; conflicts show **Reload latest**. Delete confirms first and never deletes sessions.

## Storage

One versioned JSON file, `state.json`, lives in `OPENCHAMBER_SERVICE_DATA_DIR`. Writes are atomic (temp file + rename) and serialized. If the file cannot be read or validated, service refuses writes and shows the error rather than overwriting it. Attachment bytes live in `<dataDir>/attachments/<id>`.

Global state (schema version 1):

- `schemaVersion`: `1`
- `lastUsedProject`: `{ id, label } | null`
- `sidebarSyncSince`: optional timestamp — creation-time baseline for auto-importing new sidebar sessions (set by the first successful session sync; older sessions are not imported)
- `cards`: newest first

Per card:

- `id`, `title`, `prompt`, `column` (`draft` | `ready` | `in-progress` | `review` | `done`)
- `project`: `{ id, label }` (cached label; Chats id is `openchamber:chats`)
- `model`: `{ providerID, modelID } | null`
- `variant`: `string | null` (thinking level)
- `agent`: `string | null`
- `linkedSessionId`, `linkedDirectory`, `linkedAt`
- `reviewReason`: `'needs-input' | 'finished' | 'failed' | null`
- `startAttempt`: `{ id, state: 'starting' | 'failed' | 'interrupted', startedAt, endedAt?, error? } | null`
- `createdAt`, `updatedAt`, `startedAt`, `doneAt`, `revision`
- `attachments`: `[{ id, filename, mimeType, size }]` (omitted when empty; at most 8; bytes in `<dataDir>/attachments/<id>`)
- `imported: true` (only on cards auto-imported from OpenChamber sidebar session state; omitted otherwise; imported cards may have empty prompt)

## Service API

The service listens on `127.0.0.1:$OPENCHAMBER_SERVICE_PORT` and requires `Authorization: Bearer $OPENCHAMBER_SERVICE_TOKEN` on every request, including `/health`. The panel reaches it only through `host.serviceRequest`.

| Method & path | Body | Result |
| --- | --- | --- |
| `GET /health` | — | `200 { ok: true, storage: 'ok' \| 'error' }` |
| `GET /state` | — | `200 { ok: true, state, storageError, defaults: { model, variant, agent }, agents: string[], modelCatalog: { defaultModel, variants } }` |
| `POST /cards` | `{ title?, prompt?, project?, model?, variant?, agent? }` | `201 { ok: true, card }` |
| `PATCH /cards/:id` | `{ expectedRevision, title?, prompt?, project?, model?, variant?, agent? }` | `200 { ok: true, card }` |
| `POST /cards/:id/transition` | `{ expectedRevision, to: 'ready' \| 'draft' \| 'done' }` | `200 { ok: true, card }` |
| `POST /cards/:id/start` | `{ expectedRevision }` | `202 { ok: true, card, attemptId }` — host call runs after reply |
| `POST /cards/:id/retry-start` | `{ expectedRevision }` | `202 { ok: true, card, attemptId }` |
| `POST /cards/:id/return-to-ready` | `{ expectedRevision }` | `200 { ok: true, card }` |
| `DELETE /cards/:id` | optional `{ expectedRevision }` | `200 { ok: true, deletedId }` — also removes attachment files |
| `POST /cards/:id/attachments` | query `filename`, `mimeType`, optional `expectedRevision` + raw bytes (≤10 MiB), or JSON `{ filename, mimeType, dataBase64, expectedRevision? }` | `201 { ok: true, card, attachment }` — Draft only |
| `DELETE /cards/:id/attachments/:attachmentId` | optional `{ expectedRevision }` | `200 { ok: true, card, removedId }` — Draft only; removes file |
| `GET /attachments/:id/content` | — | `200` raw bytes with attachment `Content-Type` |
| `GET /attachments/:id` | — | `200 { ok: true, attachment, dataUrl }` for files ≤5 MiB (inline preview fallback) |
| `POST /projects/add` | `{ path }` | `200 { ok: true, path, project: { id, label, directory } }` — adds folder to OpenChamber projects via local API |
| `POST /projects/pick` | — | `202 { ok: true, pickId }` — starts the native OS folder picker; one active picker at a time |
| `GET /projects/pick/:pickId` | — | `200 { ok: true, status: 'pending' }` (after holding the poll up to 10 s), `200 { ok: true, status: 'picked', path }`, or `200 { ok: true, status: 'cancelled' }`; terminal results remove the job |
| `POST /reconcile` | — | `200 { ok: true, checked, changed, changedIds, errors, notice }` |
| `POST /dictation/transcribe` | raw `audio/pcm;rate=16000;bits=16` bytes (≤8 MiB), or `{ audioBase64 }` JSON (≤12 MiB) | `200 { ok: true, text }` |
| `POST /session-events` | OpenChamber session event wire body | `200 { ok: true }` or `200 { ok: false, error }`; malformed body `400` |

Errors use `{ ok: false, code, error }`:

- `400` validation (`VALIDATION`, `TOO_MANY_ATTACHMENTS`)
- `404` missing card/attachment/picker job (`NOT_FOUND`, `ATTACHMENT_MISSING`)
- `409` conflicts/locks (`REVISION_CONFLICT`, `CARD_LOCKED`, `INVALID_TRANSITION`, `START_IN_FLIGHT`, `ALREADY_STARTED`, `PICKER_IN_FLIGHT`, `STATE_UNREADABLE`, `DICTATION_DISABLED`, `DICTATION_NOT_CONFIGURED`)
- `413` oversized body/attachment (`PAYLOAD_TOO_LARGE`, `ATTACHMENT_TOO_LARGE`, `ATTACHMENTS_TOO_LARGE`)
- `500` storage write failure / internal error
- `502`/`503`/`504` for OpenChamber/picker failures and timeouts (`PROJECT_ADD_FAILED`, `PROJECT_PICK_FAILED`, `SERVICE_SHUTTING_DOWN`, `DICTATION_FAILED`, `DICTATION_UNAVAILABLE`, `DICTATION_MODEL_DOWNLOADING`, `DICTATION_TIMEOUT`)

## OpenChamber host and local API calls

The service uses `createServiceHost({ env })` for:

- `sessions.start({ projectId, title, prompt, model?, variant?, agent? })` — background call while a card without attachments is Starting. `model` is `providerID/modelID` only when overridden; `variant` and `agent` only when set. `projectId` is `openchamber:chats` for Chats.
- `sessions.status(sessionId)` — reconciliation only.
- `setMark({ sessionId }, { icon: 'question-line', tone: 'warning', text: 'Needs input' } | null)`.
- `emit('state-changed', { at })` — open panels reload `/state`.

Local desktop API calls (base `http://127.0.0.1:<desktopLocalPort>`):

- `POST /api/openchamber/sessions` then `POST /api/session/<sessionId>/prompt?directory=…` — start cards with attachments and send file parts.
- `POST /api/openchamber/sessions/:sessionId/metadata` — mark Done in OpenChamber's In work list.
- `PATCH /api/session/<sessionId>` with `{ title }` and an encoded `x-opencode-directory` header — rename a linked session when its card title changes.
- `POST /api/openchamber/directory` — add a project folder `{ path }`.
- `GET /api/session?limit=200[&cursor=…]` and `GET /api/project` — read sessions/projects for sidebar sync.
- `GET /api/model` and `GET /api/model/default` — model catalog and variants for Thinking.
- `ws://127.0.0.1:<desktopLocalPort>/api/dictation/ws` — transcribe recorded audio with OpenChamber's configured dictation provider/model.

## Decisions and limits

- No background timers/polling loops, schedules, database, or runtime dependencies beyond bundled SDK helpers. Short-lived timers exist only for dictation clock/timeouts/2-minute cap and folder-picker poll waits/process lifetime. The project folder picker runs on the OpenChamber host machine; a remote/headless server needs zenity or kdialog on Linux.
- Auto-imported sessions skip chat/child/archived/untracked/pinned rules as documented above; `sessionWorkEnabled` off disables In work imports.
- `turn-started` cannot tell a typed prompt from answering a question, a retry, or an automatic continuation; all count as a new turn.
- Session events are at-most-once and not replayed after downtime. Reconciliation restores busy/idle/waiting state, but a failure during downtime can appear as Finished.
- A failed start can leave an unsent session if OpenChamber created it but failed before returning its ID. Retry start warns before retrying; the extension never retries automatically.
- Pinning extension-opened sessions into their own tabs and closing a session tab on Done are local host patches, not extension APIs in OpenChamber 2.12. They work after running `bun scripts/patch-openchamber-newtab.ts` against the installed web-dist and reloading OpenChamber; the extension degrades to standard behavior without the patch.
- Out of scope for v1: manual card ordering within a column (drag only moves between sections; Done is automatically ordered newest-finished first), card-face action buttons, search/filter, automatic retry, retry-turn button, per-project defaults, archive/bulk clear, custom notifications, phone-specific layout (`panel.mobile` not set).

## Testing notes

- `scripts/smoke.ts` covers every route, failure path, mark transition, sidebar sync, two-way session title sync, session deletion via event and reconcile (including attachment cleanup), dictation, attachment upload/lock/start/cleanup, add project, restart persistence, and corruption guard (sections 1–14), including picker route validation.
- `test/titles.test.ts` covers the session title rename request; `test/project-picker.test.ts` covers native picker command orchestration/output parsing for Windows/macOS/Linux and the pick-job manager; `test/picker-http.test.ts` covers the picker HTTP routes end-to-end.
- When present locally, `.scratch/ui-harness` boots the built `service/main.js` and serves the built `panel/` against a mock OpenChamber host. It supports forced start success/failure/hold, session status control, session events, dictation WebSocket mock, model picker mock, project directory mock, mocked folder picker results, and screenshot generation.
- Those browser tests assert Composer layout, dark menus, model-aware Thinking and resets, auto-save flush/create/blank rules, attachment and dictation flows, add-project flow (native picker start/poll via the proxy, busy state, cancel, errors, selection), and layout/overflow checks.
- CI (`check.yml`) runs typecheck, unit tests, `openchamber-guest-check`, and service smoke test.
