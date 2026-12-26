import {
  HostRequestError,
  connectHost,
  type GuestLoadState,
  type GuestProject,
  type GuestProjectsSnapshot,
  type HostReadyContext,
} from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';

import {
  AGENT_MAX,
  CHATS_SCOPE,
  CHATS_SCOPE_ID,
  COLUMN_LABELS,
  COLUMNS,
  PROMPT_MAX,
  REVIEW_REASON_LABELS,
  TITLE_MAX,
  readyProblems,
  type Card as KanbanCard,
  type Column,
  type KanbanState,
  type ModelRef,
  type ProjectScope,
} from '../shared/domain.ts';
import {
  clear,
  closeActiveMenu,
  errorText,
  formatFull,
  formatRelative,
  h,
  icon,
  toggleAnchoredMenu,
  type IconName,
  type MenuItem,
} from './dom.ts';

// ---------------------------------------------------------------------------
// Host and app state
// ---------------------------------------------------------------------------

const host = connectHost();
const root = document.querySelector<HTMLElement>('#root');
if (!root) throw new Error('Kanban Board could not find #root.');

const overlayRoot = document.querySelector<HTMLElement>('#overlay-root') ?? document.body;

let hostReady: HostReadyContext | null = null;
let currentDirectory: string | null = null;
let mounted = false;

let projects: GuestProject[] = [];
let projectsState: GuestLoadState = 'loading';
let projectsError: string | null = null;
let projectsUnsubscribe: (() => void) | null = null;

type BoardState = {
  status: 'loading' | 'ready' | 'error';
  state: KanbanState | null;
  storageError: string | null;
  error: string | null;
};

const board: BoardState = {
  status: 'loading',
  state: null,
  storageError: null,
  error: null,
};

let refreshError: string | null = null;
let boardNotice: string | null = null;
let reconcileRunning = false;
let reconcileIssue: {
  tone: 'warning' | 'error';
  title: string;
  message: string;
  details: string[];
} | null = null;

const cardErrors = new Map<string, string>();
const pendingActions = new Set<string>();
let newCardBusy = false;
let confirmRetryId: string | null = null;

type MoveTarget = Extract<Column, 'draft' | 'ready' | 'done'>;
type DragState = { cardId: string; targets: Column[] };
let dragState: DragState | null = null;
let dragFromControl = false;
let dragEndedAt = 0;

type Shell = {
  noticesEl: HTMLDivElement;
  boardHost: HTMLDivElement;
  countEl: HTMLSpanElement;
  newCardBtn: HTMLButtonElement;
};

let shell: Shell | null = null;

// ---------------------------------------------------------------------------
// Errors and API
// ---------------------------------------------------------------------------

class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function friendlyHostError(error: unknown, context: 'service' | 'pickModel' | 'openSession' | 'projects' = 'service'): string {
  if (error instanceof HostRequestError) {
    const messages: Record<string, string> = {
      NO_SERVICE: 'The local Kanban service is not available. Approve the local service for Kanban Board in Settings → Extensions, then try again.',
      SERVICE_FAILED: 'The Kanban service failed to start. Check Kanban Board in Settings → Extensions, then try again.',
      REQUEST_FAILED: "The Kanban service didn't answer in time. Your last action may still be applied — reload the board to check.",
      RESPONSE_TOO_LARGE: 'The Kanban service sent an answer that was too large.',
      DISABLED: 'Kanban Board is paused in Settings → Extensions.',
      HOST_TIMEOUT: 'OpenChamber took too long to answer.',
      HOST_REJECTED: 'OpenChamber refused the request.',
      HOST_UNAVAILABLE: 'OpenChamber is not available right now.',
    };
    if (context === 'pickModel') {
      if (error.code === 'UNSUPPORTED') return "The model picker isn't available in this version of OpenChamber.";
      if (error.code === 'HOST_REJECTED') return "OpenChamber couldn't open the model picker right now. Try again.";
    }
    if (context === 'openSession' && error.code === 'NOT_FOUND') {
      return 'That session could not be opened. It may have been deleted.';
    }
    return messages[error.code] ?? (error.message || 'OpenChamber could not complete that request.');
  }
  return errorText(error);
}

