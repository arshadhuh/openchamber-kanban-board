# Kanban Board — OpenChamber extension

A lightweight rail-panel extension that turns prompt ideas into real OpenChamber sessions and tracks them on one five-column board across all projects.

**Columns:** Draft → Ready → In Progress → Review → Done

Every card carries its own project chip (**Chats** or any added project). There is no board-level project selector; changing a chip never moves an existing session.

## Install

OpenChamber 2.12.0 or newer is required.

Install from GitHub:

```
openchamber://extensions/install?url=https%3A%2F%2Fgithub.com%2Farshadhuh%2Fopenchamber-kanban-board
```

On the development machine you can install straight from this folder:

```
openchamber://extensions/install?path=C:/Users/Admin/Desktop/Projects/kanban-board
```

Or open **Settings → Extensions → Add** and choose the GitHub URL or the folder `C:\Users\Admin\Desktop\Projects\kanban-board`. Folder installs run from this folder: edit `src/`, run `bun run build`, then reload the extension. Installs from GitHub copy the built package (`panel/` and `service/` bundles included); update by bumping `version` in `package.json`.

### Approval items

The install dialog asks for these, and nothing else:

- **Sessions** — read the project list and live session state (for sidebar sync) and open linked sessions.
- **Microphone** — capture your voice while dictating in the card prompt modal, through OpenChamber's own microphone sharing (`host.openMicrophone`), so the recording can be transcribed by OpenChamber's dictation service.
- **Local service** — a local Node process on loopback that keeps running while OpenChamber runs.
- **Session control** — start a session and read its status. No answers, no replies, no transcript.
- **Session events** — `turn-started`, `turn-finished`, `turn-failed`, `permission-asked`, `question-asked` (identifiers only; `content` is not requested).
- **Sidebar marks** — a warning mark on sessions that need input.

There is no files, network, notifications, transcript or answer-answering permission. The microphone is only open while dictating. OpenChamber's own notification settings still cover "asks a question" and "needs permission".

## Using the board

