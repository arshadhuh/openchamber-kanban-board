# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

OpenChamber power users: developers running AI coding sessions across one or more projects who want a pipeline view instead of scrolling the sidebar.

## Product Purpose

Kanban Board for OpenChamber turns prompt ideas into real OpenChamber sessions and tracks every project on one five-column board (Draft → Ready → In Progress → Review → Done). Success means the board can replace the sidebar: every active and finished session has a clear place, and the user always knows what is next, what is running, and what needs their reply.

## Positioning

A two-way live mirror of OpenChamber sessions, not a separate to-do list: dragging a card starts a real session or marks one done, OpenChamber session events move cards automatically, and sidebar/done state syncs in both directions.

## Operating Context

Lives inside OpenChamber 2.12+ as a right-hand rail panel (sandboxed iframe) backed by a local loopback service, desktop-first on Windows, macOS, and Linux. Users plan cards across project chips, drag Ready → In Progress to start a session, answer Review cards when the agent needs input, and drag Review → Done to finish.

## Capabilities and Constraints

- Local-only: prompts, attachments, sessions, and board state stay on the user's machine; no accounts, extra servers, or network calls beyond OpenChamber's local desktop API.
- Follows OpenChamber theme tokens (`--oc-*` colors, fonts, radius) through `applyHostReady`, so light and dark themes match the app.
- Desktop-first rail panel: cards are fixed 230px wide in horizontal rows; no phone-specific layout.
- Built on the OpenChamber 2.12+ guest SDK and local desktop API; no extra runtime dependencies.
- English only for now.
- Card order is fixed within a row (Done is newest-finished first); drag moves cards between columns only. No manual reordering, search, filters, auto-retry, or card-face action buttons.
- Auto-imported sidebar cards are flagged `imported` and have no prompt field; archiving/untracking them follows OpenChamber sidebar rules.

## Brand Commitments

- Name: Kanban Board for OpenChamber.
- Voice: confident, punchy, simple ("the best Kanban board extension ever built"; "Simple on purpose.").
- Look: clean, OpenChamber-native, dark-first UI; accent and surfaces come from the host theme (orange primary in the current dark theme), never a fixed brand color.

## Evidence on Hand

- `README.md`: product overview, workflow, FAQ, and screenshots.
- `docs/screenshots/`: `board.png`, `composer.png`, `thinking-menu.png`, `add-project.png`.
- `AGENTS.md`: full architecture, service API, storage schema, and contributor rules.
- `icon.svg`: extension icon.
- No case studies or metrics beyond the README quote; do not fabricate testimonials or benchmarks.

## Product Principles

- Simple on purpose: the board shows the pipeline, not configuration.
- The card is the session: every card maps to a real OpenChamber session where it matters; never duplicate tracking.
- Local and private by default: no extra accounts, servers, or network calls.
- Calm automation: events and sync move cards for you, but Done is manual, final, and never reversed by events.
- Match OpenChamber: use its theme, projects, agents, models, dictation, and folder picker instead of building parallel ones.

## Accessibility & Inclusion

- Follow OpenChamber's theme tokens and contrast values (host-computed `*-text` colors for tinted text).
- Keyboard-friendly menus and dialogs (Escape, Tab, Arrow/Home/End, focus-visible outlines) and reduced-motion handling for the dictation pulse.
- Runs in a sandboxed iframe without `allow-forms`: dialogs use `role="dialog"` and button/Enter handlers, never native form submission.