async function api<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let response;
  try {
    response = await host.serviceRequest({
      method,
      path,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    throw new ApiError(friendlyHostError(error, 'service'), 0, error instanceof HostRequestError ? error.code : 'HOST_ERROR');
  }

  let data: unknown = null;
  try {
    data = response.body ? JSON.parse(response.body) : null;
  } catch {
    data = null;
  }

  if (response.status >= 200 && response.status < 300 && (!data || (typeof data === 'object' && data !== null && (data as { ok?: unknown }).ok !== false))) {
    return (data ?? {}) as T;
  }

  const record = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
  const message = typeof record.error === 'string' && record.error.trim()
    ? record.error
    : `The Kanban service answered HTTP ${response.status}.`;
  const code = typeof record.code === 'string' ? record.code : `HTTP_${response.status}`;
  throw new ApiError(message, response.status, code);
}

// ---------------------------------------------------------------------------
// Project helpers
// ---------------------------------------------------------------------------

type ProjectChoice = {
  id: string;
  label: string;
  kind: 'chats' | 'project';
};

function getProjectChoices(): ProjectChoice[] {
  const choices: ProjectChoice[] = [{ id: CHATS_SCOPE.id, label: CHATS_SCOPE.label, kind: 'chats' }];
  for (const project of projects) {
    const label = project.name?.trim() || project.id;
    if (project.id === CHATS_SCOPE_ID || choices.some((choice) => choice.id === project.id)) continue;
    choices.push({ id: project.id, label, kind: 'project' });
  }
  return choices;
}

function projectChoiceExists(id: string): boolean {
  return getProjectChoices().some((choice) => choice.id === id);
}

function isProjectUnavailable(id: string): boolean {
  return id !== CHATS_SCOPE_ID && projectsState === 'ready' && !projectChoiceExists(id);
}

function projectDisplay(scope: ProjectScope): { label: string; available: boolean; editableLabel: string } {
  const choice = getProjectChoices().find((entry) => entry.id === scope.id);
  if (choice) return { label: choice.label, available: true, editableLabel: choice.label };
  if (projectsState === 'ready') return { label: scope.label || scope.id, available: false, editableLabel: scope.label || scope.id };
  return { label: scope.label || scope.id, available: true, editableLabel: scope.label || scope.id };
}

function normalizeDirectoryPath(value: string): string {
  let normalized = value.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^[a-zA-Z]:\//.test(normalized)) normalized = normalized.toLowerCase();
  return normalized;
}

function currentProjectFromDirectory(): GuestProject | null {
  if (!currentDirectory) return null;
  const directory = normalizeDirectoryPath(currentDirectory);
  if (!directory) return null;
  let best: GuestProject | null = null;
  let bestLength = -1;
  for (const project of projects) {
    const base = normalizeDirectoryPath(project.directory ?? '');
    if (!base) continue;
    if (directory === base || directory.startsWith(`${base}/`)) {
      if (base.length > bestLength) {
        best = project;
        bestLength = base.length;
      }
    }
  }
  return best;
}

function scopeForChoice(choice: ProjectChoice): ProjectScope {
  return { id: choice.id, label: choice.label };
}

function defaultProjectForNewCard(): ProjectScope {
  const last = board.state?.lastUsedProject;
  if (last) {
    const choice = getProjectChoices().find((entry) => entry.id === last.id);
    if (choice) return scopeForChoice(choice);
    if (projectsState !== 'ready' && last.id) {
      return last.id === CHATS_SCOPE_ID ? { ...CHATS_SCOPE } : { id: last.id, label: last.label || last.id };
    }
  }
  const openProject = currentProjectFromDirectory();
  if (openProject) {
    const choice = getProjectChoices().find((entry) => entry.id === openProject.id && entry.kind === 'project');
    if (choice) return scopeForChoice(choice);
  }
  return { ...CHATS_SCOPE };
}

function canWrite(): boolean {
  return board.status === 'ready' && board.state !== null && board.storageError === null;
}

// ---------------------------------------------------------------------------
// State loading and host events
// ---------------------------------------------------------------------------

function applyProjectsSnapshot(snapshot: GuestProjectsSnapshot): void {
  projectsState = snapshot.state;
  projects = Array.isArray(snapshot.projects) ? snapshot.projects : [];
  projectsError = snapshot.state === 'error' ? "Couldn't load projects from OpenChamber." : null;
  onProjectsChanged();
}

function onProjectsChanged(): void {
  if (shell && board.state) renderBoard();
  if (editor && editorView) syncEditorDom();
}

async function ensureProjectsLoaded(): Promise<void> {
  if (projectsState === 'ready') return;
  try {
    applyProjectsSnapshot(await host.listProjects());
  } catch (error) {
    projectsState = 'error';
    projectsError = friendlyHostError(error, 'projects');
    onProjectsChanged();
  }
}

async function setupProjectsSubscription(): Promise<void> {
  try {
    projectsUnsubscribe = await host.onProjects((snapshot) => {
      applyProjectsSnapshot(snapshot);
    });
  } catch (error) {
    projectsState = 'error';
    projectsError = friendlyHostError(error, 'projects');
    onProjectsChanged();
    try {
      applyProjectsSnapshot(await host.listProjects());
    } catch (fallbackError) {
      projectsError = friendlyHostError(fallbackError, 'projects');
    }
  }
}

function afterStateChanged(): void {
  if (board.state) {
    if (editor && editor.mode === 'edit' && editor.cardId) {
      const card = board.state.cards.find((entry) => entry.id === editor?.cardId);
      if (!card) {
        closeEditorOverlay(false);
        boardNotice = 'The card you were editing no longer exists.';
      }
    }
    if (deleteDialog && !board.state.cards.some((entry) => entry.id === deleteDialog?.cardId)) {
      closeDeleteOverlay(false);
      boardNotice = 'That card no longer exists.';
    }
    if (confirmRetryId) {
      const card = board.state.cards.find((entry) => entry.id === confirmRetryId);
      const stillFailed = card && card.column === 'in-progress' && card.startAttempt
        && (card.startAttempt.state === 'failed' || card.startAttempt.state === 'interrupted');
      if (!stillFailed) confirmRetryId = null;
    }
    for (const id of [...cardErrors.keys()]) {
      if (!board.state.cards.some((entry) => entry.id === id)) cardErrors.delete(id);
    }
  }
}

async function fetchStateOnce(): Promise<void> {
  try {
    const data = await api<{ ok: true; state: KanbanState; storageError: string | null }>('GET', '/state');
    board.state = data.state;
    board.storageError = data.storageError ?? null;
    board.status = 'ready';
    board.error = null;
    refreshError = null;
  } catch (error) {
    const message = errorText(error);
    if (!board.state) {
      board.status = 'error';
      board.error = message;
    } else {
      refreshError = message;
    }
  }
  afterStateChanged();
  renderAll();
}

let reloadPromise: Promise<void> | null = null;
let reloadQueued = false;

function reloadState(): Promise<void> {
  if (reloadPromise) {
    reloadQueued = true;
    return reloadPromise;
  }
  reloadPromise = (async () => {
    try {
      do {
        reloadQueued = false;
        await fetchStateOnce();
      } while (reloadQueued);
    } finally {
      reloadPromise = null;
    }
  })();
  return reloadPromise;
}

type ReconcileReport = {
  ok: true;
  checked: number;
  changed: number;
  changedIds: string[];
  errors: Array<{ cardId: string; title: string; sessionId: string; error: string }>;
  notice: string | null;
};

async function runReconcile(): Promise<void> {
  if (reconcileRunning || board.status !== 'ready' || board.storageError) return;
  reconcileRunning = true;
  renderNotices();
  try {
    const report = await api<ReconcileReport>('POST', '/reconcile');
    const errors = Array.isArray(report.errors) ? report.errors : [];
    if (errors.length > 0) {
      reconcileIssue = {
        tone: 'warning',
        title: "Couldn't check some linked sessions",
        message: report.notice ?? "Some linked sessions couldn't be checked. Their cards were left unchanged.",
        details: errors.map((entry) => `${entry.title || 'Untitled card'}: ${entry.error}`),
      };
    } else {
      reconcileIssue = null;
    }
    await reloadState();
  } catch (error) {
    reconcileIssue = {
      tone: 'error',
      title: "Couldn't check linked sessions",
      message: errorText(error),
      details: [],
    };
  } finally {
    reconcileRunning = false;
    renderNotices();
  }
}

function canReconcileNow(): boolean {
  return board.status === 'ready' && board.storageError === null;
}

async function retryInitialLoad(): Promise<void> {
  board.status = 'loading';
  board.error = null;
  renderAll();
  await reloadState();
  if (canReconcileNow()) void runReconcile();
}

// ---------------------------------------------------------------------------
// Shell and notices
// ---------------------------------------------------------------------------

function mountShell(): void {
  clear(root!);
  const countEl = h('span', { class: 'board-count', text: 'Loading…' });
  const newCardBtn = h(
    'button',
    { class: 'btn btn-primary', type: 'button', onClick: () => void handleNewCardClick() },
    icon('plus', 14),
    h('span', { text: 'New card' }),
  );
  const noticesEl = h('div', { class: 'notices', id: 'notices', 'aria-live': 'polite' });
  const boardHost = h('div', { class: 'board-host' });
  const topbar = h(
    'header',
    { class: 'topbar' },
    h(
      'div',
      { class: 'brand' },
      icon('board', 18, 'brand-icon'),
      h('h1', { text: 'Kanban Board' }),
    ),
    h('div', { class: 'topbar-actions' }, countEl, newCardBtn),
  );
  const app = h('div', { class: 'app' }, topbar, noticesEl, boardHost);
  root!.append(app);
  shell = { noticesEl, boardHost, countEl, newCardBtn };
}

function renderHeader(): void {
  if (!shell) return;
  const cards = board.state?.cards;
  shell.countEl.textContent = cards ? `${cards.length} ${cards.length === 1 ? 'card' : 'cards'}` : '…';
  shell.newCardBtn.disabled = !canWrite() || newCardBusy;
}

type NoticeAction = {
  label: string;
  onClick: () => void;
  icon?: IconName;
  disabled?: boolean;
  variant?: 'secondary' | 'ghost';
};

function noticeBanner(
  tone: 'error' | 'warning' | 'info',
  iconName: IconName,
  title: string,
  message: string | null,
  options: { details?: string[]; actions?: NoticeAction[]; dismiss?: () => void } = {},
): HTMLDivElement {
  const body = h(
    'div',
    { class: 'notice-body' },
    h('div', { class: 'notice-title', text: title }),
    message ? h('div', { class: 'notice-text', text: message }) : null,
    options.details && options.details.length > 0
      ? h(
          'details',
          { class: 'notice-details' },
          h('summary', { text: `Details (${options.details.length})` }),
          h('ul', null, ...options.details.map((detail) => h('li', { text: detail }))),
        )
      : null,
  );
  const actions = h('div', { class: 'notice-actions' });
  for (const action of options.actions ?? []) {
    actions.append(
      h(
        'button',
        {
          class: `btn btn-sm ${action.variant === 'ghost' ? 'btn-ghost' : 'btn-secondary'}`,
          type: 'button',
          disabled: action.disabled,
          onClick: action.onClick,
        },
        action.icon ? icon(action.icon, 12) : null,
        h('span', { text: action.label }),
      ),
    );
  }
  if (options.dismiss) {
    actions.append(
      h(
        'button',
        { class: 'icon-btn', type: 'button', 'aria-label': 'Dismiss notice', title: 'Dismiss', onClick: options.dismiss },
        icon('close', 13),
      ),
    );
  }
  return h(
    'div',
    { class: `notice notice-${tone}`, role: tone === 'error' ? 'alert' : 'status' },
    icon(iconName, 15, 'notice-icon'),
    body,
    actions.childNodes.length > 0 ? actions : null,
  );
}

function renderNotices(): void {
  if (!shell) return;
  clear(shell.noticesEl);
  const banners: HTMLElement[] = [];

  if (board.storageError) {
    banners.push(
      noticeBanner(
        'error',
        'alert',
        'State file unreadable — writes are disabled',
        board.storageError,
        {
          details: ['Fix or move the state file, then restart the Kanban Board extension service. The file has not been overwritten.'],
        },
      ),
    );
  }

  if (refreshError) {
    banners.push(
      noticeBanner('warning', 'alert', "Couldn't refresh the board", refreshError, {
        actions: [
          {
            label: 'Retry',
            icon: 'refresh',
            onClick: () => {
              void (async () => {
                await reloadState();
                if (board.status === 'ready' && !board.storageError) void runReconcile();
              })();
            },
          },
        ],
        dismiss: () => {
          refreshError = null;
          renderNotices();
        },
      }),
    );
  }

  if (reconcileIssue) {
    const current = reconcileIssue;
    banners.push(
      noticeBanner(current.tone === 'warning' ? 'warning' : 'error', current.tone === 'warning' ? 'alert' : 'alert', current.title, current.message, {
        details: current.details,
        actions: [
          {
            label: reconcileRunning ? 'Checking…' : 'Check again',
            icon: 'refresh',
            disabled: reconcileRunning || Boolean(board.storageError),
            onClick: () => void runReconcile(),
          },
        ],
        dismiss: () => {
          reconcileIssue = null;
          renderNotices();
        },
      }),
    );
  }

  if (projectsError && projectsState === 'error' && board.state) {
    banners.push(
      noticeBanner('info', 'info', 'Project list unavailable', `${projectsError} Cards keep their saved project chips; open a card to choose from what is available.`, {
        dismiss: () => {
          projectsError = null;
          renderNotices();
        },
      }),
    );
  }

  if (boardNotice) {
    banners.push(
      noticeBanner('info', 'info', 'Notice', boardNotice, {
        dismiss: () => {
          boardNotice = null;
          renderNotices();
        },
      }),
    );
  }

  shell.noticesEl.append(...banners);
}

// ---------------------------------------------------------------------------
// Board rendering
// ---------------------------------------------------------------------------

const COLUMN_EMPTY: Record<Column, string> = {
  draft: 'No drafts yet. Use New card to capture a prompt idea.',
  ready: 'Nothing ready. Move a completed draft here to lock its prompt and choose a model or agent.',
  'in-progress': 'No active work. Start work on a Ready card to open an OpenChamber session.',
  review: 'Nothing to review. Cards land here when their session needs input, finishes, or fails.',
  done: 'Nothing finished yet. Move a reviewed card here when the work is complete.',
};

function renderAll(): void {
  renderHeader();
  renderNotices();
  renderBoard();
}

// Manual moves available by dragging a card to another section. Starting work,
// retrying a failed start, and session-driven Review moves are not included.
function manualMoveTargets(card: KanbanCard): MoveTarget[] {
  if (card.column === 'draft') return ['ready'];
  if (card.column === 'ready' && !card.linkedSessionId && !card.startAttempt) return ['draft'];
  if (card.column === 'review') return ['done'];
  return [];
}

function clearDragUi(): void {
  root?.querySelectorAll('.card.is-dragging').forEach((el) => el.classList.remove('is-dragging'));
  root?.querySelectorAll('.column.is-drop-target, .column.is-drop-hover').forEach((el) => {
    el.classList.remove('is-drop-target', 'is-drop-hover');
  });
}

function finishDrag(): void {
  dragState = null;
  dragFromControl = false;
  dragEndedAt = performance.now();
  clearDragUi();
}

function renderBoardState(kind: 'loading' | 'error'): HTMLElement {
  if (kind === 'loading') {
    return h(
      'div',
      { class: 'board-state', role: 'status' },
      h('span', { class: 'spinner' }),
      h('h2', { text: 'Loading board…' }),
      h('p', { text: 'Reading cards from the Kanban service.' }),
    );
  }
  return h(
    'div',
    { class: 'board-state', role: 'alert' },
    icon('alert', 26, 'state-icon'),
    h('h2', { text: "Kanban Board couldn't load" }),
    h('p', { text: board.error ?? 'The local Kanban service did not answer.' }),
    h('p', { text: "Make sure the local service is approved in Settings → Extensions → Kanban Board, then try again." }),
    h('button', { class: 'btn btn-secondary', type: 'button', onClick: () => void retryInitialLoad() }, icon('refresh', 14), h('span', { text: 'Try again' })),
  );
}

function renderBoard(): void {
  if (!shell) return;
  closeActiveMenu();
  dragState = null;
  dragFromControl = false;
  clear(shell.boardHost);

  if (board.status === 'loading' && !board.state) {
    shell.boardHost.append(renderBoardState('loading'));
    return;
  }
  if (board.status === 'error' && !board.state) {
    shell.boardHost.append(renderBoardState('error'));
    return;
  }
  const state = board.state;
  if (!state) {
    shell.boardHost.append(renderBoardState('loading'));
    return;
  }

  const grid = h('div', { class: 'board', 'aria-label': 'Kanban board columns' });
  for (const column of COLUMNS) {
    const cards = state.cards.filter((card) => card.column === column);
    grid.append(renderColumn(column, cards));
  }
  shell.boardHost.append(grid);
}

function renderColumn(column: Column, cards: KanbanCard[]): HTMLElement {
  const label = COLUMN_LABELS[column];
  const body = h('div', { class: 'column-body' });
  if (cards.length === 0) {
    const empty = h('div', { class: 'column-empty' }, h('p', { text: COLUMN_EMPTY[column] }));
    if (column === 'draft') {
      empty.append(
        h(
          'button',
          { class: 'btn btn-sm btn-secondary', type: 'button', disabled: !canWrite() || newCardBusy, onClick: () => void handleNewCardClick() },
          icon('plus', 12),
          h('span', { text: 'New card' }),
        ),
      );
    }
    body.append(empty);
  } else {
    for (const card of cards) body.append(renderCard(card));
  }
  const section = h(
    'section',
    {
      class: 'column',
      'data-column': column,
      'aria-label': `${label}, ${cards.length} ${cards.length === 1 ? 'card' : 'cards'}`,
      onDragOver: (event) => {
        if (!dragState || !dragState.targets.includes(column)) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        root?.querySelectorAll('.column.is-drop-hover').forEach((el) => {
          if (el !== section) el.classList.remove('is-drop-hover');
        });
        section.classList.add('is-drop-hover');
      },
      onDragLeave: (event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && section.contains(next)) return;
        section.classList.remove('is-drop-hover');
      },
      onDrop: (event) => {
        const active = dragState;
        if (!active || !active.targets.includes(column)) return;
        event.preventDefault();
        const card = board.state?.cards.find((entry) => entry.id === active.cardId);
        finishDrag();
        if (!card || card.column === column) return;
        if (column === 'draft' || column === 'ready' || column === 'done') {
          void handleMove(card, column);
        }
      },
    },
    h(
      'header',
      { class: 'column-head' },
      h('span', { class: 'column-dot', 'aria-hidden': 'true' }),
      h('h2', { class: 'column-title', text: label }),
      h('span', { class: 'column-count', text: String(cards.length), 'aria-label': `${cards.length} cards` }),
    ),
    body,
  );
  return section;
}