- **New card** creates a Draft. A card can stay incomplete in Draft; **dragging it to Ready** requires a title, a non-empty prompt, and an available project chip. The prompt locks when the card enters Ready. Model, thinking, and agent can be set when creating the card or while it is in Draft or Ready.
- **Moving cards:** cards have no action buttons; drag a card onto another section instead. Manual moves are Draft → Ready, Ready → Draft, Review → Done, Ready → In Progress (starts work), and a failed/interrupted In Progress card back to Ready (clears the failed start). Clicking a Draft or Ready card (or an unlinked card) opens its modal instead of moving it; clicking a linked In Progress, Review, or Done card opens its OpenChamber session.
- **Card editor layout:** the modal uses a composer-first layout. The editable session title is a headline at the top, with the Project chip directly beneath it. The Prompt box is the primary canvas, with Attach and Dictate built into its footer and attachments inside it. Agent, Model, and Thinking share one compact configuration row below the prompt; on narrow panels Model moves to a full row beneath Agent and Thinking.
- **Auto-save:** card changes save automatically — text edits after a short pause and project/model/thinking/agent selections immediately. There are no Save or Cancel buttons; closing the dialog with the X button, Esc, or clicking outside flushes pending edits first. Editing an existing card shows a quiet **Saving…** / **Saved** status in the modal footer, and Delete sits on the opposite side of that footer. New cards are created as soon as the title, prompt, or an attachment has content.
- **Attachments:** in the Draft / new-card prompt composer, an **Attach** (paperclip) button sits in the composer toolbar below the prompt text next to **Dictate**. Pick one or more files to attach them and insert `[filename]` markers at the cursor (with spacing when needed). You can also paste images from the clipboard into the Prompt field; the image is attached and its marker is inserted at the cursor (if the clipboard also has text, that text is inserted above the markers). Image attachments show thumbnails; other files show a file icon and name. Use the **×** on a chip to remove it (its marker is removed from the prompt too). Attachments are part of the prompt: they lock when the card moves to Ready, remain visible read-only on Ready and later cards, and are sent with the first prompt as file parts so the model can see images. Limits: up to 8 files per card, 10 MB per file, 25 MB total; PNG, JPEG, GIF, WebP, and AVIF images get thumbnails, other files are sent as file parts with their filename. Card faces show a paperclip count. Starting a card with attachments uses OpenChamber's local API (create the session, then send the prompt with files), so it needs OpenChamber's desktop local API reachable and not protected by a UI password.
- **Dictation:** in the Draft / new-card prompt composer, a **Dictate** button sits in the composer toolbar below the prompt text. Press it, allow microphone access if OpenChamber asks, speak, then press **Stop dictation**. The audio is transcribed with OpenChamber's own dictation setup (Settings → Voice; local Parakeet by default) and the text is inserted at the cursor/selection in the prompt (with spacing when appended), then auto-saved. Recording stops itself at 2 minutes, shows a live elapsed timer, and `Esc` cancels dictation before closing the modal; closing the modal also stops the microphone. The button is not shown on Ready and later cards (locked prompt) or imported cards (no Prompt field). There is no live partial text while recording; the transcript appears once you stop.
- **Card gallery:** each section lays its cards in one horizontal row (cards never wrap below). Drag sideways on a card or the row background to scroll it, use the horizontal scrollbar under the row, or Shift + mouse wheel; drag a card up or down onto another section to move it.
- **Project chip:** click it in Draft or Ready to pick Chats or an added project. The **+** button beside the Project dropdown opens an inline **Add project** panel: enter a folder path, then **Add project** (or press Enter). OpenChamber registers the folder and the new project is selected on the card immediately; `Esc` or **Cancel** closes only the add panel. Like the chip, the button is available on Draft and Ready cards and locks once work starts. New cards pre-fill the last project picked on a card; if that project is no longer available the board falls back to the currently open project, then Chats. Once work starts, the chip locks.
- **Model, thinking, and agent:** cards show OpenChamber's configured defaults (`defaultModel`, `defaultVariant`, and `defaultAgent` from OpenChamber's settings) until overridden, with the thinking level merged into the model as `model / max`. On Draft and Ready card faces the model is shortened to its last ID segment (for example `deepseek-v4.1-flash-1214 / max`); In Progress, Review, and Done cards have no Model field, and the Draft/Ready modal keeps the full `provider/model` and thinking in its configuration row. In the editor, each cell shows the effective value plus a **Default** pill while it is using OpenChamber's default. Clicking the **Model** cell opens OpenChamber's own picker; when overridden, a reset button replaces the Default pill and clears the model override. Clicking **Thinking** opens a dark menu with `default` plus the thinking levels that the **currently selected model** actually supports, using OpenChamber's live model catalog (`GET /api/model` through the extension service). Changing the model refreshes the menu; if the saved thinking level is not supported by the new model, it resets to `default` and auto-saves. A model with no thinking levels shows only `default` (with a note in the menu), and the effective default label also comes from the selected model's supported levels. If model metadata is unavailable or the model is unknown to the catalog, the menu falls back to `default`, `none`, `low`, `high`, and `max` without resetting existing values. Clicking **Agent** opens a dark menu with **Default** plus the real agents — built-ins displayed as **Build** and **Plan**, and configured agents such as **ask** (discovered from `~/.config/opencode/agents` / `agent` and inline `agent` entries in `opencode.json`). Choosing **Default** leaves the setting to OpenChamber. Menus match the board's anchored-menu styling rather than native selects, and the Project chip in the modal uses the same menu. Unset values are omitted when starting so OpenChamber applies its own defaults. All three freeze when work starts.
- **Start work:** drag a Ready card to In Progress. The card shows **Starting** while OpenChamber creates the session. The card's title stays editable until Done; everything else is frozen.
- **Start failed:** the card stays In Progress with a **Start failed** badge and the error. Open its modal and use **Retry start**, which warns first because OpenChamber may already have created a session for the failed attempt that the card never learned about. Drag the card back to Ready instead to clear the failure and re-enable project, model, and agent edits; the prompt stays locked until the card moves back to Draft. Nothing retries automatically.
- **Start interrupted:** if the service restarts while an attempt is unfinished, the card shows **Start interrupted** and waits for you. It is never resumed or retried automatically.
- **Automatic Review moves:**
  - `question-asked` / `permission-asked` → **Review · Needs input** (and a warning sidebar mark **Needs input** on the linked session).
  - `turn-finished` → **Review · Finished**.
  - `turn-failed` → **Review · Failed**.
  - `turn-started` on a Review card → back to **In Progress** (answering a question, sending another prompt, retrying, and automatic continuations all count as a new turn).
  - While a card is in Review, events may update its reason, but only a new turn changes its column. Moving a card to Review never stops, pauses, or archives its session.
