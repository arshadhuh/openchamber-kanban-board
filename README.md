# Kanban Board for OpenChamber

**Kanban Board for OpenChamber** is the best Kanban board extension ever built for OpenChamber. It turns prompt ideas into real AI coding sessions, tracks every project on one five-column board, and syncs two ways with your live sessions.

> It replaced my sidebar completely and made me 10x more productive. Simple on purpose.

**Draft → Ready → In Progress → Review → Done**

[Install in 10 seconds](#install-in-10-seconds) · [Why it helps](#why-it-helps) · [Two-way sync](#two-way-sync-why-it-changes-everything) · [See it in action](#see-it-in-action) · [FAQ](#faq) · [Technical reference](AGENTS.md)

![Kanban Board for OpenChamber showing five rows: Draft, Ready, In Progress, Review, and Done](docs/screenshots/board.png)

## The problem

Your AI work is scattered across a sidebar. You start a prompt, wait for it to finish, answer a question, jump to another project, and lose track of what is next, what is running, and what needs your reply. The sidebar lists sessions; it does not show your pipeline.

## Why it helps

One board for every OpenChamber project, with your real sessions underneath.

- **Capture ideas before they vanish.** Write a title and prompt, dictate it, paste an image, or attach files in a composer-style card. Everything auto-saves.
- **Turn a card into a session with a drag.** Move a Ready card to In Progress and OpenChamber starts the real session with the card's project, agent, model, and thinking level.
- **See what needs you at a glance.** OpenChamber events move cards automatically. Questions and permission requests land in **Review · Needs input** and add a warning mark in the sidebar.
- **Open work in one click.** Click a linked In Progress, Review, or Done card to jump straight to its OpenChamber session.
- **Work across projects without switching context.** Every card has its own project chip. Use **+** beside it to pick a new folder in the system folder picker and add it to OpenChamber without leaving the card.
- **Use the models and agents you already configured.** Agent, Model, and Thinking menus show real OpenChamber options, and Thinking adapts to each model's supported levels.

## Two-way sync: why it changes everything

This is the feature that let me drop the sidebar. The board is not a separate to-do list — it is a live view of your OpenChamber sessions, in both directions.

| Direction | What happens | Why it helps |
| --- | --- | --- |
| **OpenChamber → Board** | Sessions in **In work** appear automatically — and so do brand-new sessions you start from OpenChamber's own sidebar, project or **Chats**: busy → **In Progress**, waiting → **Review · Needs input**, idle → **Review · Finished**. Sessions marked done → **Done**. Session renames — manual or **Rename with AI** — update the linked card title. Reopening a done session moves its card back; archiving an auto-imported session removes its card; deleting a session removes its linked card from the board (including board-created and Done cards). | Every active and finished session across all projects lands in one place. You never lose track of work you started elsewhere. |
| **Board → OpenChamber** | Dragging **Ready → In Progress** starts a session. Dragging **Review → Done** marks the session done in OpenChamber's In work list and closes its session tab when the local host patch is installed. Editing a linked card's title renames its session. A **Needs input** card marks the session in the sidebar. Live turn events move cards between In Progress and Review. | You steer work from the board while OpenChamber stays in sync. The sidebar becomes optional. |

**What it means day to day:** start a session in OpenChamber and it shows up on the board. Start from a card and it becomes a real session. Mark a card Done and it leaves OpenChamber's In work list. One workflow, no duplicate tracking.

## Install in 10 seconds

Requires **OpenChamber 2.12.0 or newer**.

Open **Settings → Extensions**, click **Add**, and paste this link:

```text
https://github.com/arshadhuh/openchamber-kanban-board
```

Click install. You're good to go.

No build step, no API keys, no extra setup. The extension uses your existing OpenChamber projects, agents, models, dictation, and local server.

## A simple workflow that ships

1. **Brain-dump in Draft.** Create cards for every idea, across any project. Type, dictate, or attach a screenshot.
2. **Shape it in Ready.** Add the title, prompt, project, agent, model, and thinking level. Drag it to Ready when it is clear.
3. **Start work.** Drag Ready → In Progress. OpenChamber creates the session and runs it.
4. **Respond when needed.** The card jumps to **Review · Needs input** when the agent asks a question or needs permission.
5. **Finish.** Drag Review → Done. The session is marked done in OpenChamber too, and its session tab closes with the local host patch.

## See it in action

### A composer, not a form

Title, prompt, project, attachments, dictation, and Agent · Model · Thinking in one place. Changes save automatically; there is no Save button to remember.

![Card modal showing a title, prompt with an attached image, and Agent, Model, and Thinking controls](docs/screenshots/composer.png)

### Thinking options that match your model

Pick a model and the Thinking menu shows that model's real levels from OpenChamber's live model catalog. Unsupported saved values reset to `default` automatically.

![Thinking menu open on a card, showing default, none, low, high, and max](docs/screenshots/thinking-menu.png)

### Add a project right from the card

Click **+** beside the Project chip.

![System folder picker opened by the Add project button](docs/screenshots/add-project.png)

## How it works

Kanban Board is a lightweight rail-panel extension plus a local loopback service. The panel talks to OpenChamber through its extension SDK. The service saves cards to one atomic JSON file and uses OpenChamber's local API for sessions, model metadata, project registration, dictation, and sidebar state. No extra account, server, or network calls.

## Permissions and privacy

The install dialog asks for **Sessions** (projects and live session state), **Microphone** (only while dictating), **Local service** (one loopback process), **Session control** (start and read status only), **Session events** (identifiers only, no message content), and **Sidebar marks**.

There is no files, network, notifications, transcript, or answer-reading permission. Everything stays on your machine.

## Status and limits

**Stable · desktop-first · MIT licensed · OpenChamber 2.12+**

- Sidebar sync, title sync, dictation, starting cards with attachments, and adding projects use OpenChamber's local desktop API. If it is unreachable or protected by a UI password, those actions show an error or stay pending; the board keeps working. Adding a project opens your system's folder picker (on Linux it uses `zenity` or `kdialog`).
- Pinning extension-opened sessions into separate tabs and closing a session tab on Review → Done use a local OpenChamber host patch (`scripts/patch-openchamber-newtab.ts`). Without it, the board still works; opening a session may reuse the preview tab and a Done card's tab stays open.
- Card order is fixed within a row: Draft, Ready, In Progress, and Review follow the board queue (newest created or imported first); **Done** shows the most recently finished card first (using OpenChamber's done time for imported sessions). Drag moves cards between columns. No manual reordering, search, filters, auto-retry, or card-face action buttons in this version.
- Full architecture, API reference, storage schema, and contributor notes live in [AGENTS.md](AGENTS.md).

## FAQ

### Is Kanban Board an official OpenChamber extension?

It is a community-built, open-source extension that uses OpenChamber's extension SDK and local API. It is MIT licensed.

### Does it replace the OpenChamber sidebar?

In practice, yes — for planning and tracking work. The board mirrors sessions both ways, and clicking a linked card opens the session when you need the full chat view.

### Can I use it across multiple projects?

Yes. Every card carries its own project chip (**Chats** or any added project). Click **+** in the card modal and pick a folder in the system folder picker to add a project.

### Does moving a card to Done delete my session?

No. Done marks the linked session as done in OpenChamber's In work list and closes its session tab when the local host patch is installed. Deleting a card never deletes the session either.

### What happens if I delete a session in OpenChamber?

Its linked card is removed from the board automatically — whether it was auto-imported or created on the board, and even if it was in Review or Done. Attachment files for that card are cleaned up too.

### Does two-way sync change my prompts or transcripts?

No. The extension reads session identifiers, titles, status, and metadata for sync. It does not request transcript or message-content access. Starting a card creates a session with the prompt and files you wrote.

### Does it send my data anywhere?

No. Everything runs locally through OpenChamber.

## Development

```bash
bun install
bun run verify
```

See [AGENTS.md](AGENTS.md) for architecture, service API, storage schema, tests, and browser harness notes.

## License

[MIT](LICENSE) © 2026 Arshad Ahmad