function isCardPending(cardId: string): boolean {
  for (const key of pendingActions) {
    if (key.startsWith(`${cardId}:`)) return true;
  }
  return false;
}

function pendingActionFor(cardId: string): string | null {
  for (const key of pendingActions) {
    if (key.startsWith(`${cardId}:`)) return key.slice(cardId.length + 1);
  }
  return null;
}

function actionButton(
  label: string,
  onClick: () => void,
  options: {
    variant?: 'primary' | 'secondary' | 'ghost' | 'ghost-danger';
    icon?: IconName;
    disabled?: boolean;
    loading?: boolean;
    title?: string;
  } = {},
): HTMLButtonElement {
  const variantClass = options.variant === 'ghost-danger'
    ? 'btn-ghost btn-danger-text'
    : `btn-${options.variant ?? 'secondary'}`;
  return h(
    'button',
    {
      class: `btn btn-sm ${variantClass}`,
      type: 'button',
      disabled: options.disabled || options.loading,
      title: options.title,
      'aria-busy': options.loading ? 'true' : undefined,
      onClick,
    },
    options.loading ? h('span', { class: 'mini-spinner', 'aria-hidden': 'true' }) : options.icon ? icon(options.icon, 12) : null,
    h('span', { text: label }),
  );
}

function readinessError(card: Pick<KanbanCard, 'title' | 'prompt' | 'project'>): string | null {
  const problem = readyProblems(card)[0];
  if (problem) return problem.message;
  if (isProjectUnavailable(card.project.id)) return 'The selected project is no longer available. Choose another project first.';
  return null;
}

function renderProjectChip(card: KanbanCard, disabled: boolean): HTMLElement {
  const display = projectDisplay(card.project);
  const editable = (card.column === 'draft' || card.column === 'ready') && !board.storageError;
  const invalidClass = display.available ? '' : ' chip-invalid';
  const iconName: IconName = card.project.id === CHATS_SCOPE_ID ? 'chat' : 'folder';

  if (!editable) {
    const title = invalidClass
      ? `${display.label} is no longer available in OpenChamber.`
      : card.column === 'done'
        ? 'Project is read-only on Done cards.'
        : 'Project locked once work starts.';
    return h(
      'span',
      { class: `chip chip-locked${invalidClass}`, title },
      icon(iconName, 12),
      h('span', { class: 'chip-label', text: display.label }),
      icon('lock', 11, 'chip-lock'),
    );
  }

  const button = h(
    'button',
    {
      class: `chip${invalidClass}`,
      type: 'button',
      disabled,
      title: display.available ? 'Change project' : 'This project is no longer available. Click to choose another.',
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      onClick: () => {
        if (disabled || !canWrite() || isCardPending(card.id)) return;
        const choices = getProjectChoices();
        const items: MenuItem[] = [];
        const stillExists = choices.some((choice) => choice.id === card.project.id);
        if (!display.available && !stillExists) {
          items.push({ id: card.project.id, label: `${display.label} (unavailable)`, icon: iconName, disabled: true });
        }
        for (const choice of choices) {
          items.push({
            id: choice.id,
            label: choice.label,
            icon: choice.kind === 'chats' ? 'chat' : 'folder',
            checked: choice.id === card.project.id,
          });
        }
        toggleAnchoredMenu(button, items, {
          label: 'Project for this card',
          onPick: (id) => {
            const choice = choices.find((entry) => entry.id === id);
            if (!choice || id === card.project.id) return;
            void handleChangeProject(card, scopeForChoice(choice));
          },
        });
      },
    },
    icon(iconName, 12),
    h('span', { class: 'chip-label', text: display.label }),
    icon('chevron', 11, 'chip-chevron'),
  );
  return button;
}