- **Review → Done** is manual (drag the card to Done) and final. Moving a card to Done also marks its linked session as done in OpenChamber's built-in **In work** list (the same state as the sidebar's green check / **Mark done**), so it leaves In work. In Progress and Review sessions appear in In work through OpenChamber's normal automatic tracking. Clicking a linked In Progress, Review, or Done card opens its OpenChamber session directly; a card in those columns without a linked session opens its card modal (read-only on Done). Those three columns do not show a Model field or model/agent settings. Events and reconciliation never move Done cards; only the sidebar sync below can reopen one.
- **OpenChamber sidebar sync:** the board mirrors the sidebar's session state across all projects, backfilling every existing session on reconcile and following changes while the board is open. Sessions in **In work** become cards — busy sessions in **In Progress**, waiting ones in **Review · Needs input**, idle ones in **Review · Finished**; sessions marked done (green check) become cards in **Done**. Reopening a marked-done session (new message or **Track as in work**) moves its card back to Review / In Progress; archiving or deleting it removes an auto-imported card. Matching the sidebar's In work rule, chat sessions, child sessions, archived sessions, untracked sessions, and pinned sessions (unless `sessionWorkIncludesPinned` is on) are skipped; when `sessionWorkEnabled` is off, no In work sessions are imported. Auto-imported cards take the session's title, project, model, thinking, and agent and have no prompt (the editor hides the Prompt field). Their title is not kept in sync after import. Deleting an auto-imported card does not delete the session; it can come back on a later reconcile while the session is still In work or done.
- **Delete** lives inside the card's modal (not on the card face), asks for confirmation, and never deletes the session. Deleting a card that is in Review · Needs input clears its sidebar mark.
- **Open session** opens directly when clicking a linked In Progress, Review, or Done card, and lives in the card's modal for Draft/Ready or unlinked cards.
- **Sidebar marks** are rebuilt from saved state when the service starts and whenever the board opens / reconciles. One mark remains for a session while any linked card in Review · Needs input points to it.
- **Reconciliation** runs once when the service starts and once whenever the board opens (no timers or polling). It checks linked In Progress / Review cards with `sessions.status`: `waiting` → Review · Needs input; `busy` makes a Review card In Progress; `idle` moves In Progress to Review · Finished and turns Review · Needs input into Finished. Failed status checks leave cards unchanged and show a notice with **Check again**.

## Decisions and limits