function renderCard(card: KanbanCard): HTMLElement {
  const busy = isCardPending(card.id) || Boolean(board.storageError);
  const pendingAction = pendingActionFor(card.id);
  const attempt = card.startAttempt;
  const failedOrInterrupted = card.column === 'in-progress' && !card.linkedSessionId && attempt
    && (attempt.state === 'failed' || attempt.state === 'interrupted');
  const confirmingRetry = confirmRetryId === card.id && Boolean(failedOrInterrupted);

  const title = h('h3', {
    class: `card-title${card.title.trim() ? '' : ' is-empty'}`,
    text: card.title.trim() || 'Untitled card',
  });

  const chipRow = h('div', { class: 'chip-row' }, renderProjectChip(card, busy));

  const parts: Array<Node | null> = [title, chipRow];

  if (card.column === 'draft') {
    const promptText = card.prompt.trim();
    parts.push(
      h('p', {
        class: `card-prompt${promptText ? '' : ' is-empty'}`,
        text: promptText ? card.prompt : 'No prompt yet — add one before moving to Ready.',
      }),
    );
  }

  const badges = h('div', { class: 'card-badges' });
  if (card.column === 'review' && card.reviewReason) {
    const tone = card.reviewReason === 'needs-input' ? 'warning' : card.reviewReason === 'failed' ? 'error' : 'success';
    badges.append(h('span', { class: `badge badge-${tone}`, text: REVIEW_REASON_LABELS[card.reviewReason] }));
  }
  if (attempt) {
    if (attempt.state === 'starting') {
      badges.append(
        h('span', { class: 'badge badge-info' }, h('span', { class: 'mini-spinner', 'aria-hidden': 'true' }), h('span', { text: 'Starting' })),
      );
    } else if (attempt.state === 'failed') {
      badges.append(h('span', { class: 'badge badge-error', text: 'Start failed' }));
    } else if (attempt.state === 'interrupted') {
      badges.append(h('span', { class: 'badge badge-warning', text: 'Start interrupted' }));
    }
  }
  if (badges.childNodes.length > 0) parts.push(badges);

  if (attempt && (attempt.state === 'failed' || attempt.state === 'interrupted') && attempt.error) {
    parts.push(h('p', { class: 'card-error-text', text: attempt.error }));
  }

  const modelText = card.model ? `${card.model.providerID}/${card.model.modelID}` : 'OpenChamber default';
  const agentText = card.agent ?? 'OpenChamber default';
  parts.push(
    h(
      'dl',
      { class: 'card-meta' },
      h('dt', { text: 'Model:' }),
      h('dd', { class: card.model ? 'is-override' : '', text: modelText, title: modelText }),
      h('dt', { text: 'Agent:' }),
      h('dd', { text: agentText, title: agentText }),
    ),
  );

  const endLabel = card.doneAt !== null ? 'Done' : card.linkedAt !== null ? 'Started' : 'Updated';
  const endTime = card.doneAt ?? card.linkedAt ?? card.updatedAt;
  parts.push(
    h(
      'div',
      { class: 'card-times' },
      h('span', { text: `Created ${formatRelative(card.createdAt)}`, title: formatFull(card.createdAt) }),
      h('span', { text: `${endLabel} ${formatRelative(endTime)}`, title: formatFull(endTime) }),
    ),
  );

  const cardError = cardErrors.get(card.id);
  if (cardError) {
    parts.push(
      h(
        'div',
        { class: 'card-error', role: 'alert' },
        h('span', { class: 'card-error-body', text: cardError }),
        h(
          'button',
          {
            class: 'icon-btn',
            type: 'button',
            'aria-label': 'Dismiss error',
            title: 'Dismiss',
            onClick: () => {
              cardErrors.delete(card.id);
              renderBoard();
            },
          },
          icon('close', 12),
        ),
      ),
    );
  }

  if (confirmingRetry) {
    parts.push(
      h(
        'div',
        { class: 'card-confirm', role: 'alert' },
        h('p', {
          text: 'Retry start? OpenChamber may already have created a session that this card never learned about. Check your sessions first — retrying can create another session.',
        }),
        h(
          'div',
          { class: 'card-confirm-actions' },
          actionButton('Retry start anyway', () => void handleRetryStart(card), {
            variant: 'primary',
            disabled: busy,
            loading: pendingAction === 'retry',
          }),
          actionButton('Cancel', () => {
            confirmRetryId = null;
            renderBoard();
          }, { variant: 'secondary' }),
        ),
      ),
    );
  } else {
    const actions = h('div', { class: 'card-actions' });
    const add = (label: string, onClick: () => void, options: Parameters<typeof actionButton>[2] = {}): void => {
      actions.append(actionButton(label, onClick, { disabled: busy, ...options }));
    };

    if (card.column === 'ready') {
      add('Start work', () => void handleStart(card), {
        variant: 'primary',
        icon: 'play',
        loading: pendingAction === 'start',
        title: "Starts a new OpenChamber session in the card's project.",
      });
    } else if (card.column === 'in-progress') {
      if (card.linkedSessionId) {
        add('Open session', () => void handleOpenSession(card), { variant: 'primary', icon: 'open' });
      } else if (failedOrInterrupted) {
        add('Retry start', () => {
          confirmRetryId = card.id;
          renderBoard();
        }, {
          variant: 'primary',
          icon: 'retry',
          title: 'Warns first: OpenChamber may already have created a session for the failed start.',
        });
        add('Return to Ready', () => void handleReturnToReady(card), {
          variant: 'secondary',
          icon: 'arrowLeft',
          title: 'Clears the failed start. The prompt stays locked until you move the card back to Draft.',
        });
      }
    } else if (card.column === 'review') {
      if (card.linkedSessionId) {
        add('Open session', () => void handleOpenSession(card), { variant: 'primary', icon: 'open' });
      }
    } else if (card.column === 'done') {
      if (card.linkedSessionId) {
        add('Open session', () => void handleOpenSession(card), { variant: 'secondary', icon: 'open' });
      }
    }

    if (actions.childNodes.length > 0) parts.push(actions);
  }

  // The whole card opens the editor modal (read-only for Done cards), which
  // also holds Delete. Buttons inside the card keep their own click behavior.
  // Draft/Ready/Review cards can also be dragged onto valid target sections.
  const cardAction = confirmingRetry || busy ? null : () => openEditorForEdit(card.id);
  const moveTargets = confirmingRetry || busy ? [] : manualMoveTargets(card);
  const draggable = moveTargets.length > 0;

  return h(
    'article',
    {
      class: `card${cardAction ? ' is-clickable' : ''}${draggable ? ' is-draggable' : ''}`,
      'data-card-id': card.id,
      'data-column': card.column,
      tabIndex: cardAction ? 0 : undefined,
      draggable,
      title: cardAction
        ? draggable
          ? 'Click to open · Drag to move'
          : card.column === 'done'
            ? 'Open card'
            : 'Edit card'
        : undefined,
      onPointerDown: draggable
        ? (event) => {
            const target = event.target;
            dragFromControl = target instanceof Element && Boolean(target.closest('button, a, input, select, textarea'));
          }
        : undefined,
      onDragStart: draggable
        ? (event) => {
            if (dragFromControl) {
              event.preventDefault();
              return;
            }
            const transfer = event.dataTransfer;
            if (!transfer) return;
            dragState = { cardId: card.id, targets: moveTargets };
            transfer.effectAllowed = 'move';
            transfer.setData('text/plain', card.id);
            const article = event.currentTarget as HTMLElement;
            // Defer the fade so the browser captures a full-opacity drag image.
            window.setTimeout(() => {
              if (dragState?.cardId === card.id) article.classList.add('is-dragging');
            }, 0);
            root?.querySelectorAll<HTMLElement>('.column').forEach((section) => {
              const column = section.dataset.column;
              if (column && (moveTargets as readonly string[]).includes(column)) section.classList.add('is-drop-target');
            });
          }
        : undefined,
      onDragEnd: draggable ? () => finishDrag() : undefined,
      onClick: cardAction
        ? (event) => {
            if (!cardAction) return;
            if (dragEndedAt > 0 && performance.now() - dragEndedAt < 250) return;
            const target = event.target;
            if (target instanceof Element && target.closest('button, a, input, select, textarea')) return;
            if (window.getSelection()?.toString()) return;
            cardAction();
          }
        : undefined,
      onKeyDown: cardAction
        ? (event) => {
            if (event.target !== event.currentTarget) return;
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              cardAction();
            }
          }
        : undefined,
    },
    ...parts,
  );
}

// ---------------------------------------------------------------------------
// Card actions
// ---------------------------------------------------------------------------

async function runCardAction(cardId: string, action: string, fn: () => Promise<void>): Promise<void> {
  if (isCardPending(cardId)) return;
  const key = `${cardId}:${action}`;
  pendingActions.add(key);
  cardErrors.delete(cardId);
  renderBoard();
  try {
    await fn();
  } catch (error) {
    const message = errorText(error);
    const apiError = error instanceof ApiError ? error : null;
    if (apiError && apiError.status === 404) {
      boardNotice = 'That card no longer exists. The board has been refreshed.';
      await reloadState();
    } else {
      const exists = board.state?.cards.some((card) => card.id === cardId);
      if (exists) cardErrors.set(cardId, message);
      else boardNotice = message;
      if (apiError && (apiError.status === 0 || ['REVISION_CONFLICT', 'CARD_LOCKED', 'INVALID_TRANSITION', 'STATE_UNREADABLE'].includes(apiError.code))) {
        await reloadState();
      }
    }
  } finally {
    pendingActions.delete(key);
    renderBoard();
  }
}

function handleMove(card: KanbanCard, to: MoveTarget): Promise<void> {
  return runCardAction(card.id, to, async () => {
    if (to === 'ready') {
      const problem = readinessError(card);
      if (problem) throw new Error(problem);
    }
    await api('POST', `/cards/${encodeURIComponent(card.id)}/transition`, { to, expectedRevision: card.revision });
    confirmRetryId = null;
    await reloadState();
  });
}

function handleStart(card: KanbanCard): Promise<void> {
  return runCardAction(card.id, 'start', async () => {
    const problem = readinessError(card);
    if (problem) throw new Error(problem);
    await api('POST', `/cards/${encodeURIComponent(card.id)}/start`, { expectedRevision: card.revision });
    await reloadState();
  });
}

function handleRetryStart(card: KanbanCard): Promise<void> {
  return runCardAction(card.id, 'retry', async () => {
    await api('POST', `/cards/${encodeURIComponent(card.id)}/retry-start`, { expectedRevision: card.revision });
    confirmRetryId = null;
    await reloadState();
  });
}

function handleReturnToReady(card: KanbanCard): Promise<void> {
  return runCardAction(card.id, 'return', async () => {
    await api('POST', `/cards/${encodeURIComponent(card.id)}/return-to-ready`, { expectedRevision: card.revision });
    confirmRetryId = null;
    await reloadState();
  });
}

function handleChangeProject(card: KanbanCard, scope: ProjectScope): Promise<void> {
  return runCardAction(card.id, 'project', async () => {
    await api('PATCH', `/cards/${encodeURIComponent(card.id)}`, {
      expectedRevision: card.revision,
      project: { id: scope.id, label: scope.label },
    });
    await reloadState();
  });
}

function handleOpenSession(card: KanbanCard): Promise<void> {
  return runCardAction(card.id, 'open', async () => {
    if (!card.linkedSessionId) return;
    try {
      await host.openSession(card.linkedSessionId);
    } catch (error) {
      throw new Error(friendlyHostError(error, 'openSession'));
    }
  });
}

async function handleNewCardClick(): Promise<void> {
  if (newCardBusy || !canWrite()) return;
  newCardBusy = true;
  renderHeader();
  try {
    await ensureProjectsLoaded();
  } finally {
    newCardBusy = false;
    renderHeader();
  }
  if (!canWrite()) return;
  openNewCardEditor();
}

// ---------------------------------------------------------------------------
// Editor dialog
// ---------------------------------------------------------------------------

type EditorErrors = {
  title?: string;
  prompt?: string;
  project?: string;
  model?: string;
  agent?: string;
  form?: string;
};

type EditorState = {
  mode: 'create' | 'edit';
  cardId: string | null;
  expectedRevision: number | null;
  column: Column;
  original: {
    title: string;
    prompt: string;
    projectId: string;
    projectLabel: string;
    model: ModelRef | null;
    agent: string | null;
  };
  title: string;
  prompt: string;
  project: ProjectScope;
  model: ModelRef | null;
  agent: string;
  errors: EditorErrors;
  conflict: boolean;
  saving: boolean;
  pickingModel: boolean;
};

type EditorView = {
  overlay: HTMLDivElement;
  dialog: HTMLDivElement;
  titleInput: HTMLInputElement;
  promptInput: HTMLTextAreaElement;
  projectSelect: HTMLSelectElement;
  modelValue: HTMLElement | null;
  chooseModelBtn: HTMLButtonElement | null;
  useDefaultBtn: HTMLButtonElement | null;
  modelHelp: HTMLParagraphElement | null;
  agentInput: HTMLInputElement | null;
  fieldWraps: Map<string, HTMLElement>;
  errorEls: Map<string, HTMLParagraphElement>;
  formError: HTMLDivElement;
  formErrorText: HTMLSpanElement;
  reloadBtn: HTMLButtonElement;
  saveBtn: HTMLButtonElement;
  cancelBtn: HTMLButtonElement;
  closeBtn: HTMLButtonElement;
  deleteBtn: HTMLButtonElement | null;
};

let editor: EditorState | null = null;
let editorView: EditorView | null = null;
let editorKeydown: ((event: KeyboardEvent) => void) | null = null;
let editorFocusReturn: HTMLElement | null = null;