- There is no extension-managed default model or agent and no "Save as default" control.
- Agents are discovered from OpenChamber/OpenCode's config files (`~/.config/opencode/agents`, `~/.config/opencode/agent`, and inline `opencode.json` `agent`/`agents` entries); subagent-only, hidden, or disabled entries are skipped. Newly added agents appear in the dropdown after the board reloads `/state`. An unknown agent (for example one removed from config) still shows on cards that already reference it and makes start fail cleanly.
- Default model/thinking/agent values are read from `~/.config/openchamber/settings.json` (`defaultModel` / `defaultVariant` / `defaultAgent`). If that file is unreadable or a key is unset, the UI falls back to "OpenChamber default" (or `default` for thinking).
- OpenChamber's model picker follows the currently open project, not necessarily the card's chip. A model unavailable in the card's target project fails at start, and the card can return to Ready.
- Adding a project from the modal goes through OpenChamber's local desktop API (`POST /api/openchamber/directory` with `{ path }`) via the service, so the folder is added to OpenChamber's own project list (and shows in its sidebar) as well as the card's dropdown. The guest SDK only exposes reading projects, and OpenChamber's directory-explorer dialog belongs to the host window, so a sandboxed extension panel cannot open that dialog itself; the inline panel asks for the folder path instead. If the local API is unreachable or protected by a UI password, the panel shows the error and leaves the card unchanged.
- OpenChamber's In work state is stored in session metadata (`openchamber.work`). OpenChamber 2.12 has no guest host call for writing it, so the service posts the **Mark done** metadata patch to OpenChamber's local desktop API (`127.0.0.1:<desktopLocalPort>`) using the port saved in `settings.json`. If the local API is unreachable or protected by a UI password, the card still moves and the failure is only logged; Done cards are retried on reconciliation once per service run.
- Sidebar sync reads the same local API (`GET /api/session` with cursor pagination and `GET /api/project`) plus `projects`, `sessionWorkEnabled`, and `sessionWorkIncludesPinned` from `settings.json`. If the local API is unavailable or protected by a UI password, the sync is skipped and logged once per error; board-created cards keep working. Live updates rely on the open panel's `onSessions` workspace subscription (best-effort, debounced 500 ms), so a closed board catches up on its next reconcile.
- Thinking metadata comes from the same local API as OpenChamber's built-in composer: the service reads `GET /api/model` and `GET /api/model/default`, reduces them to a compact `modelCatalog` (`defaultModel` plus `provider/model → variant ids`) returned with `GET /state`, and caches it for 60 seconds (with a 20-second failure cooldown and stale fallback). When the local API is unreachable or protected by a UI password, `modelCatalog` is empty and the panel falls back to the legacy thinking list without blocking card edits. The panel resolves the effective model from the card override, else OpenChamber's `defaultModel`, else the catalog default; opening the modal, picking a model, resetting the model, or refreshing state clears any saved thinking value the resolved model does not support.
- Prompt attachments are stored as files in `OPENCHAMBER_SERVICE_DATA_DIR/attachments/<attachmentId>` with only `{ id, filename, mimeType, size }` in `state.json`; removing an attachment or deleting its card removes the file. The panel uploads bytes through `host.serviceRequest` bytes (base64 JSON fallback for small files when a host lacks service bytes) and reads image previews from `GET /attachments/:id/content`.
- A card with attachments cannot use the text-only `sessions.start` guest call (OpenChamber 2.12 does not expose file parts there). Instead the service calls OpenChamber's local desktop API: `POST /api/openchamber/sessions` without a prompt (title, project, and overrides) and then `POST /api/session/<sessionId>/prompt?directory=…` with `{ text, files: [{ uri: data:<mime>;base64,…, name: filename }] }` — the same payload OpenChamber's own composer/message queue sends to OpenCode. If the session is created but sending the prompt with files fails, the card shows **Start failed** with an error naming the session (so Retry start's warning applies). Cards without attachments still use `sessions.start`.
- Prompt dictation reuses OpenChamber's own speech-to-text settings (`dictationEnabled`, `sttProvider`, `sttLanguage`, `sttLocalModel`, `sttOpencodeModel`, and related keys in `settings.json`) over the local desktop WebSocket `ws://127.0.0.1:<desktopLocalPort>/api/dictation/ws`. The panel records the microphone stream from `host.openMicrophone()` and converts it to 16 kHz mono PCM16 in the browser; the service streams it to OpenChamber with the same `start` / `chunk` / `finish` protocol as OpenChamber's own dictation UI. No second speech model or speech API key is bundled or called by the extension. If dictation is turned off, the model is still downloading, or the local API is protected by a UI password, the button shows the error and the prompt is left unchanged.
- Auto-imported cards are flagged `imported` in state and may have an empty prompt. Their title, model, and agent are captured at import; later session renames or model switches do not rewrite the card.
- Imported sessions map to board projects by OpenChamber's project list and `settings.json` project paths (worktrees map to their project root; chat directories map to Chats; unknown paths get a `path_<base64url>` project id).
- `turn-started` cannot tell a typed prompt from answering a question, a retry, or an automatic continuation; all count as a new turn.
- Session events are at-most-once and are not replayed after downtime. Reconciliation restores current busy/idle/waiting state, but a failure that happened while OpenChamber was down can appear as Finished.
- A failed start can leave an unsent session if OpenChamber created it but failed before returning its ID. Retry start warns before trying again; the extension never retries by itself.
- Sidebar marks live only while the service process runs. The manifest uses `keepRunning`, and marks are re-asserted on start and on reconciliation.
- One small versioned JSON file, `state.json`, lives in `OPENCHAMBER_SERVICE_DATA_DIR`. Writes are atomic (temp file + rename) and serialized. If the file cannot be read or validated, the service refuses writes and shows the error rather than overwriting it.
- No background timers or polling loops, schedules, database, or runtime dependencies beyond the bundled SDK helpers. (The dictation flow uses short-lived timers for the recording clock, request timeouts, and the 2-minute cap.)
- Out of scope for v1: manual card ordering within a column (drag only moves between sections), card-face action buttons, search/filter, automatic retry, retry-turn button, per-project defaults, archive/bulk clear, custom notifications, and a phone-specific layout (`panel.mobile` is not set).

## What is stored

Global state (schema version 1):

- `schemaVersion`: `1`
- `lastUsedProject`: `{ id, label } | null`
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
- `attachments`: `[{ id, filename, mimeType, size }]` (omitted when empty; may contain at most 8 entries). File bytes live in `<dataDir>/attachments/<id>`, not in `state.json`.
- `imported: true` (only on cards auto-imported from OpenChamber's sidebar session state; omitted otherwise. Imported cards may have an empty prompt.)

## Service API

The service listens on `127.0.0.1:$OPENCHAMBER_SERVICE_PORT` and requires `Authorization: Bearer $OPENCHAMBER_SERVICE_TOKEN` on every request, including `/health`. The panel reaches it only through `host.serviceRequest`.

| Method & path | Body | Result |
| --- | --- | --- |
| `GET /health` | — | `200 { ok: true, storage: 'ok' \| 'error' }` |
| `GET /state` | — | `200 { ok: true, state, storageError, defaults: { model, variant, agent }, agents: string[] }` |
| `POST /cards` | `{ title?, prompt?, project?, model?, variant?, agent? }` | `201 { ok: true, card }` |
| `PATCH /cards/:id` | `{ expectedRevision, title?, prompt?, project?, model?, variant?, agent? }` | `200 { ok: true, card }` |
| `POST /cards/:id/transition` | `{ expectedRevision, to: 'ready' \| 'draft' \| 'done' }` | `200 { ok: true, card }` |
| `POST /cards/:id/start` | `{ expectedRevision }` | `202 { ok: true, card, attemptId }` — the host call runs after the reply |
| `POST /cards/:id/retry-start` | `{ expectedRevision }` | `202 { ok: true, card, attemptId }` |
| `POST /cards/:id/return-to-ready` | `{ expectedRevision }` | `200 { ok: true, card }` |
| `DELETE /cards/:id` | optional `{ expectedRevision }` | `200 { ok: true, deletedId }` — also removes the card's attachment files |
| `POST /cards/:id/attachments` | query `filename`, `mimeType`, optional `expectedRevision` + raw bytes (up to 10 MiB), or JSON `{ filename, mimeType, dataBase64, expectedRevision? }` | `201 { ok: true, card, attachment }` — only while the card is Draft |
| `DELETE /cards/:id/attachments/:attachmentId` | optional `{ expectedRevision }` | `200 { ok: true, card, removedId }` — only while the card is Draft; removes the file |
| `GET /attachments/:id/content` | — | `200` raw bytes with the attachment's `Content-Type` |
| `GET /attachments/:id` | — | `200 { ok: true, attachment, dataUrl }` for files up to 5 MiB (inline preview fallback) |
| `POST /projects/add` | `{ path }` | `200 { ok: true, path, project: { id, label, directory } }` — adds the folder to OpenChamber's projects via its local API |
| `POST /reconcile` | — | `200 { ok: true, checked, changed, changedIds, errors, notice }` |
| `POST /dictation/transcribe` | raw `audio/pcm;rate=16000;bits=16` bytes (up to 8 MiB), or `{ audioBase64 }` JSON (up to 12 MiB) | `200 { ok: true, text }` |
| `POST /session-events` | OpenChamber session event wire body | `200 { ok: true }` or `200 { ok: false, error }`; malformed body `400` |

Errors use `{ ok: false, code, error }` with `400` validation (`VALIDATION`, `TOO_MANY_ATTACHMENTS`), `404` missing card/attachment (`NOT_FOUND`, `ATTACHMENT_MISSING`), `409` conflicts/locks (`REVISION_CONFLICT`, `CARD_LOCKED`, `INVALID_TRANSITION`, `START_IN_FLIGHT`, `ALREADY_STARTED`, `STATE_UNREADABLE`, `DICTATION_DISABLED`, `DICTATION_NOT_CONFIGURED`), `413` oversized body/attachment (`PAYLOAD_TOO_LARGE`, `ATTACHMENT_TOO_LARGE`, `ATTACHMENTS_TOO_LARGE`), `500` storage write failure / internal error, and `502`/`503`/`504` for OpenChamber failures and timeouts (`PROJECT_ADD_FAILED`, `DICTATION_FAILED`, `DICTATION_UNAVAILABLE`, `DICTATION_MODEL_DOWNLOADING`, `DICTATION_TIMEOUT`).

The service also calls OpenChamber through `createServiceHost({ env })`:

- `sessions.start({ projectId, title, prompt, model?, variant?, agent? })` — a background call while a card without attachments is Starting. `model` is `providerID/modelID` only when overridden; `variant` and `agent` only when set. `projectId` is `openchamber:chats` for Chats.
- `sessions.status(sessionId)` — reconciliation only.
- `POST http://127.0.0.1:<desktopLocalPort>/api/openchamber/sessions` then `POST /api/session/<sessionId>/prompt?directory=…` — when the card has attachments, creates a session (title/project/overrides, no prompt) and sends `{ text, files }` so the files arrive as OpenCode file parts. The first failure is reported on the card as **Start failed**; the never-auto-retried rule is unchanged.
- `setMark({ sessionId }, { icon: 'question-line', tone: 'warning', text: 'Needs input' } | null)`.
- `emit('state-changed', { at })` — open panels reload `/state`.
- `POST http://127.0.0.1:<desktopLocalPort>/api/openchamber/sessions/:sessionId/metadata` — marks a session done in OpenChamber's In work list (`{ patch: { openchamber: { work: { state: 'done', doneAt, suggestDoneAt: null } } }, directory? }`) when a card moves to Done, and for Done cards not yet marked when reconciling. `desktopLocalPort` is read from OpenChamber's `settings.json` (`OPENCHAMBER_DATA_DIR` overrides the data directory when set).
- `POST http://127.0.0.1:<desktopLocalPort>/api/openchamber/directory` — adds a typed project folder path to OpenChamber's project list (`{ path }`); the response carries the registered project row used to select it on the card.
- `GET http://127.0.0.1:<desktopLocalPort>/api/session?limit=200[&cursor=…]` and `GET /api/project` — read every OpenChamber session (metadata `openchamber.work`, archive/child state, projectID, title, directory, model, variant, agent) and the projectID → canonical path map during reconciliation to import/mirror In work and done sessions onto the board.
- `ws://127.0.0.1:<desktopLocalPort>/api/dictation/ws` — transcribe recorded prompt audio with OpenChamber's configured dictation provider/model: send `start` (`format: 'audio/pcm;rate=16000;bits=16'` plus the provider options from `settings.json`), `chunk` frames of base64 PCM16, and `finish` with the last sequence number; wait for `final { text }`. Errors (`model_download_in_progress`, `stt_not_configured`, etc.) are mapped to clear messages for the Dictate button.

## Development

```bash
bun install
bun run typecheck     # tsc --noEmit
bun test              # pure transition / event / validation rules
bun run build         # bundles panel/main.js and service/main.js with openchamber-guest-bundle
bun run check         # openchamber-guest-check
bun run smoke         # built service on loopback with a mock OpenChamber host
bun run verify        # all of the above in order
```

Source layout:

- `src/shared/domain.ts` — pure state machine, locking rules, event mapping, reconciliation mapping, stored-state validation.
- `src/service/` — `store.ts` (atomic JSON persistence), `app.ts` (service logic, start flow, marks, reconcile, sidebar sync), `attachments.ts` (attachment file store and local-API session start with file parts), `work.ts` (OpenChamber In work done marker), `sessions.ts` (OpenChamber session list reader and project mapping), `models.ts` (model catalog reader), `projects.ts` (add project through OpenChamber's local API), `http.ts` (loopback routes), `main.ts` (env + host client).
- `src/panel/` — `main.ts` (panel UI), `dom.ts` (DOM/menu helpers), `../panel/styles.css`, `../panel/index.html`.
- `panel/` and `service/` hold the committed built bundles OpenChamber installs.
- Panels run in a sandboxed iframe with `sandbox allow-scripts` and no `allow-forms`. Dialogs therefore use `<div role="dialog">` with button click handlers (and Enter handlers on single-line inputs), never native `<form>` submission.
- `test/domain.test.ts`, `test/attachments.test.ts`, `test/work.test.ts`, `test/sessions.test.ts`, `test/defaults.test.ts`, `test/agents.test.ts`, `test/dictation.test.ts`, `test/models.test.ts`, `test/projects.test.ts` — unit tests.
- `scripts/smoke.ts` — end-to-end service smoke test (every route, failure, duplicate start, unlock restriction, restart persistence, mark restore, sidebar sync, dictation, attachment upload/lock/start/cleanup, add project, unreadable state guard).

`.scratch/ui-harness/` is a local browser preview harness (ignored by Git) used to verify the panel against the built service; it is not part of the extension package.