function normalizeAgent(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function modelRefsEqual(left: ModelRef | null, right: ModelRef | null): boolean {
  return (left?.providerID ?? null) === (right?.providerID ?? null) && (left?.modelID ?? null) === (right?.modelID ?? null);
}

function scopeForSelectId(id: string): ProjectScope | null {
  const choice = getProjectChoices().find((entry) => entry.id === id);
  if (choice) return scopeForChoice(choice);
  if (editor && editor.project.id === id) return { ...editor.project };
  return null;
}

function fillProjectSelect(select: HTMLSelectElement, selected: ProjectScope, disabled: boolean): void {
  const choices = getProjectChoices();
  const rows: Array<{ id: string; label: string; unavailable?: boolean }> = choices.map((choice) => ({ id: choice.id, label: choice.label }));
  if (!choices.some((choice) => choice.id === selected.id)) {
    rows.push({
      id: selected.id,
      label: `${selected.label || selected.id}${projectsState === 'ready' ? ' (unavailable)' : ''}`,
      unavailable: projectsState === 'ready',
    });
  }
  clear(select);
  for (const row of rows) {
    select.append(h('option', { value: row.id, text: row.label, disabled: row.unavailable }));
  }
  select.value = selected.id;
  select.disabled = disabled;
}

function openNewCardEditor(): void {
  const project = defaultProjectForNewCard();
  const base = {
    title: '',
    prompt: '',
    projectId: project.id,
    projectLabel: project.label,
    model: null,
    agent: null,
  };
  editor = {
    mode: 'create',
    cardId: null,
    expectedRevision: null,
    column: 'draft',
    original: base,
    title: '',
    prompt: '',
    project,
    model: null,
    agent: '',
    errors: {},
    conflict: false,
    saving: false,
    pickingModel: false,
  };
  openEditorOverlay();
}

function openEditorForEdit(cardId: string): void {
  const card = board.state?.cards.find((entry) => entry.id === cardId);
  if (!card) return;
  closeActiveMenu();
  const project = { ...card.project };
  editor = {
    mode: 'edit',
    cardId: card.id,
    expectedRevision: card.revision,
    column: card.column,
    original: {
      title: card.title,
      prompt: card.prompt,
      projectId: project.id,
      projectLabel: project.label,
      model: card.model ? { ...card.model } : null,
      agent: card.agent,
    },
    title: card.title,
    prompt: card.prompt,
    project,
    model: card.model ? { ...card.model } : null,
    agent: card.agent ?? '',
    errors: {},
    conflict: false,
    saving: false,
    pickingModel: false,
  };
  openEditorOverlay();
}

function editorLockedPromptText(state: EditorState): string {
  if (state.column === 'ready') return 'Locked in Ready. Move the card back to Draft to edit the prompt.';
  if (state.column === 'draft') return "The prompt locks when the card moves to Ready. Saving doesn't move it.";
  return 'Locked once work starts. Move the card back to Draft to edit it.';
}

function openEditorOverlay(): void {
  if (!editor) return;
  const e = editor;
  closeActiveMenu();
  closeEditorOverlay(false);
  editor = e;
  editorFocusReturn = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const titleEditable = e.column !== 'done';
  const promptEditable = e.column === 'draft';
  const projectEditable = e.column === 'draft' || e.column === 'ready';
  const readyControls = e.column === 'ready';

  const fieldWraps = new Map<string, HTMLElement>();
  const errorEls = new Map<string, HTMLParagraphElement>();
  const makeError = (field: keyof EditorErrors): HTMLParagraphElement => {
    const p = h('p', { class: 'field-error', 'data-error-for': field });
    errorEls.set(field, p);
    return p;
  };
  const registerField = (field: string, wrap: HTMLElement): HTMLElement => {
    fieldWraps.set(field, wrap);
    return wrap;
  };

  // Title
  const titleInput = h('input', {
    class: 'text-input',
    id: 'kb-title',
    type: 'text',
    placeholder: 'What should get done?',
    maxLength: TITLE_MAX,
    autocomplete: 'off',
    spellcheck: false,
    disabled: !titleEditable,
    onInput: (event) => {
      if (!editor) return;
      editor.title = (event.target as HTMLInputElement).value;
      clearEditorFieldError('title');
    },
    onKeyDown: (event) => {
      if (event.key === 'Enter' && !event.isComposing && editor && !editor.saving) {
        event.preventDefault();
        void submitEditor();
      }
    },
  });
  titleInput.value = e.title;
  const titleField = registerField(
    'title',
    h('div', { class: 'field' }, h('label', { class: 'field-label', htmlFor: 'kb-title', text: 'Title' }), titleInput, makeError('title')),
  );

  // Prompt
  const promptInput = h('textarea', {
    class: 'textarea-input',
    id: 'kb-prompt',
    rows: 7,
    maxLength: PROMPT_MAX,
    placeholder: 'Describe the task, context, and what done looks like…',
    readOnly: !promptEditable,
    spellcheck: true,
    onInput: (event) => {
      if (!editor || editor.column !== 'draft') return;
      editor.prompt = (event.target as HTMLTextAreaElement).value;
      clearEditorFieldError('prompt');
    },
    onKeyDown: (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && editor && !editor.saving) {
        event.preventDefault();
        void submitEditor();
      }
    },
  });
  promptInput.value = e.prompt;
  const promptHelp = h(
    'p',
    { class: 'field-help' },
    promptEditable ? null : icon('lock', 11),
    h('span', { text: editorLockedPromptText(e) }),
  );
  const promptField = registerField(
    'prompt',
    h(
      'div',
      { class: 'field' },
      h('label', { class: 'field-label', htmlFor: 'kb-prompt', text: 'Prompt' }),
      promptInput,
      makeError('prompt'),
      promptHelp,
    ),
  );

  // Project
  const projectSelect = h('select', {
    class: 'select-input',
    id: 'kb-project',
    disabled: !projectEditable,
    onChange: (event) => {
      if (!editor) return;
      const scope = scopeForSelectId((event.target as HTMLSelectElement).value);
      if (scope) {
        editor.project = scope;
        clearEditorFieldError('project');
      }
    },
  });
  const projectHelpText = projectEditable
    ? 'Editable in Draft and Ready; locks when work starts.'
    : 'Project is locked once work starts.';
  const projectField = registerField(
    'project',
    h(
      'div',
      { class: 'field' },
      h('label', { class: 'field-label', htmlFor: 'kb-project', text: 'Project' }),
      projectSelect,
      makeError('project'),
      h('p', { class: 'field-help', text: projectHelpText }),
    ),
  );

  let modelValue: HTMLElement | null = null;
  let chooseModelBtn: HTMLButtonElement | null = null;
  let useDefaultBtn: HTMLButtonElement | null = null;
  let modelHelp: HTMLParagraphElement | null = null;
  let agentInput: HTMLInputElement | null = null;

  const controls: HTMLElement[] = [titleField, promptField, projectField];

  if (readyControls) {
    modelValue = h('span', { class: 'model-value' });
    chooseModelBtn = h(
      'button',
      {
        class: 'btn btn-sm btn-secondary',
        type: 'button',
        onClick: () => void chooseModelForEditor(),
      },
      h('span', { text: 'Choose model' }),
    );
    useDefaultBtn = h(
      'button',
      {
        class: 'btn btn-sm btn-ghost',
        type: 'button',
        onClick: () => {
          if (!editor || editor.saving || editor.pickingModel) return;
          editor.model = null;
          editor.errors.model = undefined;
          syncEditorDom();
        },
      },
      h('span', { text: 'Use default' }),
    );
    modelHelp = h('p', { class: 'field-help' });
    const modelField = registerField(
      'model',
      h(
        'div',
        { class: 'field' },
        h('span', { class: 'field-label', text: 'Model' }),
        h('div', { class: 'model-row' }, modelValue, h('div', { class: 'model-actions' }, chooseModelBtn, useDefaultBtn)),
        makeError('model'),
        modelHelp,
      ),
    );

    agentInput = h('input', {
      class: 'text-input',
      id: 'kb-agent',
      type: 'text',
      placeholder: 'OpenChamber default',
      maxLength: AGENT_MAX,
      autocomplete: 'off',
      spellcheck: false,
      onInput: (event) => {
        if (!editor) return;
        editor.agent = (event.target as HTMLInputElement).value;
        clearEditorFieldError('agent');
      },
      onKeyDown: (event) => {
        if (event.key === 'Enter' && !event.isComposing && editor && !editor.saving) {
          event.preventDefault();
          void submitEditor();
        }
      },
    });
    agentInput.value = e.agent;
    const agentField = registerField(
      'agent',
      h(
        'div',
        { class: 'field' },
        h('label', { class: 'field-label', htmlFor: 'kb-agent', text: 'Agent' }),
        agentInput,
        makeError('agent'),
        h('p', { class: 'field-help', text: "Leave blank for OpenChamber's default agent. Up to 80 characters." }),
      ),
    );
    controls.push(modelField, agentField);
  } else {
    const modelText = e.model ? `${e.model.providerID}/${e.model.modelID}` : 'OpenChamber default';
    const agentText = e.agent.trim() ? e.agent.trim() : 'OpenChamber default';
    let note: string;
    if (e.column === 'draft') {
      note = e.model || e.agent.trim()
        ? 'These overrides are kept from Ready and can be changed when the card is Ready again.'
        : 'Model and agent overrides are available once the card is Ready.';
    } else {
      note = 'Model, agent, and project are locked once work starts.';
    }
    controls.push(
      h(
        'div',
        { class: 'defaults-box' },
        h(
          'div',
          { class: 'defaults-line' },
          h('span', { class: 'defaults-key', text: 'Model:' }),
          h('span', { class: `defaults-val${e.model ? ' is-override' : ''}`, text: modelText }),
        ),
        h(
          'div',
          { class: 'defaults-line' },
          h('span', { class: 'defaults-key', text: 'Agent:' }),
          h('span', { class: 'defaults-val', text: agentText }),
        ),
        h('p', { class: 'defaults-note', text: note }),
      ),
    );
  }

  const formErrorText = h('span', { class: 'form-error-message' });
  const reloadBtn = h(
    'button',
    {
      class: 'btn btn-sm btn-secondary',
      type: 'button',
      hidden: true,
      onClick: () => void reloadEditorLatest(),
    },
    h('span', { text: 'Reload latest' }),
  );
  const formError = h(
    'div',
    { class: 'form-error', role: 'alert', hidden: true },
    icon('alert', 14),
    h('div', { class: 'form-error-body' }, formErrorText, reloadBtn),
  );

  const subtitle = e.mode === 'create'
    ? 'Capture a prompt idea in Draft. Creating a card moves nothing.'
    : e.column === 'draft'
      ? 'Draft: title, prompt, and project are editable. Saving does not move the card.'
      : e.column === 'ready'
        ? 'Ready: title, project, model, and agent can still change. The prompt is locked.'
        : e.column === 'done'
          ? 'Done: this card is read-only. Delete removes the card, not its session.'
          : 'Only the title can be edited here. Prompt, project, model, and agent are locked.';

  const closeBtn = h(
    'button',
    { class: 'icon-btn', type: 'button', 'aria-label': 'Close editor', title: 'Close', onClick: () => { if (editor && !editor.saving) closeEditorOverlay(true); } },
    icon('close', 15),
  );

  // Deliberately a <div>, not a <form>: OpenChamber runs panels in a sandboxed
  // iframe with CSP `sandbox allow-scripts` and no allow-forms, so native form
  // submission (and its submit event) is blocked there. Save uses a click
  // handler and Enter is handled on the single-line inputs.
  const dialog = h(
    'div',
    { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'editor-title' },
    h(
      'div',
      { class: 'dialog-head' },
      h(
        'div',
        { class: 'dialog-heading' },
        h('h2', { class: 'dialog-title', id: 'editor-title', text: e.mode === 'create' ? 'New card' : 'Edit card' }),
        h('p', { class: 'dialog-sub', text: subtitle }),
      ),
      closeBtn,
    ),
    h('div', { class: 'dialog-body' }, ...controls, formError),
  );
  const cancelBtn = h('button', {
    class: 'btn btn-secondary',
    type: 'button',
    text: 'Cancel',
    onClick: () => {
      if (editor && !editor.saving) closeEditorOverlay(true);
    },
  });
  const saveBtn = h('button', {
    class: 'btn btn-primary',
    type: 'button',
    onClick: () => void submitEditor(),
  });
  const deleteBtn = e.mode === 'edit' && e.cardId
    ? h(
        'button',
        {
          class: 'btn btn-ghost btn-danger-text editor-delete-btn',
          type: 'button',
          title: 'Delete this card. The OpenChamber session is not deleted.',
          onClick: () => {
            if (!editor || editor.saving || editor.pickingModel || !editor.cardId) return;
            const card = board.state?.cards.find((entry) => entry.id === editor?.cardId);
            if (card) {
              openDeleteDialog(card);
            } else {
              closeEditorOverlay(false);
              boardNotice = 'That card no longer exists.';
              renderAll();
            }
          },
        },
        icon('trash', 14),
        h('span', { text: 'Delete' }),
      )
    : null;
  dialog.append(h('div', { class: 'dialog-foot' }, deleteBtn, cancelBtn, saveBtn));

  const overlay = h('div', {
    class: 'overlay',
    onPointerDown: (event) => {
      if (event.target === overlay && editor && !editor.saving) closeEditorOverlay(true);
    },
  });
  overlay.append(dialog);
  overlayRoot.append(overlay);

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (editor && !editor.saving) closeEditorOverlay(true);
      return;
    }
    if (event.key === 'Tab') trapFocus(event, dialog);
  };
  window.addEventListener('keydown', onKeyDown, true);
  editorKeydown = onKeyDown;

  editorView = {
    overlay,
    dialog,
    titleInput,
    promptInput,
    projectSelect,
    modelValue,
    chooseModelBtn,
    useDefaultBtn,
    modelHelp,
    agentInput,
    fieldWraps,
    errorEls,
    formError,
    formErrorText,
    reloadBtn,
    saveBtn,
    cancelBtn,
    closeBtn,
    deleteBtn,
  };

  syncEditorDom();
  titleInput.focus();
  if (e.mode === 'edit' && titleEditable) titleInput.select();
}

function closeEditorOverlay(restoreFocus = true): void {
  if (editorKeydown) {
    window.removeEventListener('keydown', editorKeydown, true);
    editorKeydown = null;
  }
  clear(overlayRoot);
  editor = null;
  editorView = null;
  const target = editorFocusReturn;
  editorFocusReturn = null;
  if (restoreFocus && target && target.isConnected) target.focus();
}

function trapFocus(event: KeyboardEvent, container: HTMLElement): void {
  const focusables = Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((element) => element.getClientRects().length > 0);
  if (focusables.length === 0) return;
  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  if (event.shiftKey && (document.activeElement === first || !container.contains(document.activeElement))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function clearEditorFieldError(field: keyof EditorErrors): void {
  if (!editor) return;
  if (editor.errors[field] === undefined) return;
  editor.errors[field] = undefined;
  refreshEditorErrors();
}

function refreshEditorErrors(): void {
  if (!editor || !editorView) return;
  const view = editorView;
  for (const field of ['title', 'prompt', 'project', 'model', 'agent'] as const) {
    let message = editor.errors[field];
    if (field === 'project' && message === undefined && isProjectUnavailable(editor.project.id)) {
      message = 'This project is no longer available. Choose another project.';
    }
    const errorEl = view.errorEls.get(field);
    if (errorEl) errorEl.textContent = message ?? '';
    const wrap = view.fieldWraps.get(field);
    if (wrap) wrap.classList.toggle('has-error', Boolean(message));
    const control = field === 'title'
      ? view.titleInput
      : field === 'prompt'
        ? view.promptInput
        : field === 'project'
          ? view.projectSelect
          : field === 'agent'
            ? view.agentInput
            : null;
    if (control) control.setAttribute('aria-invalid', message ? 'true' : 'false');
  }
  const formMessage = editor.errors.form ?? '';
  view.formError.hidden = !formMessage;
  view.formErrorText.textContent = formMessage;
  view.reloadBtn.hidden = !editor.conflict;
}

function syncEditorDom(): void {
  if (!editor || !editorView) return;
  const e = editor;
  const view = editorView;
  const busy = e.saving;
  const titleEditable = e.column !== 'done';
  const promptEditable = e.column === 'draft';
  const projectEditable = e.column === 'draft' || e.column === 'ready';
  const readyControls = e.column === 'ready';

  if (view.titleInput.value !== e.title) view.titleInput.value = e.title;
  view.titleInput.disabled = busy || !titleEditable;
  if (view.promptInput.value !== e.prompt) view.promptInput.value = e.prompt;
  view.promptInput.readOnly = !promptEditable || busy;

  fillProjectSelect(view.projectSelect, e.project, busy || !projectEditable);

  if (readyControls) {
    const pickerAvailable = hostReady?.features?.modelPicker === true;
    if (view.modelValue) {
      view.modelValue.textContent = e.model ? `${e.model.providerID}/${e.model.modelID}` : 'OpenChamber default';
      view.modelValue.classList.toggle('is-override', Boolean(e.model));
      view.modelValue.title = e.model ? `${e.model.providerID}/${e.model.modelID}` : 'OpenChamber default';
    }
    if (view.chooseModelBtn) {
      view.chooseModelBtn.disabled = busy || e.pickingModel || !pickerAvailable;
      view.chooseModelBtn.title = pickerAvailable ? '' : 'The model picker is not available in this version of OpenChamber.';
      clear(view.chooseModelBtn);
      if (e.pickingModel) {
        view.chooseModelBtn.append(h('span', { class: 'mini-spinner', 'aria-hidden': 'true' }), h('span', { text: 'Opening picker…' }));
      } else {
        view.chooseModelBtn.append(h('span', { text: 'Choose model' }));
      }
    }
    if (view.useDefaultBtn) view.useDefaultBtn.disabled = busy || e.pickingModel || e.model === null;
    if (view.modelHelp) {
      view.modelHelp.textContent = pickerAvailable
        ? "OpenChamber's picker lists models for the currently open project. Unset means OpenChamber's default."
        : "The model picker isn't available in this OpenChamber version. OpenChamber's default will be used.";
    }
    if (view.agentInput) {
      if (view.agentInput.value !== e.agent) view.agentInput.value = e.agent;
      view.agentInput.disabled = busy;
    }
  }

  const readOnlyDone = e.mode === 'edit' && e.column === 'done';
  view.closeBtn.disabled = busy;
  view.cancelBtn.disabled = busy;
  view.cancelBtn.textContent = readOnlyDone ? 'Close' : 'Cancel';
  view.saveBtn.hidden = readOnlyDone;
  view.saveBtn.disabled = busy || e.pickingModel;
  if (view.deleteBtn) view.deleteBtn.disabled = busy || e.pickingModel;
  clear(view.saveBtn);
  if (busy) {
    view.saveBtn.append(
      h('span', { class: 'mini-spinner', 'aria-hidden': 'true' }),
      h('span', { text: e.mode === 'create' ? 'Creating…' : 'Saving…' }),
    );
  } else {
    view.saveBtn.append(h('span', { text: e.mode === 'create' ? 'Create card' : 'Save changes' }));
  }
  refreshEditorErrors();
}

async function chooseModelForEditor(): Promise<void> {
  const e = editor;
  if (!e || e.saving || e.pickingModel) return;
  if (hostReady?.features?.modelPicker !== true) {
    e.errors.model = "The model picker isn't available in this version of OpenChamber.";
    refreshEditorErrors();
    return;
  }
  e.pickingModel = true;
  e.errors.model = undefined;
  syncEditorDom();
  try {
    const picked = await host.pickModel({ ...(e.model ? { current: e.model } : {}) });
    if (editor !== e) return;
    if (picked) {
      e.model = { providerID: picked.providerID, modelID: picked.modelID };
      e.errors.model = undefined;
    }
  } catch (error) {
    if (editor !== e) return;
    e.errors.model = friendlyHostError(error, 'pickModel');
  } finally {
    if (editor === e) {
      e.pickingModel = false;
      syncEditorDom();
    }
  }
}

function validateEditor(e: EditorState): EditorErrors {
  const errors: EditorErrors = {};
  const title = e.title.trim();
  if (e.mode === 'create' || e.column !== 'draft') {
    if (e.column !== 'draft' && !title) errors.title = 'Add a title.';
  }
  if (title.length > TITLE_MAX) errors.title = `Title must be at most ${TITLE_MAX} characters.`;
  if (e.prompt.length > PROMPT_MAX) errors.prompt = 'Prompt is too long.';
  if ((e.mode === 'create' || e.column === 'draft' || e.column === 'ready') && isProjectUnavailable(e.project.id)) {
    errors.project = 'This project is no longer available. Choose another project.';
  }
  if (e.column === 'ready') {
    if (e.agent.trim().length > AGENT_MAX) errors.agent = `Agent must be at most ${AGENT_MAX} characters.`;
  }
  return errors;
}

function syncEditorFieldsFromState(): void {
  if (!editor || !editorView) return;
  const view = editorView;
  view.titleInput.value = editor.title;
  view.promptInput.value = editor.prompt;
  if (view.agentInput) view.agentInput.value = editor.agent;
  syncEditorDom();
}

async function reloadEditorLatest(): Promise<void> {
  if (!editor || editor.saving || editor.cardId === null) return;
  const previousColumn = editor.column;
  const cardId = editor.cardId;
  await reloadState();
  if (!editor || editor.mode !== 'edit' || editor.cardId !== cardId) return;
  const card = board.state?.cards.find((entry) => entry.id === cardId);
  if (!card) {
    closeEditorOverlay(false);
    boardNotice = 'That card no longer exists.';
    renderAll();
    return;
  }
  const project = { ...card.project };
  editor = {
    mode: 'edit',
    cardId: card.id,
    expectedRevision: card.revision,
    column: card.column,
    original: {
      title: card.title,
      prompt: card.prompt,
      projectId: project.id,
      projectLabel: project.label,
      model: card.model ? { ...card.model } : null,
      agent: card.agent,
    },
    title: card.title,
    prompt: card.prompt,
    project,
    model: card.model ? { ...card.model } : null,
    agent: card.agent ?? '',
    errors: {},
    conflict: false,
    saving: false,
    pickingModel: false,
  };
  // The dialog layout depends on the column (Ready controls vs locked fields),
  // so rebuild it when the column changed; otherwise refresh values in place.
  if (previousColumn !== card.column) {
    openEditorOverlay();
  } else {
    syncEditorFieldsFromState();
    editorView?.titleInput.focus();
  }
}

async function submitEditor(): Promise<void> {
  const e = editor;
  if (!e || e.saving) return;
  const errors = validateEditor(e);
  e.errors = errors;
  if (Object.keys(errors).length > 0) {
    e.conflict = false;
    syncEditorDom();
    return;
  }

  if (e.mode === 'create') {
    e.saving = true;
    e.errors = {};
    syncEditorDom();
    try {
      await api('POST', '/cards', {
        title: e.title,
        prompt: e.prompt,
        project: { id: e.project.id, label: e.project.label },
      });
      closeEditorOverlay(false);
      await reloadState();
    } catch (error) {
      if (editor !== e) return;
      e.saving = false;
      e.errors = { form: errorText(error) };
      if (error instanceof ApiError && error.status === 0) await reloadState();
      if (editor === e) syncEditorDom();
    }
    return;
  }

  if (e.cardId === null || e.expectedRevision === null) return;
  const changes: Record<string, unknown> = {};
  if (e.column !== 'done' && e.title.trim() !== e.original.title) changes.title = e.title.trim();
  if (e.column === 'draft' && e.prompt !== e.original.prompt) changes.prompt = e.prompt;
  if ((e.column === 'draft' || e.column === 'ready') && (e.project.id !== e.original.projectId || e.project.label !== e.original.projectLabel)) {
    changes.project = { id: e.project.id, label: e.project.label };
  }
  if (e.column === 'ready' && !modelRefsEqual(e.model, e.original.model)) {
    changes.model = e.model ? { providerID: e.model.providerID, modelID: e.model.modelID } : null;
  }
  if (e.column === 'ready' && normalizeAgent(e.agent) !== normalizeAgent(e.original.agent ?? '')) {
    changes.agent = normalizeAgent(e.agent);
  }

  if (Object.keys(changes).length === 0) {
    closeEditorOverlay(true);
    return;
  }

  e.saving = true;
  e.errors = {};
  e.conflict = false;
  syncEditorDom();
  try {
    await api('PATCH', `/cards/${encodeURIComponent(e.cardId)}`, {
      expectedRevision: e.expectedRevision,
      ...changes,
    });
    closeEditorOverlay(false);
    await reloadState();
  } catch (error) {
    if (editor !== e) return;
    e.saving = false;
    e.errors = { form: errorText(error) };
    e.conflict = error instanceof ApiError
      && (error.code === 'REVISION_CONFLICT' || error.code === 'CARD_LOCKED' || error.code === 'NOT_FOUND');
    if (error instanceof ApiError && (e.conflict || error.status === 0)) await reloadState();
    if (editor === e) syncEditorDom();
  }
}

// ---------------------------------------------------------------------------
// Delete dialog
// ---------------------------------------------------------------------------

type DeleteDialogState = {
  cardId: string;
  title: string;
  linked: boolean;
  starting: boolean;
  busy: boolean;
  error: string | null;
};

type DeleteView = {
  overlay: HTMLDivElement;
  dialog: HTMLDivElement;
  error: HTMLDivElement;
  confirmBtn: HTMLButtonElement;
  cancelBtn: HTMLButtonElement;
  closeBtn: HTMLButtonElement;
};

let deleteDialog: DeleteDialogState | null = null;
let deleteView: DeleteView | null = null;
let deleteKeydown: ((event: KeyboardEvent) => void) | null = null;
let deleteFocusReturn: HTMLElement | null = null;

function openDeleteDialog(card: KanbanCard): void {
  closeActiveMenu();
  const focusReturn = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  closeEditorOverlay(false);
  closeDeleteOverlay(false);
  deleteFocusReturn = focusReturn;
  deleteDialog = {
    cardId: card.id,
    title: card.title.trim() || 'Untitled card',
    linked: Boolean(card.linkedSessionId),
    starting: card.startAttempt?.state === 'starting',
    busy: false,
    error: null,
  };
  buildDeleteOverlay();
}

function buildDeleteOverlay(): void {
  const state = deleteDialog;
  if (!state) return;
  if (deleteKeydown) {
    window.removeEventListener('keydown', deleteKeydown, true);
    deleteKeydown = null;
  }
  clear(overlayRoot);
  deleteView = null;

  const error = h('div', { class: 'dialog-warning is-error', role: 'alert', hidden: true }, icon('alert', 14), h('p'));
  const body = h(
    'div',
    { class: 'dialog-body' },
    h('p', { class: 'dialog-sub', text: `Delete “${state.title}”? This cannot be undone.` }),
    h('p', { class: 'dialog-sub', text: 'This removes the card from the Kanban board. It does not delete any OpenChamber session.' }),
    state.linked
      ? h('p', { class: 'dialog-sub', text: 'The linked session stays in OpenChamber and can still be opened from the sidebar.' })
      : null,
    state.starting
      ? h('p', { class: 'dialog-sub', text: "A start is still in progress. OpenChamber may still create a session, but it won't stay linked to this card." })
      : null,
    error,
  );
  const closeBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', title: 'Close' }, icon('close', 15));
  const cancelBtn = h('button', { class: 'btn btn-secondary', type: 'button', text: 'Cancel' });
  const confirmBtn = h('button', { class: 'btn btn-danger', type: 'button' });
  const dialog = h(
    'div',
    { class: 'dialog dialog-sm', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'delete-title', 'aria-describedby': 'delete-desc' },
    h(
      'div',
      { class: 'dialog-head' },
      h(
        'div',
        { class: 'dialog-heading' },
        h('h2', { class: 'dialog-title', id: 'delete-title', text: 'Delete card' }),
      ),
      closeBtn,
    ),
    body,
    h('div', { class: 'dialog-foot' }, cancelBtn, confirmBtn),
  );
  // Mark the first paragraph as described-by.
  const firstSub = body.querySelector('.dialog-sub');
  if (firstSub) firstSub.id = 'delete-desc';

  const overlay = h('div', {
    class: 'overlay',
    onPointerDown: (event) => {
      if (event.target === overlay && deleteDialog && !deleteDialog.busy) closeDeleteOverlay(true);
    },
  });
  overlay.append(dialog);
  overlayRoot.append(overlay);

  cancelBtn.addEventListener('click', () => { if (deleteDialog && !deleteDialog.busy) closeDeleteOverlay(true); });
  closeBtn.addEventListener('click', () => { if (deleteDialog && !deleteDialog.busy) closeDeleteOverlay(true); });
  confirmBtn.addEventListener('click', () => void confirmDeleteCard());

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (deleteDialog && !deleteDialog.busy) closeDeleteOverlay(true);
      return;
    }
    if (event.key === 'Tab') trapFocus(event, dialog);
  };
  window.addEventListener('keydown', onKeyDown, true);
  deleteKeydown = onKeyDown;

  deleteView = { overlay, dialog, error, confirmBtn, cancelBtn, closeBtn };
  syncDeleteView();
  cancelBtn.focus();
}

function syncDeleteView(): void {
  if (!deleteDialog || !deleteView) return;
  const d = deleteDialog;
  const view = deleteView;
  view.error.hidden = !d.error;
  const text = view.error.querySelector('p');
  if (text) text.textContent = d.error ?? '';
  view.cancelBtn.disabled = d.busy;
  view.closeBtn.disabled = d.busy;
  view.confirmBtn.disabled = d.busy;
  clear(view.confirmBtn);
  if (d.busy) {
    view.confirmBtn.append(h('span', { class: 'mini-spinner', 'aria-hidden': 'true' }), h('span', { text: 'Deleting…' }));
  } else {
    view.confirmBtn.append(h('span', { text: 'Delete card' }));
  }
}

function closeDeleteOverlay(restoreFocus = true): void {
  if (deleteKeydown) {
    window.removeEventListener('keydown', deleteKeydown, true);
    deleteKeydown = null;
  }
  clear(overlayRoot);
  deleteDialog = null;
  deleteView = null;
  const target = deleteFocusReturn;
  deleteFocusReturn = null;
  if (restoreFocus && target && target.isConnected) target.focus();
}

async function confirmDeleteCard(): Promise<void> {
  const d = deleteDialog;
  if (!d || d.busy) return;
  d.busy = true;
  d.error = null;
  syncDeleteView();
  try {
    await api('DELETE', `/cards/${encodeURIComponent(d.cardId)}`);
    const id = d.cardId;
    closeDeleteOverlay(true);
    cardErrors.delete(id);
    if (confirmRetryId === id) confirmRetryId = null;
    await reloadState();
  } catch (error) {
    if (deleteDialog !== d) return;
    if (error instanceof ApiError && error.status === 404) {
      closeDeleteOverlay(false);
      boardNotice = 'That card no longer exists. The board has been refreshed.';
      await reloadState();
      return;
    }
    d.busy = false;
    d.error = errorText(error);
    syncDeleteView();
  }
}

// ---------------------------------------------------------------------------
// Host wiring and boot
// ---------------------------------------------------------------------------

host.onServiceEvent((event) => {
  if (event.topic === 'state-changed') void reloadState();
});

host.onDirectory((directory) => {
  currentDirectory = directory;
});

host.onReady((ctx) => {
  applyHostReady(ctx, document.documentElement);
  hostReady = ctx;
  currentDirectory = ctx.directory ?? currentDirectory;
  if (mounted) return;
  mounted = true;
  mountShell();
  renderAll();
  void (async () => {
    void setupProjectsSubscription();
    await reloadState();
    if (board.status === 'ready' && !board.storageError) void runReconcile();
  })();
});

// Keep the subscription reference alive for teardown; the host releases it when the frame closes.
void projectsUnsubscribe;
