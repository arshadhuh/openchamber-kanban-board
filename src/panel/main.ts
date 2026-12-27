import {
  HostRequestError,
  connectHost,
  type GuestLoadState,
  type GuestMicrophone,
  type GuestProject,
  type GuestProjectsSnapshot,
  type GuestSessionsSnapshot,
  type HostReadyContext,
} from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';

import {
  AGENT_MAX,
  ATTACHMENTS_MAX,
  ATTACHMENTS_TOTAL_MAX_BYTES,
  ATTACHMENT_FILENAME_MAX,
  ATTACHMENT_MAX_BYTES,
  CHATS_SCOPE,
  CHATS_SCOPE_ID,
  COLUMN_LABELS,
  COLUMNS,
  PROMPT_MAX,
  REVIEW_REASON_LABELS,
  TITLE_MAX,
  cardsForColumn,
  cleanAttachmentFilename,
  cleanAttachmentMimeType,
  isRecord,
  readyProblems,
  type Card as KanbanCard,
  type CardAttachment,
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

const SESSION_SUBSCRIPTION_LIMIT = 24;
let sessionUnsubscribes: Array<() => void> = [];
let sessionProjectsKey = '';
let sessionSubscriptionGeneration = 0;
const sessionSignatures = new Map<string, string>();
let sessionSyncTimer: ReturnType<typeof setTimeout> | null = null;

type OpenChamberDefaults = {
  model: string | null;
  variant: string | null;
  agent: string | null;
};

type OpenChamberModelCatalog = {
  defaultModel: string | null;
  variants: Record<string, string[]>;
};

type BoardState = {
  status: 'loading' | 'ready' | 'error';
  state: KanbanState | null;
  storageError: string | null;
  error: string | null;
  defaults: OpenChamberDefaults;
  agents: string[];
  modelCatalog: OpenChamberModelCatalog;
};

const board: BoardState = {
  status: 'loading',
  state: null,
  storageError: null,
  error: null,
  defaults: { model: null, variant: null, agent: null },
  agents: [],
  modelCatalog: { defaultModel: null, variants: {} },
};

const VARIANT_OPTIONS = ['none', 'low', 'high', 'max'] as const;

function parseOpenChamberModelCatalogInput(raw: unknown): OpenChamberModelCatalog {
  if (!isRecord(raw)) return { defaultModel: null, variants: {} };
  const defaultModel = typeof raw.defaultModel === 'string' && raw.defaultModel.trim() ? raw.defaultModel.trim() : null;
  const variants: Record<string, string[]> = {};
  if (isRecord(raw.variants)) {
    for (const [key, value] of Object.entries(raw.variants)) {
      if (!key || !Array.isArray(value)) continue;
      const ids = value
        .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
        .map((entry) => entry.trim());
      variants[key] = Array.from(new Set(ids));
    }
  }
  return { defaultModel, variants };
}

function currentThinkingModelKey(model: ModelRef | null): string | null {
  if (model) return `${model.providerID}/${model.modelID}`;
  return board.defaults.model ?? board.modelCatalog.defaultModel;
}

type ThinkingModelState = {
  known: boolean;
  variants: string[];
};

function thinkingStateForModel(model: ModelRef | null): ThinkingModelState {
  const key = currentThinkingModelKey(model);
  if (key) {
    const variants = board.modelCatalog.variants[key];
    if (Array.isArray(variants)) return { known: true, variants };
  }
  return { known: false, variants: [...VARIANT_OPTIONS] };
}

function thinkingExplicitSupported(model: ModelRef | null, variant: string | null): boolean {
  const explicit = normalizeVariant(variant);
  if (!explicit) return false;
  const state = thinkingStateForModel(model);
  return !state.known || state.variants.includes(explicit);
}

function effectiveThinkingLabel(model: ModelRef | null, variant: string | null): string {
  const explicit = normalizeVariant(variant);
  const state = thinkingStateForModel(model);
  if (explicit && (!state.known || state.variants.includes(explicit))) return explicit.toLowerCase();
  if (!state.known) return variantLabel(null).toLowerCase();
  const defaultVariant = normalizeVariant(board.defaults.variant);
  if (defaultVariant && state.variants.includes(defaultVariant)) return defaultVariant.toLowerCase();
  return 'default';
}

function defaultModelText(): string {
  return board.defaults.model ?? 'OpenChamber default';
}

function defaultVariantText(): string {
  return board.defaults.variant ?? 'default';
}

function variantLabel(variant: string | null): string {
  const trimmed = variant?.trim() ?? '';
  return trimmed || defaultVariantText();
}

function modelBaseLabel(model: ModelRef | null): string {
  return model ? `${model.providerID}/${model.modelID}` : defaultModelText();
}

function modelLabel(model: ModelRef | null, variant: string | null): string {
  return `${modelBaseLabel(model)} / ${variantLabel(variant)}`;
}

function renderModelValue(element: HTMLElement, text: string): void {
  clear(element);
  const slash = text.indexOf('/');
  if (slash > 0 && slash < text.length - 1) {
    element.append(
      h('span', { class: 'model-provider', text: text.slice(0, slash + 1) }),
      h('span', { class: 'model-name', text: text.slice(slash + 1) }),
    );
  } else {
    element.textContent = text;
  }
}

function previewModelLabel(model: ModelRef | null, variant: string | null): string {
  const full = model ? model.modelID : defaultModelText();
  const segments = full.split('/');
  const short = segments[segments.length - 1]?.trim() || full;
  if (!model && !variant?.trim()) {
    const defaultVariant = board.defaults.variant?.trim();
    return defaultVariant ? `${short} / ${defaultVariant}` : short;
  }
  return `${short} / ${variantLabel(variant)}`;
}

function agentLabel(agent: string | null): string {
  const trimmed = agent?.trim() ?? '';
  if (trimmed) return agentDisplayName(trimmed);
  return board.defaults.agent ? agentDisplayName(board.defaults.agent) : 'OpenChamber default';
}

const BUILTIN_AGENT_LABELS: Record<string, string> = {
  build: 'Build',
  plan: 'Plan',
  general: 'General',
  explore: 'Explore',
};

const BUILTIN_AGENT_COLORS: Record<string, string> = {
  build: 'var(--kb-success)',
  plan: 'var(--kb-info)',
  general: 'var(--kb-primary)',
  explore: 'var(--kb-warning)',
};

const AGENT_COLOR_PALETTE = ['var(--kb-info)', 'var(--kb-success)', 'var(--kb-warning)', 'var(--kb-primary)'];

function agentDisplayName(agent: string): string {
  const trimmed = agent.trim();
  return BUILTIN_AGENT_LABELS[trimmed] ?? trimmed;
}

function agentDotColor(agent: string): string {
  const builtin = BUILTIN_AGENT_COLORS[agent];
  if (builtin) return builtin;
  let hash = 0;
  for (let index = 0; index < agent.length; index += 1) {
    hash = (Math.imul(hash, 31) + agent.charCodeAt(index)) >>> 0;
  }
  return AGENT_COLOR_PALETTE[hash % AGENT_COLOR_PALETTE.length] ?? 'var(--kb-muted)';
}

function agentCellLabel(agent: string | null): string {
  const trimmed = agent?.trim() ?? '';
  if (trimmed) return agentDisplayName(trimmed);
  return board.defaults.agent ? agentDisplayName(board.defaults.agent) : 'default';
}

let refreshError: string | null = null;
let boardNotice: string | null = null;
let reconcileRunning = false;
let reconcileQueued = false;
let reconcileIssue: {
  tone: 'warning' | 'error';
  title: string;
  message: string;
  details: string[];
} | null = null;

const cardErrors = new Map<string, string>();
const pendingActions = new Set<string>();
let newCardBusy = false;

type MoveTarget = Extract<Column, 'draft' | 'ready' | 'done'>;
type DragState = { cardId: string; targets: Column[] };
let dragState: DragState | null = null;
let dragEndedAt = 0;

type PointerDragState = {
  pointerId: number;
  kind: 'pan' | 'card';
  mode: 'pending' | 'pan' | 'move';
  startX: number;
  startY: number;
  startScrollLeft: number;
  body: HTMLElement;
  cardId: string | null;
  cardEl: HTMLElement | null;
  targets: Column[];
  captured: boolean;
};
let pointerDrag: PointerDragState | null = null;

type Shell = {
  noticesEl: HTMLDivElement;
  boardHost: HTMLDivElement;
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

function parseServiceResponse<T>(response: { status: number; body: string }): T {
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
  return parseServiceResponse<T>(response as { status: number; body: string });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += step) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + step));
  }
  return btoa(binary);
}

async function transcribeDictationAudio(audio: Uint8Array<ArrayBuffer>): Promise<{ text: string }> {
  if (hostReady?.features?.serviceBytes !== true) {
    return api<{ text: string }>('POST', '/dictation/transcribe', { audioBase64: bytesToBase64(audio) });
  }
  let response;
  try {
    response = await host.serviceRequest({
      method: 'POST',
      path: '/dictation/transcribe',
      bytes: audio,
    });
  } catch (error) {
    throw new ApiError(friendlyHostError(error, 'service'), 0, error instanceof HostRequestError ? error.code : 'HOST_ERROR');
  }
  return parseServiceResponse<{ text: string }>(response as { status: number; body: string });
}

// ---------------------------------------------------------------------------
// Project helpers
// ---------------------------------------------------------------------------

type ProjectChoice = {
  id: string;
  label: string;
  kind: 'chats' | 'project';
};

type AddProjectResponse = {
  ok: true;
  path: string;
  project?: {
    id?: string;
    label?: string;
    directory?: string;
  };
};

type PickProjectStartResponse = {
  ok: true;
  pickId: string;
};

type PickProjectPollResponse =
  | { ok: true; status: 'pending' }
  | { ok: true; status: 'picked'; path?: string }
  | { ok: true; status: 'cancelled' };

type ProjectAddPhase = 'idle' | 'picking' | 'adding';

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
  void ensureSessionSubscriptions();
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

function sessionSnapshotSignature(snapshot: GuestSessionsSnapshot): string {
  const rows = snapshot.sessions
    .filter((session) => session.parentId === null)
    .map((session) => `${session.id}:${encodeURIComponent(session.title ?? '')}:${session.inWork === true ? 1 : 0}:${session.archivedAt ?? ''}:${session.activity}:${session.outcome ?? ''}`)
    .sort();
  return `${snapshot.projectId}|${rows.join(';')}`;
}

function hasStartingCard(): boolean {
  return Boolean(board.state?.cards.some((card) => card.startAttempt?.state === 'starting'));
}

function scheduleSessionSyncReconcile(): void {
  if (sessionSyncTimer !== null) clearTimeout(sessionSyncTimer);
  sessionSyncTimer = setTimeout(() => {
    sessionSyncTimer = null;
    if (hasStartingCard()) {
      scheduleSessionSyncReconcile();
      return;
    }
    void runReconcile();
  }, hasStartingCard() ? 1000 : 500);
}

function handleSessionsSnapshot(projectId: string, snapshot: GuestSessionsSnapshot): void {
  const signature = sessionSnapshotSignature(snapshot);
  const previous = sessionSignatures.get(projectId);
  sessionSignatures.set(projectId, signature);
  if (previous === undefined) return;
  if (previous !== signature) scheduleSessionSyncReconcile();
}

async function ensureSessionSubscriptions(): Promise<void> {
  if (!mounted || projectsState !== 'ready') return;
  const targets = projects
    .filter((project) => project.id !== CHATS_SCOPE_ID)
    .slice(0, SESSION_SUBSCRIPTION_LIMIT);
  const key = targets.map((project) => project.id).sort().join('|');
  if (key === sessionProjectsKey) return;
  const previousKey = sessionProjectsKey;
  sessionProjectsKey = key;
  const generation = ++sessionSubscriptionGeneration;
  const previousUnsubscribes = sessionUnsubscribes;
  sessionUnsubscribes = [];
  sessionSignatures.clear();
  for (const unsubscribe of previousUnsubscribes) {
    try {
      unsubscribe();
    } catch {
      // The host may already have released the subscription.
    }
  }
  for (const project of targets) {
    if (generation !== sessionSubscriptionGeneration) return;
    try {
      const unsubscribe = await host.onSessions(project.id, (snapshot) => {
        handleSessionsSnapshot(project.id, snapshot);
      });
      if (generation !== sessionSubscriptionGeneration) {
        try {
          unsubscribe();
        } catch {
          // ignore
        }
        return;
      }
      sessionUnsubscribes.push(unsubscribe);
    } catch {
      // Workspace subscriptions are best-effort; board still syncs on open.
    }
  }
  if (generation === sessionSubscriptionGeneration && previousKey !== '' && previousKey !== key) {
    scheduleSessionSyncReconcile();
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
    for (const id of [...cardErrors.keys()]) {
      if (!board.state.cards.some((entry) => entry.id === id)) cardErrors.delete(id);
    }
  }
}

async function fetchStateOnce(): Promise<void> {
  try {
    const data = await api<{
      ok: true;
      state: KanbanState;
      storageError: string | null;
      defaults?: OpenChamberDefaults;
      agents?: string[];
      modelCatalog?: unknown;
    }>('GET', '/state');
    board.state = data.state;
    board.storageError = data.storageError ?? null;
    board.defaults = {
      model: typeof data.defaults?.model === 'string' && data.defaults.model.trim() ? data.defaults.model.trim() : null,
      variant: typeof data.defaults?.variant === 'string' && data.defaults.variant.trim() ? data.defaults.variant.trim() : null,
      agent: typeof data.defaults?.agent === 'string' && data.defaults.agent.trim() ? data.defaults.agent.trim() : null,
    };
    board.agents = Array.isArray(data.agents)
      ? data.agents.filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
      : [];
    board.modelCatalog = parseOpenChamberModelCatalogInput(data.modelCatalog);
    board.status = 'ready';
    board.error = null;
    refreshError = null;
    if (
      editor
      && editorView
      && !editor.closing
      && !editor.saving
      && !editor.conflict
      && (editor.column === 'draft' || editor.column === 'ready')
    ) {
      const resetThinking = resetUnsupportedThinking(editor);
      syncEditorDom();
      if (resetThinking) scheduleEditorSave(0);
    }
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
  pruneAttachmentPreviewCache();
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
  if (board.status !== 'ready' || board.storageError) return;
  // A session created for a Starting card is not linked until its prompt has
  // been sent (especially when attachments take a moment). Reconciling now
  // would import that session as a second Review card; wait for the start to
  // settle, then sync.
  if (hasStartingCard()) {
    scheduleSessionSyncReconcile();
    return;
  }
  if (reconcileRunning) {
    reconcileQueued = true;
    return;
  }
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
    if (reconcileQueued) {
      reconcileQueued = false;
      void runReconcile();
    }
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
  const noticesEl = h('div', { class: 'notices', id: 'notices', 'aria-live': 'polite' });
  const boardHost = h('div', { class: 'board-host' });
  const app = h('div', { class: 'app' }, noticesEl, boardHost);
  root!.append(app);
  shell = { noticesEl, boardHost };
}

function syncNewCardButtons(): void {
  if (!shell) return;
  const disabled = !canWrite() || newCardBusy;
  shell.boardHost.querySelectorAll<HTMLButtonElement>('button[data-new-card]').forEach((button) => {
    button.disabled = disabled;
    button.setAttribute('aria-busy', newCardBusy ? 'true' : 'false');
  });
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

function renderAll(): void {
  renderNotices();
  renderBoard();
}

function isFailedOrInterruptedStart(card: KanbanCard): boolean {
  const attempt = card.startAttempt;
  return card.column === 'in-progress' && !card.linkedSessionId && Boolean(attempt)
    && (attempt?.state === 'failed' || attempt?.state === 'interrupted');
}

// Moves available by dragging a card to another section. Session-driven Review
// moves stay automatic; Ready -> In Progress starts work, and dragging a failed
// In Progress card back to Ready clears the failed start.
function manualMoveTargets(card: KanbanCard): Column[] {
  if (card.column === 'draft') return ['ready'];
  if (card.column === 'ready' && !card.linkedSessionId && !card.startAttempt) return ['draft', 'in-progress'];
  if (isFailedOrInterruptedStart(card)) return ['ready'];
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
  dragEndedAt = performance.now();
  clearDragUi();
}

function isInteractiveDragTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest('button, a, input, select, textarea'));
}

function capturePointerForDrag(session: PointerDragState): void {
  if (session.captured) return;
  const target = session.cardEl ?? session.body;
  try {
    target.setPointerCapture(session.pointerId);
    session.captured = true;
  } catch {
    // Synthetic or already released pointer; window listeners still finish the drag.
  }
}

function detachPointerDragListeners(): void {
  window.removeEventListener('pointermove', handlePointerMove);
  window.removeEventListener('pointerup', handlePointerEnd);
  window.removeEventListener('pointercancel', handlePointerEnd);
}

function attachPointerDragListeners(): void {
  detachPointerDragListeners();
  window.addEventListener('pointermove', handlePointerMove, { passive: false });
  window.addEventListener('pointerup', handlePointerEnd);
  window.addEventListener('pointercancel', handlePointerEnd);
}

function beginBodyPointerDrag(event: PointerEvent, body: HTMLElement): void {
  if (event.button !== 0 || event.pointerType === 'touch' || pointerDrag) return;
  if (event.target instanceof Element && (event.target.closest('.card') || isInteractiveDragTarget(event.target))) return;
  // Leave the native horizontal scrollbar thumb/track alone.
  const rect = body.getBoundingClientRect();
  const contentBottom = rect.top + body.clientTop + body.clientHeight;
  if (body.offsetHeight > body.clientHeight && event.clientY >= contentBottom) return;
  pointerDrag = {
    pointerId: event.pointerId,
    kind: 'pan',
    mode: 'pan',
    startX: event.clientX,
    startY: event.clientY,
    startScrollLeft: body.scrollLeft,
    body,
    cardId: null,
    cardEl: null,
    targets: [],
    captured: false,
  };
  capturePointerForDrag(pointerDrag);
  attachPointerDragListeners();
}

function beginCardPointerDrag(event: PointerEvent, card: KanbanCard, targets: Column[]): void {
  if (event.button !== 0 || event.pointerType === 'touch' || pointerDrag) return;
  if (isInteractiveDragTarget(event.target)) return;
  const cardEl = event.currentTarget;
  if (!(cardEl instanceof HTMLElement)) return;
  const body = cardEl.closest('.column-body');
  if (!(body instanceof HTMLElement)) return;
  pointerDrag = {
    pointerId: event.pointerId,
    kind: 'card',
    mode: 'pending',
    startX: event.clientX,
    startY: event.clientY,
    startScrollLeft: body.scrollLeft,
    body,
    cardId: card.id,
    cardEl,
    targets,
    captured: false,
  };
  attachPointerDragListeners();
}

function handlePointerMove(event: PointerEvent): void {
  const session = pointerDrag;
  if (!session || event.pointerId !== session.pointerId) return;
  const dx = event.clientX - session.startX;
  const dy = event.clientY - session.startY;
  if (session.mode === 'pending') {
    if (Math.hypot(dx, dy) < 6) return;
    const horizontal = Math.abs(dx) >= Math.abs(dy);
    if (session.kind === 'pan' || horizontal || session.targets.length === 0) {
      session.mode = 'pan';
    } else {
      session.mode = 'move';
      if (session.cardId && session.cardEl) {
        dragState = { cardId: session.cardId, targets: session.targets };
        session.cardEl.classList.add('is-dragging');
        document.body.classList.add('is-card-dragging');
        root?.querySelectorAll<HTMLElement>('.column').forEach((section) => {
          const column = section.dataset.column;
          if (column && (session.targets as readonly string[]).includes(column)) section.classList.add('is-drop-target');
        });
      }
    }
    capturePointerForDrag(session);
  }
  if (session.mode === 'pan') {
    if (Math.hypot(dx, dy) > 0) {
      event.preventDefault();
      session.body.classList.add('is-panning');
      session.body.scrollLeft = session.startScrollLeft - dx;
    }
    return;
  }
  if (session.mode === 'move') {
    event.preventDefault();
    const element = document.elementFromPoint(event.clientX, event.clientY);
    const section = element instanceof Element ? element.closest<HTMLElement>('.column') : null;
    const column = section?.dataset.column;
    const valid = Boolean(column && (session.targets as readonly string[]).includes(column));
    root?.querySelectorAll<HTMLElement>('.column.is-drop-hover').forEach((node) => {
      if (!valid || node !== section) node.classList.remove('is-drop-hover');
    });
    if (section && valid) section.classList.add('is-drop-hover');
  }
}

function handlePointerEnd(event: PointerEvent): void {
  const session = pointerDrag;
  if (!session || event.pointerId !== session.pointerId) return;
  let dropColumn: Column | null = null;
  if (session.mode === 'move' && event.type !== 'pointercancel') {
    const element = document.elementFromPoint(event.clientX, event.clientY);
    const section = element instanceof Element ? element.closest<HTMLElement>('.column') : null;
    const column = section?.dataset.column as Column | undefined;
    if (column && (session.targets as readonly string[]).includes(column)) dropColumn = column;
  }
  const mode = session.mode;
  pointerDrag = null;
  detachPointerDragListeners();
  session.body.classList.remove('is-panning');
  document.body.classList.remove('is-card-dragging');
  if (session.captured) {
    try {
      (session.cardEl ?? session.body).releasePointerCapture(session.pointerId);
    } catch {
      // ignore
    }
  }
  if (mode === 'move') {
    finishDrag();
  } else if (mode === 'pan') {
    dragEndedAt = performance.now();
  }
  if (dropColumn && session.cardId) {
    const card = board.state?.cards.find((entry) => entry.id === session.cardId);
    if (card && card.column !== dropColumn) applyCardDrop(card, dropColumn);
  }
}

function applyCardDrop(card: KanbanCard, column: Column): void {
  if (card.column === column) return;
  if (card.column === 'ready' && column === 'in-progress') {
    void handleStart(card);
  } else if (isFailedOrInterruptedStart(card) && column === 'ready') {
    void handleReturnToReady(card);
  } else if (column === 'draft' || column === 'ready' || column === 'done') {
    void handleMove(card, column);
  }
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

function cancelPointerDrag(): void {
  const session = pointerDrag;
  if (!session) return;
  pointerDrag = null;
  detachPointerDragListeners();
  session.body.classList.remove('is-panning');
  document.body.classList.remove('is-card-dragging');
  if (session.captured) {
    try {
      (session.cardEl ?? session.body).releasePointerCapture(session.pointerId);
    } catch {
      // ignore
    }
  }
}

const COLUMN_STAGE_ICONS: Record<Column, IconName> = {
  draft: 'edit',
  ready: 'listChecks',
  'in-progress': 'activity',
  review: 'eye',
  done: 'circleCheck',
};

function updateLaneScrollFade(body: HTMLElement): void {
  const max = body.scrollWidth - body.clientWidth;
  body.classList.toggle('fade-right', max > 2 && body.scrollLeft < max - 2);
  body.classList.toggle('fade-left', max > 2 && body.scrollLeft > 2);
}

function updateAllLaneScrollFades(): void {
  shell?.boardHost.querySelectorAll<HTMLElement>('.column-body').forEach(updateLaneScrollFade);
}

function newCardButton(className: string, withLabel: boolean): HTMLButtonElement {
  return h(
    'button',
    {
      class: className,
      type: 'button',
      disabled: !canWrite() || newCardBusy,
      'aria-label': withLabel ? undefined : 'New card',
      title: withLabel ? undefined : 'New card',
      'data-new-card': 'true',
      onClick: () => void handleNewCardClick(),
    },
    icon('plus', 12),
    withLabel ? h('span', { text: 'New card' }) : null,
  );
}

function renderBoard(): void {
  if (!shell) return;
  closeActiveMenu();
  cancelPointerDrag();
  dragState = null;
  clearDragUi();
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

  if (state.cards.length === 0) {
    shell.boardHost.append(renderEmptyFlow());
    return;
  }

  const grid = h('div', { class: 'board', 'aria-label': 'Kanban board columns' });
  for (const column of COLUMNS) {
    const cards = cardsForColumn(state.cards, column);
    grid.append(renderColumn(column, cards));
  }
  shell.boardHost.append(grid);
  updateAllLaneScrollFades();
}

function renderEmptyFlow(): HTMLElement {
  const flowline = h('ol', { class: 'flowline', 'aria-hidden': 'true' });
  for (const column of COLUMNS) {
    flowline.append(
      h(
        'li',
        { class: 'flow-step', 'data-stage': column },
        h('span', { class: 'flow-stage' }, icon(COLUMN_STAGE_ICONS[column], 12)),
        h('span', { class: 'flow-label', text: COLUMN_LABELS[column] }),
      ),
    );
  }
  return h(
    'section',
    { class: 'board-empty', 'aria-label': 'Get started' },
    h(
      'div',
      { class: 'empty-flow' },
      flowline,
      h('h2', { class: 'empty-flow-title', text: 'From prompt to done.' }),
      h('p', {
        class: 'empty-flow-copy',
        text: 'Write a card, move it to Ready, then drag it to In Progress to start a session. Replies and results come back to Review.',
      }),
      newCardButton('btn btn-primary', true),
      h(
        'p',
        { class: 'empty-flow-note' },
        icon('refresh', 11),
        h('span', { text: 'Sessions in OpenChamber sync here automatically.' }),
      ),
    ),
  );
}

function renderColumn(column: Column, cards: KanbanCard[]): HTMLElement {
  const label = COLUMN_LABELS[column];
  const body = h('div', {
    class: 'column-body',
    onPointerDown: (event) => {
      if (event.currentTarget instanceof HTMLElement) beginBodyPointerDrag(event, event.currentTarget);
    },
  });
  body.addEventListener('wheel', (event) => {
    if (!event.shiftKey || event.deltaY === 0) return;
    event.preventDefault();
    body.scrollLeft += event.deltaY;
  }, { passive: false });
  body.addEventListener('scroll', () => updateLaneScrollFade(body), { passive: true });
  if (cards.length === 0) {
    if (column === 'draft') {
      body.append(
        h(
          'div',
          { class: 'drop-rail drop-rail-draft' },
          newCardButton('btn btn-sm btn-primary', true),
          h('span', { class: 'drop-rail-hint', text: 'or drop a card here' }),
        ),
      );
    } else {
      body.append(h('div', { class: 'drop-rail', text: 'Drop a card here' }));
    }
  } else {
    const solo = cards.length === 1;
    if (solo) body.classList.add('is-solo');
    for (const card of cards) body.append(renderCard(card, solo));
  }
  const headerChildren: Array<Node | null> = [
    h('span', { class: 'column-stage', 'aria-hidden': 'true' }, icon(COLUMN_STAGE_ICONS[column], 12)),
    h('h2', { class: 'column-title', text: label }),
    h('span', {
      class: 'column-count',
      text: String(cards.length),
      'aria-label': `${cards.length} ${cards.length === 1 ? 'card' : 'cards'}`,
    }),
  ];
  if (column === 'draft' && cards.length > 0) {
    headerChildren.push(newCardButton('column-add', false));
  }
  const section = h(
    'section',
    {
      class: 'column',
      'data-column': column,
      'aria-label': `${label}, ${cards.length} ${cards.length === 1 ? 'card' : 'cards'}`,
    },
    h('header', { class: 'column-head' }, ...headerChildren),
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

function renderCard(card: KanbanCard, wide = false): HTMLElement {
  const busy = isCardPending(card.id) || Boolean(board.storageError);
  const attempt = card.startAttempt;

  const title = h('h3', {
    class: `card-title${card.title.trim() ? '' : ' is-empty'}`,
    text: card.title.trim() || 'Untitled card',
  });

  const parts: Array<Node | null> = [title];

  if (card.column === 'draft') {
    const promptText = card.prompt.trim();
    parts.push(
      h('p', {
        class: `card-prompt${promptText ? '' : ' is-empty'}`,
        text: promptText ? card.prompt : 'No prompt yet',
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

  const chipRow = h('div', { class: 'chip-row' }, renderProjectChip(card, busy));
  const attachmentCount = card.attachments?.length ?? 0;
  if (attachmentCount > 0) {
    const fileWord = attachmentCount === 1 ? 'file' : 'files';
    chipRow.append(
      h(
        'span',
        {
          class: 'chip card-attachment-chip',
          title: `${attachmentCount} ${fileWord}: ${(card.attachments ?? []).map((attachment) => attachment.filename).join(', ')}`,
        },
        icon('attachment', 12),
        h('span', { class: 'chip-label', text: String(attachmentCount) }),
        h('span', { class: 'sr-only', text: ` ${fileWord}` }),
      ),
    );
  }
  parts.push(chipRow);

  const meta = h('dl', { class: 'card-meta' });
  if (card.column === 'draft' || card.column === 'ready') {
    const modelText = previewModelLabel(card.model, card.variant);
    const fullModelText = modelLabel(card.model, card.variant);
    const modelOverridden = Boolean(card.model || card.variant);
    meta.append(
      h(
        'div',
        { class: 'card-meta-row' },
        h('dt', { class: 'card-meta-label', text: 'Model' }),
        h('dd', {
          class: `card-meta-value${modelOverridden ? ' is-override' : ''}`,
          text: modelText,
          title: modelOverridden ? `Model: ${fullModelText}` : `OpenChamber default: ${fullModelText}`,
        }),
      ),
    );
  }
  const agentText = agentLabel(card.agent);
  meta.append(
    h(
      'div',
      { class: 'card-meta-row' },
      h('dt', { class: 'card-meta-label', text: 'Agent' }),
      h('dd', {
        class: 'card-meta-value',
        text: agentText,
        title: card.agent ? `Agent: ${agentText}` : `OpenChamber default agent: ${agentText}`,
      }),
    ),
  );
  parts.push(meta);

  // Clicking a linked In Progress, Review, or Done card opens its OpenChamber
  // session directly. Draft/Ready cards and unlinked cards open the editor
  // modal, which holds the card-level actions (Open session, Retry start,
  // Delete). Cards are moved by dragging them onto valid target sections.
  const opensLinkedSession =
    card.column !== 'draft' && card.column !== 'ready' && Boolean(card.linkedSessionId);
  const endLabel = card.doneAt !== null ? 'Done' : card.linkedAt !== null ? 'Started' : 'Updated';
  const endTime = card.doneAt ?? card.linkedAt ?? card.updatedAt;
  parts.push(
    h(
      'div',
      { class: 'card-foot' },
      h('span', {
        class: 'card-time',
        text: `${endLabel} ${formatRelative(endTime)}`,
        title: `Created ${formatFull(card.createdAt)} · ${endLabel} ${formatFull(endTime)}`,
      }),
      opensLinkedSession
        ? h('span', { class: 'card-open-hint', title: 'Opens session', 'aria-hidden': 'true' }, icon('arrowUpRight', 11))
        : null,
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

  const cardAction = busy
    ? null
    : opensLinkedSession
      ? () => void handleOpenSession(card)
      : () => openEditorForEdit(card.id);
  const moveTargets = busy ? [] : manualMoveTargets(card);
  const draggable = moveTargets.length > 0;
  const alertClass =
    (card.column === 'review' && card.reviewReason === 'needs-input') || attempt?.state === 'interrupted'
      ? ' is-alert is-alert-warning'
      : (card.column === 'review' && card.reviewReason === 'failed') || attempt?.state === 'failed'
        ? ' is-alert is-alert-error'
        : '';

  return h(
    'article',
    {
      class: `card${wide ? ' is-wide' : ''}${alertClass}${cardAction ? ' is-clickable' : ''}${draggable ? ' is-draggable' : ''}`,
      'data-card-id': card.id,
      'data-column': card.column,
      tabIndex: cardAction ? 0 : undefined,
      title: cardAction
        ? opensLinkedSession
          ? 'Open session'
          : draggable
            ? 'Click to open · Drag sideways to scroll · Drag up/down to move'
            : card.column === 'done'
              ? 'Open card'
              : 'Edit card'
        : undefined,
      onPointerDown: (event) => beginCardPointerDrag(event, card, moveTargets),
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

function requestHostCloseSessionTab(sessionId: string): void {
  if (window.parent === window) return;
  // Handled by the local OpenChamber host patch. Unpatched hosts ignore the
  // unknown SDK message, so finishing a card still works without the patch.
  window.parent.postMessage(
    {
      channel: 'openchamber.sdk',
      v: 1,
      type: 'kb-close-session-tab',
      payload: { sessionId },
    },
    '*',
  );
}

function handleMove(card: KanbanCard, to: MoveTarget): Promise<void> {
  return runCardAction(card.id, to, async () => {
    if (to === 'ready') {
      const problem = readinessError(card);
      if (problem) throw new Error(problem);
    }
    await api('POST', `/cards/${encodeURIComponent(card.id)}/transition`, { to, expectedRevision: card.revision });
    if (to === 'done' && card.linkedSessionId) requestHostCloseSessionTab(card.linkedSessionId);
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
    await reloadState();
  });
}

function handleReturnToReady(card: KanbanCard): Promise<void> {
  return runCardAction(card.id, 'return', async () => {
    await api('POST', `/cards/${encodeURIComponent(card.id)}/return-to-ready`, { expectedRevision: card.revision });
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
  syncNewCardButtons();
  try {
    await ensureProjectsLoaded();
  } finally {
    newCardBusy = false;
    syncNewCardButtons();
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
  attachments?: string;
  project?: string;
  model?: string;
  variant?: string;
  agent?: string;
  form?: string;
};

type EditorAttachment = {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  pending: boolean;
  data?: Uint8Array<ArrayBuffer>;
  /** Object URL created from the local File before it has been uploaded. */
  previewUrl?: string;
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
    variant: string | null;
    agent: string | null;
    attachments: CardAttachment[];
  };
  title: string;
  prompt: string;
  project: ProjectScope;
  model: ModelRef | null;
  variant: string | null;
  agent: string;
  attachments: EditorAttachment[];
  removedAttachmentIds: string[];
  attachmentBusy: boolean;
  errors: EditorErrors;
  conflict: boolean;
  saving: boolean;
  pickingModel: boolean;
  closing: boolean;
  saveTimer: number | null;
};

function resetUnsupportedThinking(e: EditorState): boolean {
  if (e.column !== 'draft' && e.column !== 'ready') return false;
  const explicit = normalizeVariant(e.variant);
  if (!explicit) return false;
  const state = thinkingStateForModel(e.model);
  if (!state.known || state.variants.includes(explicit)) return false;
  e.variant = null;
  e.errors.variant = undefined;
  return true;
}

type EditorView = {
  overlay: HTMLDivElement;
  dialog: HTMLDivElement;
  titleInput: HTMLInputElement;
  promptInput: HTMLTextAreaElement;
  attachmentsList: HTMLDivElement | null;
  attachBtn: HTMLButtonElement | null;
  attachInput: HTMLInputElement | null;
  attachmentsSignature: string;
  projectTriggerBtn: HTMLButtonElement;
  projectName: HTMLSpanElement;
  projectAddBtn: HTMLButtonElement;
  projectAddError: HTMLParagraphElement;
  projectAddPhase: ProjectAddPhase;
  modelValue: HTMLElement | null;
  modelBadge: HTMLSpanElement | null;
  modelChevron: HTMLSpanElement | null;
  modelTriggerBtn: HTMLButtonElement | null;
  modelResetBtn: HTMLButtonElement | null;
  variantTriggerBtn: HTMLButtonElement | null;
  variantValue: HTMLSpanElement | null;
  variantBadge: HTMLSpanElement | null;
  agentTriggerBtn: HTMLButtonElement | null;
  agentValue: HTMLSpanElement | null;
  agentBadge: HTMLSpanElement | null;
  saveState: HTMLSpanElement | null;
  saveStateText: HTMLSpanElement | null;
  fieldWraps: Map<string, HTMLElement>;
  errorEls: Map<string, HTMLParagraphElement>;
  formError: HTMLDivElement;
  formErrorText: HTMLSpanElement;
  reloadBtn: HTMLButtonElement;
  closeBtn: HTMLButtonElement;
  deleteBtn: HTMLButtonElement | null;
  openSessionBtn: HTMLButtonElement | null;
  retryBtn: HTMLButtonElement | null;
  dictationBtn: HTMLButtonElement | null;
  dictationStatus: HTMLSpanElement | null;
};

let editor: EditorState | null = null;
let editorView: EditorView | null = null;
let editorKeydown: ((event: KeyboardEvent) => void) | null = null;
let editorFocusReturn: HTMLElement | null = null;
let editorSavePromise: Promise<boolean> | null = null;
let editorSaveRequested = false;

const EDITOR_SAVE_DELAY_MS = 600;

type DictationPhase = 'starting' | 'recording' | 'transcribing';

type DictationState = {
  owner: EditorState;
  phase: DictationPhase;
  mic: GuestMicrophone | null;
  context: AudioContext | null;
  source: MediaStreamAudioSourceNode | null;
  processor: ScriptProcessorNode | null;
  sink: GainNode | null;
  inputRate: number;
  chunks: Float32Array[];
  sampleCount: number;
  startedAt: number;
  timer: number | null;
  stopEndedListener: (() => void) | null;
};

let dictation: DictationState | null = null;
let dictationNotice: { tone: 'info' | 'error'; text: string } | null = null;

const MAX_DICTATION_MS = 120_000;
const MIN_DICTATION_MS = 250;

const PREVIEWABLE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']);
const ATTACHMENT_EXTENSION_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
  'image/svg+xml': '.svg',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'application/json': '.json',
};
const ATTACHMENT_MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
};
const ATTACHMENT_FALLBACK_UPLOAD_MAX_BYTES = 32 * 1024;
const ATTACHMENT_PREVIEW_JSON_MAX_BYTES = 5 * 1024 * 1024;
const attachmentPreviewCache = new Map<string, string>();
let localAttachmentCounter = 0;

function normalizeAgent(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeVariant(value: string | null): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : null;
}

function modelRefsEqual(left: ModelRef | null, right: ModelRef | null): boolean {
  return (left?.providerID ?? null) === (right?.providerID ?? null) && (left?.modelID ?? null) === (right?.modelID ?? null);
}

// ---------------------------------------------------------------------------
// Prompt attachments
// ---------------------------------------------------------------------------

function editorAttachmentsFromCard(card: Pick<KanbanCard, 'attachments'>): EditorAttachment[] {
  return (card.attachments ?? []).map((attachment) => ({ ...attachment, pending: false }));
}

function isPreviewableAttachmentType(mimeType: string): boolean {
  return PREVIEWABLE_IMAGE_TYPES.has(mimeType);
}

function formatAttachmentSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function attachmentMimeForFile(file: File): string {
  const extension = file.name.includes('.') ? file.name.split('.').pop()?.toLowerCase() ?? '' : '';
  const fallback = ATTACHMENT_MIME_BY_EXTENSION[extension] ?? 'application/octet-stream';
  try {
    return cleanAttachmentMimeType(file.type.trim() || fallback);
  } catch {
    return fallback;
  }
}

function incomingAttachmentFilename(file: File, mimeType: string): string {
  const fallback = mimeType.startsWith('image/') ? 'image' : 'attachment';
  let name: string;
  try {
    name = cleanAttachmentFilename(file.name || fallback, fallback);
  } catch {
    name = fallback;
  }
  const extension = ATTACHMENT_EXTENSION_BY_MIME[mimeType];
  if (extension && !/\.[A-Za-z0-9]{1,12}$/.test(name)) {
    const maxBase = Math.max(1, ATTACHMENT_FILENAME_MAX - extension.length);
    name = `${name.slice(0, maxBase).trimEnd()}${extension}`;
  }
  return name;
}

function uniqueAttachmentFilename(desired: string, existingNames: Set<string>): string {
  const dot = desired.lastIndexOf('.');
  const extension = dot > 0 ? desired.slice(dot) : '';
  const base = dot > 0 ? desired.slice(0, dot) : desired;
  let candidate = desired;
  let suffixNumber = 2;
  while (existingNames.has(candidate.toLowerCase())) {
    const suffix = `-${suffixNumber}`;
    const maxBase = Math.max(1, ATTACHMENT_FILENAME_MAX - extension.length - suffix.length);
    candidate = `${base.slice(0, maxBase).trimEnd()}${suffix}${extension}`;
    suffixNumber += 1;
  }
  return candidate;
}

function dropAttachmentPreview(attachmentId: string): void {
  const url = attachmentPreviewCache.get(attachmentId);
  if (!url) return;
  attachmentPreviewCache.delete(attachmentId);
  if (url.startsWith('blob:')) URL.revokeObjectURL(url);
}

function releaseEditorPendingPreviews(e: EditorState | null): void {
  if (!e) return;
  for (const attachment of e.attachments) {
    if (attachment.pending && attachment.previewUrl) {
      URL.revokeObjectURL(attachment.previewUrl);
      attachment.previewUrl = undefined;
    }
  }
}

function pruneAttachmentPreviewCache(): void {
  const live = new Set<string>();
  for (const card of board.state?.cards ?? []) {
    for (const attachment of card.attachments ?? []) live.add(attachment.id);
  }
  for (const attachment of editor?.attachments ?? []) {
    if (!attachment.pending) live.add(attachment.id);
  }
  for (const id of [...attachmentPreviewCache.keys()]) {
    if (!live.has(id)) dropAttachmentPreview(id);
  }
}

function attachmentPreviewSrc(attachment: Pick<EditorAttachment, 'id' | 'pending' | 'previewUrl'>): string | null {
  if (attachment.pending && attachment.previewUrl) return attachment.previewUrl;
  return attachmentPreviewCache.get(attachment.id) ?? null;
}

async function loadAttachmentPreview(attachment: Pick<CardAttachment, 'id' | 'mimeType' | 'size'>): Promise<string | null> {
  if (!isPreviewableAttachmentType(attachment.mimeType)) return null;
  const cached = attachmentPreviewCache.get(attachment.id);
  if (cached) return cached;

  let url: string | null = null;
  if (hostReady?.features?.serviceBytes === true) {
    try {
      const response = await host.serviceRequest({
        method: 'GET',
        path: `/attachments/${encodeURIComponent(attachment.id)}/content`,
        responseType: 'bytes',
      });
      if (response.status >= 200 && response.status < 300) {
        const copy = new Uint8Array(response.bytes.byteLength);
        copy.set(response.bytes);
        url = URL.createObjectURL(new Blob([copy], { type: attachment.mimeType }));
      }
    } catch {
      url = null;
    }
  }
  if (!url && attachment.size <= ATTACHMENT_PREVIEW_JSON_MAX_BYTES) {
    try {
      const result = await api<{ dataUrl: string }>('GET', `/attachments/${encodeURIComponent(attachment.id)}`);
      if (typeof result.dataUrl === 'string' && result.dataUrl.startsWith('data:image/')) url = result.dataUrl;
    } catch {
      url = null;
    }
  }
  if (!url) return null;

  const stillNeeded =
    Boolean(board.state?.cards.some((card) => card.attachments?.some((entry) => entry.id === attachment.id)))
    || Boolean(editor?.attachments.some((entry) => !entry.pending && entry.id === attachment.id));
  if (!stillNeeded) {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    return null;
  }
  const existing = attachmentPreviewCache.get(attachment.id);
  if (existing) {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    return existing;
  }
  attachmentPreviewCache.set(attachment.id, url);
  return url;
}

function editorAttachmentsSignature(e: EditorState): string {
  const editable = e.column === 'draft' && !e.closing ? '1' : '0';
  return `${editable}|${e.attachments.map((attachment) => `${attachment.id}:${attachment.filename}:${attachment.size}:${attachment.pending ? 'p' : 's'}:${attachmentPreviewSrc(attachment) ? '1' : '0'}`).join(',')}`;
}

function renderEditorAttachments(): void {
  if (!editor || !editorView) return;
  const e = editor;
  const view = editorView;
  const list = view.attachmentsList;
  if (!list) return;
  const signature = editorAttachmentsSignature(e);
  if (view.attachmentsSignature === signature) return;
  view.attachmentsSignature = signature;
  clear(list);
  list.hidden = e.attachments.length === 0;
  const editable = e.column === 'draft' && !e.closing;

  for (const attachment of e.attachments) {
    const image = isPreviewableAttachmentType(attachment.mimeType);
    const item = h('div', {
      class: `attachment-item${image ? ' is-image' : ' is-file'}${attachment.pending ? ' is-pending' : ''}`,
      role: 'listitem',
      'data-attachment-id': attachment.id,
    });

    if (image) {
      const img = h('img', {
        class: 'attachment-thumb',
        alt: attachment.filename,
        title: attachment.filename,
        draggable: false,
        hidden: true,
      });
      const placeholder = h('span', { class: 'attachment-thumb-placeholder', 'aria-hidden': 'true' }, icon('attachment', 16));
      const thumbWrap = h('span', { class: 'attachment-thumb-wrap' }, img, placeholder);
      const src = attachmentPreviewSrc(attachment);
      if (src) {
        img.src = src;
        img.hidden = false;
        placeholder.hidden = true;
      } else if (!attachment.pending) {
        void loadAttachmentPreview(attachment).then((url) => {
          if (!url) return;
          img.src = url;
          img.hidden = false;
          placeholder.hidden = true;
        });
      }
      item.append(thumbWrap);
    } else {
      item.append(h('span', { class: 'attachment-file-icon', 'aria-hidden': 'true' }, icon('file', 15)));
    }

    item.append(
      h(
        'span',
        { class: 'attachment-info' },
        h('span', { class: 'attachment-name', text: attachment.filename, title: attachment.filename }),
        h('span', {
          class: 'attachment-size',
          text: attachment.pending ? `${formatAttachmentSize(attachment.size)} - Saving...` : formatAttachmentSize(attachment.size),
        }),
      ),
    );

    if (editable) {
      item.append(
        h(
          'button',
          {
            class: 'attachment-remove',
            type: 'button',
            title: 'Remove attachment',
            'aria-label': `Remove attachment ${attachment.filename}`,
            onClick: () => removeEditorAttachment(attachment.id),
          },
          icon('close', 11),
        ),
      );
    }
    list.append(item);
  }
}

function syncAttachmentDom(): void {
  if (!editorView) return;
  const view = editorView;
  const e = editor;
  if (view.attachBtn) {
    const canAttach = Boolean(e && e.column === 'draft' && !e.closing && !e.pickingModel && !e.attachmentBusy);
    view.attachBtn.disabled = !canAttach;
    view.attachBtn.title = e?.attachmentBusy
      ? 'Reading attachments...'
      : 'Attach files to the prompt (you can also paste images)';
    view.attachBtn.setAttribute('aria-label', 'Attach files');
    clear(view.attachBtn);
    if (e?.attachmentBusy) {
      view.attachBtn.append(h('span', { class: 'mini-spinner', 'aria-hidden': 'true' }), h('span', { text: 'Attaching...' }));
    } else {
      view.attachBtn.append(icon('attachment', 13), h('span', { text: 'Attach' }));
    }
  }
  if (view.attachInput) {
    view.attachInput.disabled = !e || e.column !== 'draft' || e.closing || e.attachmentBusy;
  }
  renderEditorAttachments();
}

function removeAttachmentMarkerFromPrompt(owner: EditorState, filename: string): void {
  const marker = `[${filename}]`;
  const index = owner.prompt.indexOf(marker);
  if (index < 0) return;
  let before = owner.prompt.slice(0, index);
  let after = owner.prompt.slice(index + marker.length);
  if (before.endsWith(' ') && (after.length === 0 || after.startsWith(' ') || after.startsWith('\n'))) {
    before = before.slice(0, -1);
  } else if (after.startsWith(' ') && (before.length === 0 || before.endsWith('\n'))) {
    after = after.slice(1);
  }
  owner.prompt = before + after;
  const input = editorView?.promptInput;
  if (input) input.value = owner.prompt;
  clearEditorFieldError('prompt');
}

function removeEditorAttachment(attachmentId: string): void {
  const owner = editor;
  if (!owner || owner.column !== 'draft' || owner.closing) return;
  const index = owner.attachments.findIndex((attachment) => attachment.id === attachmentId);
  if (index < 0) return;
  const [removed] = owner.attachments.splice(index, 1);
  if (!removed) return;
  if (removed.pending) {
    if (removed.previewUrl) URL.revokeObjectURL(removed.previewUrl);
  } else {
    owner.removedAttachmentIds.push(removed.id);
    dropAttachmentPreview(removed.id);
  }
  removeAttachmentMarkerFromPrompt(owner, removed.filename);
  clearEditorFieldError('attachments');
  scheduleEditorSave(0);
  syncEditorDom();
}

function insertPromptTextAtSelection(
  owner: EditorState,
  rawText: string,
  start: number,
  end: number,
): { ok: boolean; changed: boolean; message?: string } {
  const view = editorView;
  if (editor !== owner || !view || owner.column !== 'draft' || owner.closing) {
    return { ok: false, changed: false, message: 'The prompt is no longer editable.' };
  }
  const input = view.promptInput;
  const current = owner.prompt;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > current.length) {
    start = current.length;
    end = current.length;
  }
  const insertion = rawText.trim();
  if (!insertion) return { ok: true, changed: false };
  const before = current.slice(0, start);
  const after = current.slice(end);
  const lead = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const trail = after.length > 0 && !/^\s/.test(after) ? ' ' : '';
  const available = PROMPT_MAX - before.length - after.length;
  if (available <= 0) return { ok: false, changed: false, message: 'The prompt is full.' };
  let inserted = `${lead}${insertion}${trail}`;
  if (inserted.length > available) {
    inserted = inserted.slice(0, available).trimEnd();
    if (!inserted.trim()) return { ok: false, changed: false, message: 'The prompt is full.' };
  }
  const next = before + inserted + after;
  owner.prompt = next;
  input.value = next;
  const caret = before.length + inserted.length;
  input.focus();
  input.setSelectionRange(caret, caret);
  clearEditorFieldError('prompt');
  return { ok: true, changed: true };
}

function pastedImageFiles(clipboard: DataTransfer): File[] {
  const found = new Map<string, File>();
  const add = (file: File | null): void => {
    if (!file || !file.type.startsWith('image/')) return;
    const key = `${file.name}-${file.size}`;
    if (!found.has(key)) found.set(key, file);
  };
  for (const file of Array.from(clipboard.files ?? [])) add(file);
  for (const item of Array.from(clipboard.items ?? [])) {
    if (item.kind === 'file') add(item.getAsFile());
  }
  return [...found.values()];
}

function handlePromptPaste(event: ClipboardEvent): void {
  const owner = editor;
  if (!owner || owner.column !== 'draft' || owner.closing) return;
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  const images = pastedImageFiles(clipboard);
  if (images.length === 0) return;
  event.preventDefault();
  const input = editorView?.promptInput;
  const start = input ? input.selectionStart : owner.prompt.length;
  const end = input ? input.selectionEnd : owner.prompt.length;
  const pastedText = clipboard.getData('text/plain') ?? '';
  void addAttachmentFiles(images, { pasteText: pastedText, start, end });
}

async function addAttachmentFiles(
  files: File[],
  options: { pasteText?: string; start?: number; end?: number } = {},
): Promise<void> {
  const owner = editor;
  if (!owner || owner.column !== 'draft' || owner.closing || files.length === 0) return;
  const input = editorView?.promptInput;
  const start = options.start ?? input?.selectionStart ?? owner.prompt.length;
  const end = options.end ?? input?.selectionEnd ?? owner.prompt.length;

  owner.attachmentBusy = true;
  owner.errors.attachments = undefined;
  syncEditorDom();

  const existingNames = new Set(owner.attachments.map((attachment) => attachment.filename.toLowerCase()));
  let count = owner.attachments.length;
  let totalSize = owner.attachments.reduce((sum, attachment) => sum + attachment.size, 0);
  const problems: string[] = [];
  const accepted: Array<{
    filename: string;
    mimeType: string;
    size: number;
    data: Uint8Array<ArrayBuffer>;
    previewUrl?: string;
  }> = [];

  try {
    for (const file of files) {
      if (count >= ATTACHMENTS_MAX) {
        problems.push(`A card can have at most ${ATTACHMENTS_MAX} attachments.`);
        break;
      }
      const mimeType = attachmentMimeForFile(file);
      const filename = uniqueAttachmentFilename(incomingAttachmentFilename(file, mimeType), existingNames);
      if (file.size <= 0) {
        problems.push(`${filename} is empty and was not attached.`);
        continue;
      }
      if (file.size > ATTACHMENT_MAX_BYTES) {
        problems.push(`${filename} is too large (max ${ATTACHMENT_MAX_BYTES / (1024 * 1024)} MB).`);
        continue;
      }
      if (totalSize + file.size > ATTACHMENTS_TOTAL_MAX_BYTES) {
        problems.push(`Attachments can total at most ${ATTACHMENTS_TOTAL_MAX_BYTES / (1024 * 1024)} MB per card.`);
        continue;
      }
      let data: Uint8Array<ArrayBuffer>;
      try {
        data = new Uint8Array(await file.arrayBuffer());
      } catch {
        problems.push(`${filename} could not be read.`);
        continue;
      }
      if (editor !== owner || owner.closing) {
        for (const entry of accepted) if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
        return;
      }
      existingNames.add(filename.toLowerCase());
      count += 1;
      totalSize += file.size;
      const previewUrl = isPreviewableAttachmentType(mimeType) ? URL.createObjectURL(file) : undefined;
      accepted.push({ filename, mimeType, size: file.size, data, ...(previewUrl ? { previewUrl } : {}) });
    }
  } finally {
    if (editor === owner) owner.attachmentBusy = false;
  }

  if (editor !== owner || owner.closing) {
    for (const entry of accepted) if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
    return;
  }
  if (accepted.length === 0) {
    owner.errors.attachments = problems.join(' ');
    syncEditorDom();
    return;
  }

  const markers = accepted.map((entry) => `[${entry.filename}]`).join(' ');
  const pastedText = options.pasteText?.trim() ?? '';
  const insertion = pastedText && markers ? `${pastedText}\n${markers}` : (markers || pastedText);
  const inserted = insertPromptTextAtSelection(owner, insertion, start, end);
  if (!inserted.ok) {
    for (const entry of accepted) if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
    owner.errors.attachments = inserted.message ?? 'The prompt is full.';
    syncEditorDom();
    return;
  }

  for (const entry of accepted) {
    localAttachmentCounter += 1;
    owner.attachments.push({
      id: `local_${Date.now()}_${localAttachmentCounter}`,
      filename: entry.filename,
      mimeType: entry.mimeType,
      size: entry.size,
      pending: true,
      data: entry.data,
      ...(entry.previewUrl ? { previewUrl: entry.previewUrl } : {}),
    });
  }
  owner.errors.attachments = problems.length > 0 ? problems.join(' ') : undefined;
  syncEditorDom();
  scheduleEditorSave(0);
}

async function uploadEditorAttachment(
  e: EditorState,
  attachment: EditorAttachment,
): Promise<{ card: KanbanCard; attachment: CardAttachment }> {
  if (e.cardId === null || e.expectedRevision === null) throw new Error('This card is not ready for attachments yet.');
  if (!attachment.pending || !attachment.data) throw new Error('Attachment data is missing. Remove it and attach it again.');
  const cardPath = `/cards/${encodeURIComponent(e.cardId)}/attachments`;
  if (hostReady?.features?.serviceBytes === true) {
    let response;
    try {
      response = await host.serviceRequest({
        method: 'POST',
        path: cardPath,
        query: {
          filename: attachment.filename,
          mimeType: attachment.mimeType,
          expectedRevision: String(e.expectedRevision),
        },
        bytes: attachment.data,
      });
    } catch (error) {
      throw new ApiError(friendlyHostError(error, 'service'), 0, error instanceof HostRequestError ? error.code : 'HOST_ERROR');
    }
    const result = parseServiceResponse<{ card: KanbanCard; attachment: CardAttachment }>(response as { status: number; body: string });
    if (!result.card || !result.attachment) {
      throw new ApiError('The Kanban service returned an invalid attachment response.', 500, 'INVALID_RESPONSE');
    }
    return result;
  }
  if (attachment.data.byteLength > ATTACHMENT_FALLBACK_UPLOAD_MAX_BYTES) {
    throw new ApiError(
      'This OpenChamber cannot upload attachments larger than 32 KB. Update OpenChamber or choose a smaller file.',
      413,
      'ATTACHMENT_UPLOAD_UNSUPPORTED',
    );
  }
  return api<{ card: KanbanCard; attachment: CardAttachment }>('POST', cardPath, {
    filename: attachment.filename,
    mimeType: attachment.mimeType,
    expectedRevision: e.expectedRevision,
    dataBase64: bytesToBase64(attachment.data),
  });
}

function openNewCardEditor(): void {
  const project = defaultProjectForNewCard();
  const base = {
    title: '',
    prompt: '',
    projectId: project.id,
    projectLabel: project.label,
    model: null,
    variant: null,
    agent: null,
    attachments: [],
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
    variant: null,
    agent: '',
    attachments: [],
    removedAttachmentIds: [],
    attachmentBusy: false,
    errors: {},
    conflict: false,
    saving: false,
    pickingModel: false,
    closing: false,
    saveTimer: null,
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
      variant: card.variant,
      agent: card.agent,
      attachments: editorAttachmentsFromCard(card).map((attachment) => ({
        id: attachment.id,
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        size: attachment.size,
      })),
    },
    title: card.title,
    prompt: card.prompt,
    project,
    model: card.model ? { ...card.model } : null,
    variant: card.variant,
    agent: card.agent ?? '',
    attachments: editorAttachmentsFromCard(card),
    removedAttachmentIds: [],
    attachmentBusy: false,
    errors: {},
    conflict: false,
    saving: false,
    pickingModel: false,
    closing: false,
    saveTimer: null,
  };
  openEditorOverlay();
}

function editorLockedPromptText(state: EditorState): string | null {
  if (state.column === 'draft') return null;
  if (state.column === 'ready') return 'Locked. Move the card back to Draft to edit the prompt.';
  return 'Locked once work starts. Move the card back to Draft to edit it.';
}

function openEditorOverlay(): void {
  if (!editor) return;
  const e = editor;
  closeActiveMenu();
  closeEditorOverlay(false);
  editor = e;
  editorFocusReturn = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const editCard = e.mode === 'edit' && e.cardId
    ? board.state?.cards.find((entry) => entry.id === e.cardId) ?? null
    : null;
  const hidePrompt = Boolean(editCard?.imported);
  const titleEditable = e.column !== 'done';
  const promptEditable = e.column === 'draft';
  const projectEditable = e.column === 'draft' || e.column === 'ready';
  const modelAgentEditable = e.column === 'draft' || e.column === 'ready';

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
    class: 'text-input title-input',
    id: 'kb-title',
    type: 'text',
    placeholder: 'Session Title',
    'aria-label': 'Session Title',
    maxLength: TITLE_MAX,
    autocomplete: 'off',
    spellcheck: false,
    disabled: !titleEditable,
    onInput: (event) => {
      if (!editor) return;
      editor.title = (event.target as HTMLInputElement).value;
      clearEditorFieldError('title');
      scheduleEditorSave(EDITOR_SAVE_DELAY_MS);
    },
    onKeyDown: (event) => {
      if (event.key === 'Enter' && !event.isComposing && editor && !editor.closing) {
        event.preventDefault();
        void requestEditorSaveNow();
      }
    },
  });
  titleInput.value = e.title;
  const titleField = registerField(
    'title',
    h('div', { class: 'field title-field' }, titleInput, makeError('title')),
  );

  // Prompt
  const promptInput = h('textarea', {
    class: 'textarea-input prompt-textarea',
    id: 'kb-prompt',
    rows: 7,
    maxLength: PROMPT_MAX,
    placeholder: 'Describe the task, context, and what done looks like…',
    readOnly: !promptEditable,
    spellcheck: true,
    onPaste: (event) => handlePromptPaste(event),
    onInput: (event) => {
      if (!editor || editor.column !== 'draft') return;
      editor.prompt = (event.target as HTMLTextAreaElement).value;
      clearEditorFieldError('prompt');
      scheduleEditorSave(EDITOR_SAVE_DELAY_MS);
    },
    onKeyDown: (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && editor && !editor.closing) {
        event.preventDefault();
        void requestEditorSaveNow();
      }
    },
  });
  promptInput.value = e.prompt;
  const lockedPromptText = editorLockedPromptText(e);
  const promptHelp = lockedPromptText
    ? h(
        'p',
        { class: 'field-help prompt-lock-help' },
        icon('lock', 11),
        h('span', { text: lockedPromptText }),
      )
    : null;
  const attachmentsList = hidePrompt
    ? null
    : h('div', { class: 'attachment-list', role: 'list', 'aria-label': 'Attachments', hidden: true });

  // Attach and Dictate live in the prompt composer footer when the prompt can receive input.
  let attachBtn: HTMLButtonElement | null = null;
  let attachInput: HTMLInputElement | null = null;
  let dictationBtn: HTMLButtonElement | null = null;
  let dictationStatus: HTMLSpanElement | null = null;
  let dictationRow: HTMLDivElement | null = null;
  if (!hidePrompt && promptEditable) {
    attachInput = h('input', {
      class: 'attachment-input',
      type: 'file',
      multiple: true,
      hidden: true,
      tabIndex: -1,
      'aria-hidden': 'true',
      onChange: (event) => {
        const input = event.target as HTMLInputElement;
        const files = Array.from(input.files ?? []);
        input.value = '';
        void addAttachmentFiles(files);
      },
    });
    attachBtn = h(
      'button',
      {
        class: 'btn btn-sm btn-secondary attach-btn',
        type: 'button',
        onClick: () => {
          if (!editor || editor.column !== 'draft' || editor.closing || editor.attachmentBusy || !attachInput) return;
          attachInput.value = '';
          attachInput.click();
        },
      },
      icon('attachment', 13),
      h('span', { text: 'Attach' }),
    );
    dictationBtn = h(
      'button',
      {
        class: 'btn btn-sm btn-secondary dictation-btn',
        type: 'button',
        onClick: () => handleDictationButtonClick(),
      },
      icon('mic', 13),
      h('span', { text: 'Dictate' }),
    );
    dictationStatus = h('span', { class: 'dictation-status', role: 'status', 'aria-live': 'polite' });
    dictationRow = h('div', { class: 'dictation-row composer-tools prompt-tools-row' }, attachBtn, attachInput, dictationBtn, dictationStatus);
  }

  const composer = h(
    'div',
    { class: `composer${promptEditable ? '' : ' is-readonly'}` },
    promptInput,
    attachmentsList,
    dictationRow,
  );
  const promptField = registerField(
    'prompt',
    h(
      'div',
      { class: 'field prompt-field' },
      h('label', { class: 'field-label', htmlFor: 'kb-prompt', text: 'Prompt' }),
      composer,
      makeError('prompt'),
      makeError('attachments'),
      promptHelp,
    ),
  );

  // Project context chip sits under the title, with an Add project button beside it.
  const projectName = h('span', {
    class: 'project-pick-name',
    text: e.project.label || e.project.id,
    title: e.project.label || e.project.id,
  });
  const projectAddBtn = h(
    'button',
    {
      class: 'icon-btn project-add-btn',
      id: 'kb-add-project',
      type: 'button',
      disabled: !projectEditable,
      title: 'Add project',
      'aria-label': 'Add project',
      'aria-busy': 'false',
      onClick: () => void startProjectAdd(),
    },
    icon('plus', 14),
  );
  const projectTriggerBtn = h(
    'button',
    {
      class: 'project-pick',
      id: 'kb-project',
      type: 'button',
      disabled: !projectEditable,
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      onClick: () => openProjectEditorMenu(),
    },
    icon('folder', 13, 'project-pick-icon'),
    projectName,
    icon('chevron', 11, 'project-pick-chevron'),
  );
  const projectAddError = h('p', { class: 'field-error project-add-error', hidden: true });
  const projectField = registerField(
    'project',
    h(
      'div',
      { class: 'field project-field' },
      h('span', { class: 'micro project-label', text: 'Project' }),
      h('div', { class: 'project-picker-row' }, projectTriggerBtn, projectAddBtn),
      makeError('project'),
      projectAddError,
    ),
  );

  let modelValue: HTMLElement | null = null;
  let modelBadge: HTMLSpanElement | null = null;
  let modelChevron: HTMLSpanElement | null = null;
  let modelTriggerBtn: HTMLButtonElement | null = null;
  let modelResetBtn: HTMLButtonElement | null = null;
  let variantTriggerBtn: HTMLButtonElement | null = null;
  let variantValue: HTMLSpanElement | null = null;
  let variantBadge: HTMLSpanElement | null = null;
  let agentTriggerBtn: HTMLButtonElement | null = null;
  let agentValue: HTMLSpanElement | null = null;
  let agentBadge: HTMLSpanElement | null = null;

  const controls: HTMLElement[] = [];
  if (!hidePrompt) controls.push(promptField);

  if (modelAgentEditable) {
    agentValue = h('span', { class: 'value-text' });
    agentBadge = h('span', { class: 'badge config-badge', text: 'Default' });
    agentTriggerBtn = h(
      'button',
      {
        class: 'config-trigger select-trigger agent-trigger',
        id: 'kb-agent',
        type: 'button',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        onClick: () => openAgentMenu(),
      },
      h('span', { class: 'cell-top' }, h('span', { class: 'micro', text: 'Agent' }), agentBadge),
      h('span', { class: 'value' }, agentValue, icon('chevron', 12, 'cell-chevron')),
    );
    const agentCell = h('div', { class: 'config-cell select-cell' }, agentTriggerBtn);
    const agentField = registerField(
      'agent',
      h('div', { class: 'field config-field' }, agentCell, makeError('agent')),
    );

    modelValue = h('span', { class: 'model-value value-text' });
    modelBadge = h('span', { class: 'badge config-badge model-badge', text: 'Default' });
    modelChevron = h('span', { class: 'cell-chevron' }, icon('chevron', 12));
    modelTriggerBtn = h(
      'button',
      {
        class: 'config-trigger model-trigger',
        type: 'button',
        onClick: () => void chooseModelForEditor(),
      },
      h('span', { class: 'cell-top' }, h('span', { class: 'micro', text: 'Model' }), modelBadge),
      h('span', { class: 'value' }, modelValue, modelChevron),
    );
    modelResetBtn = h(
      'button',
      {
        class: 'icon-btn model-reset',
        type: 'button',
        hidden: true,
        'aria-label': 'Use default model',
        onClick: (event) => {
          event.stopPropagation();
          if (!editor || editor.pickingModel || editor.closing) return;
          editor.model = null;
          editor.errors.model = undefined;
          resetUnsupportedThinking(editor);
          syncEditorDom();
          scheduleEditorSave(0);
          editorView?.modelTriggerBtn?.focus();
        },
      },
      icon('refresh', 13),
    );
    const modelCell = h('div', { class: 'config-cell model-cell' }, modelTriggerBtn, modelResetBtn);
    const modelField = registerField(
      'model',
      h('div', { class: 'field config-field config-field-model' }, modelCell, makeError('model')),
    );

    variantValue = h('span', { class: 'value-text' });
    variantBadge = h('span', { class: 'badge config-badge', text: 'Default' });
    variantTriggerBtn = h(
      'button',
      {
        class: 'config-trigger select-trigger variant-trigger',
        id: 'kb-variant',
        type: 'button',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        onClick: () => openThinkingMenu(),
      },
      h('span', { class: 'cell-top' }, h('span', { class: 'micro', text: 'Thinking' }), variantBadge),
      h('span', { class: 'value' }, variantValue, icon('chevron', 12, 'cell-chevron')),
    );
    const variantCell = h('div', { class: 'config-cell select-cell' }, variantTriggerBtn);
    const variantField = registerField(
      'variant',
      h('div', { class: 'field config-field' }, variantCell, makeError('variant')),
    );

    controls.push(
      h(
        'div',
        { class: 'config-row', role: 'group', 'aria-label': 'Run settings' },
        agentField,
        modelField,
        variantField,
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

  const closeBtn = h(
    'button',
    { class: 'icon-btn', type: 'button', 'aria-label': 'Close editor', title: 'Close', onClick: () => void requestCloseEditor(true) },
    icon('close', 15),
  );

  const failedStart = Boolean(editCard && isFailedOrInterruptedStart(editCard));

  let retryBtn: HTMLButtonElement | null = null;
  const retryConfirmEl = failedStart
    ? h(
        'div',
        { class: 'card-confirm', role: 'alert', hidden: true },
        h('p', {
          text: 'Retry start? OpenChamber may already have created a session that this card never learned about. Check your sessions first — retrying can create another session.',
        }),
        h(
          'div',
          { class: 'card-confirm-actions' },
          h(
            'button',
            {
              class: 'btn btn-sm btn-primary',
              type: 'button',
              onClick: () => {
                if (!editor || editor.saving || editor.pickingModel) return;
                const card = board.state?.cards.find((entry) => entry.id === editor?.cardId);
                if (!card || !isFailedOrInterruptedStart(card)) {
                  closeEditorOverlay(false);
                  void reloadState();
                  return;
                }
                closeEditorOverlay(false);
                void handleRetryStart(card);
              },
            },
            h('span', { text: 'Retry start anyway' }),
          ),
          h(
            'button',
            {
              class: 'btn btn-sm btn-secondary',
              type: 'button',
              onClick: () => {
                if (retryConfirmEl) retryConfirmEl.hidden = true;
                retryBtn?.focus();
              },
            },
            h('span', { text: 'Cancel' }),
          ),
        ),
      )
    : null;

  // Deliberately a <div>, not a <form>: OpenChamber runs panels in a sandboxed
  // iframe with CSP `sandbox allow-scripts` and no allow-forms, so native form
  // submission (and its submit event) is blocked there. Edits auto-save via
  // debounced PATCH/POST calls; closing the dialog flushes pending changes.
  const dialog = h(
    'div',
    { class: 'dialog editor-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': e.mode === 'create' ? 'New card' : 'Edit card' },
    h('div', { class: 'dialog-head' }, titleField, closeBtn),
    h('div', { class: 'editor-context' }, projectField),
    h('div', { class: 'dialog-body' }, formError, ...controls, retryConfirmEl),
  );
  const openSessionBtn = editCard?.linkedSessionId
    ? h(
        'button',
        {
          class: 'btn btn-sm btn-secondary',
          type: 'button',
          onClick: () => {
            if (!editor || editor.saving || editor.pickingModel || editor.closing) return;
            const card = board.state?.cards.find((entry) => entry.id === editor?.cardId);
            if (!card || !card.linkedSessionId) return;
            closeEditorOverlay(false);
            void handleOpenSession(card);
          },
        },
        icon('open', 13),
        h('span', { text: 'Open session' }),
      )
    : null;
  retryBtn = failedStart
    ? h(
        'button',
        {
          class: 'btn btn-sm btn-secondary',
          type: 'button',
          title: 'Warns first: OpenChamber may already have created a session for the failed start.',
          onClick: () => {
            if (!editor || editor.saving || editor.pickingModel || editor.closing) return;
            if (retryConfirmEl) {
              retryConfirmEl.hidden = false;
              retryConfirmEl.scrollIntoView({ block: 'nearest' });
            }
          },
        },
        icon('retry', 13),
        h('span', { text: 'Retry start' }),
      )
    : null;
  const deleteBtn = e.mode === 'edit' && e.cardId
    ? h(
        'button',
        {
          class: 'btn btn-sm btn-ghost btn-danger-text editor-delete-btn',
          type: 'button',
          title: 'Delete this card. The OpenChamber session is not deleted.',
          onClick: () => {
            if (!editor || editor.saving || editor.pickingModel || editor.closing || !editor.cardId) return;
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
        icon('trash', 13),
        h('span', { text: 'Delete' }),
      )
    : null;
  const saveStateText = h('span', { class: 'save-state-text', text: 'Saved' });
  const saveState = h(
    'span',
    { class: 'editor-save-state', role: 'status', 'aria-live': 'polite' },
    icon('check', 12),
    saveStateText,
  );
  const footerLeft = h(
    'div',
    { class: 'dialog-foot-left' },
    openSessionBtn,
    retryBtn,
    e.mode === 'edit' ? saveState : null,
  );
  const footerRight = deleteBtn ? h('div', { class: 'dialog-foot-right' }, deleteBtn) : null;
  if (footerLeft.childNodes.length > 0 || footerRight) {
    dialog.append(h('div', { class: 'dialog-foot' }, footerLeft, footerRight));
  }

  const overlay = h('div', {
    class: 'overlay',
    onPointerDown: (event) => {
      if (event.target === overlay) void requestCloseEditor(true);
    },
  });
  overlay.append(dialog);
  overlayRoot.append(overlay);

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (closeActiveMenu(true)) return;
      if (dictation) {
        cancelDictation();
        return;
      }
      void requestCloseEditor(true);
      return;
    }
    if (event.key === 'Tab') {
      if (document.querySelector('.kb-menu')) return;
      trapFocus(event, dialog);
    }
  };
  window.addEventListener('keydown', onKeyDown, true);
  editorKeydown = onKeyDown;

  editorView = {
    overlay,
    dialog,
    titleInput,
    promptInput,
    attachmentsList,
    attachBtn,
    attachInput,
    attachmentsSignature: '',
    projectTriggerBtn,
    projectName,
    projectAddBtn,
    projectAddError,
    projectAddPhase: 'idle',
    modelValue,
    modelBadge,
    modelChevron,
    modelTriggerBtn,
    modelResetBtn,
    variantTriggerBtn,
    variantValue,
    variantBadge,
    agentTriggerBtn,
    agentValue,
    agentBadge,
    saveState,
    saveStateText,
    fieldWraps,
    errorEls,
    formError,
    formErrorText,
    reloadBtn,
    closeBtn,
    deleteBtn,
    openSessionBtn,
    retryBtn,
    dictationBtn,
    dictationStatus,
  };

  syncEditorDom();
  if (resetUnsupportedThinking(e)) {
    syncEditorDom();
    scheduleEditorSave(0);
  }
  titleInput.focus();
  if (e.mode === 'edit' && titleEditable) titleInput.select();
}

function syncProjectAddDom(): void {
  const view = editorView;
  const e = editor;
  if (!view || !e) return;
  const locked = e.closing;
  const editable = e.column === 'draft' || e.column === 'ready';
  const disabled = locked || !editable;
  const busy = view.projectAddPhase !== 'idle';
  view.projectAddBtn.disabled = disabled || busy;
  view.projectAddBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
  view.projectAddBtn.title = disabled
    ? e.column === 'done'
      ? 'Project is read-only on Done cards.'
      : 'Project locked once work starts.'
    : view.projectAddPhase === 'picking'
      ? 'Choosing folder…'
      : view.projectAddPhase === 'adding'
        ? 'Adding project…'
        : 'Add project';
  view.projectAddBtn.setAttribute('aria-label', view.projectAddBtn.title);
  clear(view.projectAddBtn);
  if (busy) {
    view.projectAddBtn.append(h('span', { class: 'mini-spinner', 'aria-hidden': 'true' }));
  } else {
    view.projectAddBtn.append(icon('plus', 14));
  }
  view.projectAddError.hidden = !view.projectAddError.textContent;
}

async function refreshProjectsAfterAdd(): Promise<void> {
  try {
    applyProjectsSnapshot(await host.listProjects());
  } catch {
    // Keep the current list; the add-project response still carries the new project.
  }
}

function resolveAddedProject(result: AddProjectResponse): ProjectScope | null {
  const directory = normalizeDirectoryPath(result.path || result.project?.directory || '');
  const match = projects.find(
    (entry) => (
      Boolean(result.project?.id) && entry.id === result.project?.id
    ) || (Boolean(directory) && normalizeDirectoryPath(entry.directory ?? '') === directory),
  );
  if (match) {
    return {
      id: match.id,
      label: match.name?.trim() || result.project?.label?.trim() || match.id,
    };
  }
  const fallbackId = result.project?.id?.trim();
  if (!fallbackId) return null;
  const label = result.project?.label?.trim()
    || result.path.replace(/\\/g, '/').split('/').filter(Boolean).pop()
    || fallbackId;
  const directoryPath = result.project?.directory || result.path;
  if (!projects.some((entry) => entry.id === fallbackId)) {
    projects = [...projects, { id: fallbackId, name: label, directory: directoryPath }];
    onProjectsChanged();
  }
  return { id: fallbackId, label };
}

async function waitForPickedFolder(e: EditorState, view: EditorView, pickId: string): Promise<string | null> {
  for (;;) {
    if (editor !== e || editorView !== view || e.closing) return null;
    const result = await api<PickProjectPollResponse>('GET', `/projects/pick/${encodeURIComponent(pickId)}`);
    if (result.status === 'picked') {
      const path = (result.path ?? '').trim();
      if (!path) throw new Error("The folder picker didn't return a folder.");
      return path;
    }
    if (result.status === 'cancelled') return null;
    if (editor !== e || editorView !== view || e.closing) return null;
  }
}

async function startProjectAdd(): Promise<void> {
  const e = editor;
  const view = editorView;
  if (!e || !view || e.closing || view.projectAddPhase !== 'idle') return;
  if (e.column !== 'draft' && e.column !== 'ready') return;
  closeActiveMenu();
  view.projectAddError.textContent = '';
  view.projectAddPhase = 'picking';
  syncEditorDom();
  try {
    const started = await api<PickProjectStartResponse>('POST', '/projects/pick', {});
    const requestedPath = await waitForPickedFolder(e, view, started.pickId);
    if (editor !== e || editorView !== view || e.closing) return;
    if (!requestedPath) {
      view.projectAddPhase = 'idle';
      syncEditorDom();
      if (view.projectAddBtn.isConnected) view.projectAddBtn.focus();
      return;
    }
    view.projectAddPhase = 'adding';
    syncEditorDom();
    const result = await api<AddProjectResponse>('POST', '/projects/add', { path: requestedPath });
    await refreshProjectsAfterAdd();
    if (editor !== e || editorView !== view || e.closing) return;
    view.projectAddPhase = 'idle';
    view.projectAddError.textContent = '';
    const scope = resolveAddedProject(result);
    if (scope) {
      if (e.project.id !== scope.id || e.project.label !== scope.label) {
        e.project = scope;
        e.errors.project = undefined;
        syncEditorDom();
        scheduleEditorSave(0);
      } else {
        syncEditorDom();
      }
      view.projectTriggerBtn.focus();
    } else {
      view.projectAddError.textContent = "OpenChamber added the folder, but this project isn't in the project list yet.";
      syncEditorDom();
      view.projectAddBtn.focus();
    }
  } catch (error) {
    if (editor !== e || editorView !== view) return;
    view.projectAddPhase = 'idle';
    view.projectAddError.textContent = errorText(error);
    syncEditorDom();
    if (view.projectAddBtn.isConnected) view.projectAddBtn.focus();
  }
}

function openProjectEditorMenu(): void {
  const e = editor;
  const trigger = editorView?.projectTriggerBtn;
  if (!e || !trigger || e.closing || trigger.disabled) return;
  const choices = getProjectChoices();
  const items: MenuItem[] = [];
  const stillExists = choices.some((choice) => choice.id === e.project.id);
  if (!stillExists) {
    items.push({
      id: e.project.id,
      label: `${e.project.label || e.project.id} (unavailable)`,
      icon: e.project.id === CHATS_SCOPE_ID ? 'chat' : 'folder',
      disabled: true,
    });
  }
  for (const choice of choices) {
    items.push({
      id: choice.id,
      label: choice.label,
      icon: choice.kind === 'chats' ? 'chat' : 'folder',
      checked: choice.id === e.project.id,
    });
  }
  toggleAnchoredMenu(trigger, items, {
    ariaLabel: 'Project',
    onPick: (id) => {
      const owner = editor;
      const choice = getProjectChoices().find((entry) => entry.id === id);
      if (!owner || owner.closing || !choice) return;
      const scope = scopeForChoice(choice);
      if (owner.project.id === scope.id && owner.project.label === scope.label) {
        editorView?.projectTriggerBtn.focus();
        return;
      }
      owner.project = scope;
      owner.errors.project = undefined;
      if (editorView) editorView.projectAddError.textContent = '';
      syncEditorDom();
      scheduleEditorSave(0);
      editorView?.projectTriggerBtn.focus();
    },
  });
}

function openAgentMenu(): void {
  const e = editor;
  const trigger = editorView?.agentTriggerBtn;
  if (!e || !trigger || e.closing || trigger.disabled) return;
  const current = normalizeAgent(e.agent);
  const agents = [...board.agents];
  if (current && !agents.includes(current)) agents.push(current);
  const items: MenuItem[] = [
    { id: '', label: 'Default', checked: current === null },
    ...agents.map((agent) => ({
      id: agent,
      label: agentDisplayName(agent),
      dotColor: agentDotColor(agent),
      checked: current === agent,
    })),
  ];
  toggleAnchoredMenu(trigger, items, {
    ariaLabel: 'Agent',
    onPick: (id) => {
      const owner = editor;
      if (!owner || owner.closing) return;
      owner.agent = id;
      owner.errors.agent = undefined;
      syncEditorDom();
      scheduleEditorSave(0);
      editorView?.agentTriggerBtn?.focus();
    },
  });
}

function openThinkingMenu(): void {
  const e = editor;
  const trigger = editorView?.variantTriggerBtn;
  if (!e || !trigger || e.closing || trigger.disabled) return;
  const current = normalizeVariant(e.variant);
  const state = thinkingStateForModel(e.model);
  let items: MenuItem[];
  if (!state.known) {
    const variants: string[] = [...VARIANT_OPTIONS];
    if (current && !variants.includes(current)) variants.push(current);
    items = [
      { id: '', label: 'default', checked: current === null },
      ...variants.map((variant) => ({
        id: variant,
        label: variant.toLowerCase(),
        checked: current === variant,
      })),
    ];
  } else {
    const explicitSupported = current !== null && state.variants.includes(current);
    items = [
      { id: '', label: 'default', checked: !explicitSupported },
      ...state.variants.map((variant) => ({
        id: variant,
        label: variant.toLowerCase(),
        checked: explicitSupported && current === variant,
      })),
    ];
    if (state.variants.length === 0) {
      items.push({ id: '__no_thinking__', label: 'No thinking levels for this model', disabled: true });
    }
  }
  toggleAnchoredMenu(trigger, items, {
    ariaLabel: 'Thinking',
    onPick: (id) => {
      const owner = editor;
      if (!owner || owner.closing) return;
      owner.variant = normalizeVariant(id);
      owner.errors.variant = undefined;
      syncEditorDom();
      scheduleEditorSave(0);
      editorView?.variantTriggerBtn?.focus();
    },
  });
}

function closeEditorOverlay(restoreFocus = true): void {
  closeActiveMenu();
  cancelDictation();
  releaseEditorPendingPreviews(editor);
  if (editor && editor.saveTimer !== null) {
    window.clearTimeout(editor.saveTimer);
    editor.saveTimer = null;
  }
  editorSavePromise = null;
  editorSaveRequested = false;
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
  for (const field of ['title', 'prompt', 'attachments', 'project', 'model', 'variant', 'agent'] as const) {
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
          ? view.projectTriggerBtn
          : field === 'model'
            ? view.modelTriggerBtn
            : field === 'variant'
              ? view.variantTriggerBtn
              : field === 'agent'
                ? view.agentTriggerBtn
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
  const locked = e.closing;
  const titleEditable = e.column !== 'done';
  const promptEditable = e.column === 'draft';
  const projectEditable = e.column === 'draft' || e.column === 'ready';
  const modelAgentEditable = e.column === 'draft' || e.column === 'ready';

  if (view.titleInput.value !== e.title) view.titleInput.value = e.title;
  view.titleInput.disabled = locked || !titleEditable;
  if (view.promptInput.value !== e.prompt) view.promptInput.value = e.prompt;
  view.promptInput.readOnly = !promptEditable || locked;

  const projectDisabled = locked || !projectEditable || view.projectAddPhase !== 'idle';
  const projectText = `${e.project.label || e.project.id}${isProjectUnavailable(e.project.id) ? ' (unavailable)' : ''}`;
  view.projectTriggerBtn.disabled = projectDisabled;
  view.projectTriggerBtn.classList.toggle('is-disabled', projectDisabled);
  view.projectTriggerBtn.title = projectDisabled
    ? view.projectAddPhase === 'picking'
      ? 'Choosing project folder…'
      : view.projectAddPhase === 'adding'
        ? 'Adding project…'
        : e.column === 'done'
          ? 'Project is read-only on Done cards.'
          : 'Project locked once work starts.'
    : 'Change project';
  view.projectTriggerBtn.setAttribute('aria-label', `Choose project. Current: ${projectText}`);
  if (view.projectName) {
    view.projectName.textContent = projectText;
    view.projectName.title = projectText;
  }
  const projectIconEl = view.projectTriggerBtn.querySelector<HTMLSpanElement>('.project-pick-icon');
  const projectIconKind: IconName = e.project.id === CHATS_SCOPE_ID ? 'chat' : 'folder';
  if (projectIconEl && projectIconEl.dataset.kind !== projectIconKind) {
    projectIconEl.innerHTML = icon(projectIconKind, 13).innerHTML;
    projectIconEl.dataset.kind = projectIconKind;
  }
  syncProjectAddDom();
  view.promptInput.closest('.composer')?.classList.toggle('is-readonly', !promptEditable || locked);

  if (modelAgentEditable) {
    const pickerAvailable = hostReady?.features?.modelPicker === true;
    const combinedModel = modelLabel(e.model, e.variant);
    const baseModel = modelBaseLabel(e.model);
    const modelIsOverride = e.model !== null;
    if (view.modelValue) {
      renderModelValue(view.modelValue, baseModel);
      view.modelValue.classList.toggle('is-override', modelIsOverride);
      view.modelValue.title = modelIsOverride ? combinedModel : `OpenChamber default: ${combinedModel}`;
    }
    if (view.modelBadge) view.modelBadge.hidden = modelIsOverride;
    if (view.modelTriggerBtn) {
      view.modelTriggerBtn.disabled = e.pickingModel || locked || !pickerAvailable;
      view.modelTriggerBtn.title = pickerAvailable
        ? modelIsOverride
          ? `Current model: ${combinedModel}`
          : `OpenChamber default: ${combinedModel}`
        : 'The model picker is not available in this version of OpenChamber.';
      const defaultLabel = defaultModelText();
      const currentModelLabel = modelIsOverride
        ? baseModel
        : defaultLabel === 'OpenChamber default'
          ? 'OpenChamber default'
          : `OpenChamber default (${defaultLabel})`;
      view.modelTriggerBtn.setAttribute('aria-label', `Choose model. Current: ${currentModelLabel}`);
      const modelCell = view.modelTriggerBtn.closest('.config-cell');
      modelCell?.classList.toggle('is-disabled', locked || !pickerAvailable);
      modelCell?.classList.toggle('is-busy', e.pickingModel);
    }
    if (view.modelResetBtn) {
      view.modelResetBtn.hidden = !modelIsOverride;
      view.modelResetBtn.disabled = e.pickingModel || locked;
      view.modelResetBtn.title = `Use OpenChamber's default (${defaultModelText()})`;
    }
    if (view.modelChevron) {
      clear(view.modelChevron);
      if (e.pickingModel) {
        view.modelChevron.append(h('span', { class: 'mini-spinner', 'aria-hidden': 'true' }));
      } else {
        view.modelChevron.append(icon('chevron', 12));
      }
    }
    if (view.variantTriggerBtn) {
      const variant = normalizeVariant(e.variant);
      const thinkingState = thinkingStateForModel(e.model);
      const explicitSupported = thinkingExplicitSupported(e.model, variant);
      const variantText = effectiveThinkingLabel(e.model, variant);
      if (view.variantValue) {
        view.variantValue.textContent = variantText;
        view.variantValue.title = !thinkingState.known
          ? `OpenChamber default: ${variantText}`
          : thinkingState.variants.length === 0
            ? 'This model has no thinking levels.'
            : explicitSupported
              ? `Thinking: ${variantText}`
              : `OpenChamber default: ${variantText}`;
      }
      if (view.variantBadge) view.variantBadge.hidden = explicitSupported;
      view.variantTriggerBtn.disabled = locked;
      const defaultSuffix = !explicitSupported && variantText !== 'default' ? ' (OpenChamber default)' : '';
      view.variantTriggerBtn.setAttribute('aria-label', `Choose thinking level. Current: ${variantText}${defaultSuffix}`);
      view.variantTriggerBtn.closest('.config-cell')?.classList.toggle('is-disabled', locked);
    }
    if (view.agentTriggerBtn) {
      const agent = normalizeAgent(e.agent);
      const agentText = agentCellLabel(agent);
      if (view.agentValue) {
        view.agentValue.textContent = agentText;
        view.agentValue.title = agent
          ? agentDisplayName(agent)
          : board.defaults.agent
            ? `OpenChamber default: ${agentDisplayName(board.defaults.agent)}`
            : 'OpenChamber default';
      }
      if (view.agentBadge) view.agentBadge.hidden = agent !== null;
      view.agentTriggerBtn.disabled = locked;
      view.agentTriggerBtn.setAttribute(
        'aria-label',
        `Choose agent. Current: ${agentText}${agent === null ? ' (OpenChamber default)' : ''}`,
      );
      view.agentTriggerBtn.closest('.config-cell')?.classList.toggle('is-disabled', locked);
    }
  }

  if (view.saveState && view.saveStateText) {
    const hasErrors = Object.values(e.errors).some((message) => Boolean(message));
    const failed = !e.saving && hasErrors;
    view.saveState.classList.toggle('is-saving', e.saving);
    view.saveState.classList.toggle('is-error', failed);
    view.saveStateText.textContent = e.saving ? 'Saving…' : failed ? 'Not saved' : 'Saved';
  }

  view.closeBtn.disabled = locked || e.pickingModel || view.projectAddPhase !== 'idle';
  for (const actionBtn of [view.openSessionBtn, view.retryBtn, view.deleteBtn]) {
    if (actionBtn) actionBtn.disabled = e.saving || e.pickingModel || view.projectAddPhase !== 'idle' || locked;
  }
  syncDictationDom();
  syncAttachmentDom();
  refreshEditorErrors();
}

async function chooseModelForEditor(): Promise<void> {
  const e = editor;
  if (!e || e.pickingModel || e.closing) return;
  if (hostReady?.features?.modelPicker !== true) {
    e.errors.model = "The model picker isn't available in this version of OpenChamber.";
    refreshEditorErrors();
    return;
  }
  e.pickingModel = true;
  e.errors.model = undefined;
  syncEditorDom();
  let pickedModel = false;
  try {
    const picked = await host.pickModel({ ...(e.model ? { current: e.model } : {}) });
    if (editor !== e) return;
    if (picked) {
      e.model = { providerID: picked.providerID, modelID: picked.modelID };
      e.errors.model = undefined;
      resetUnsupportedThinking(e);
      pickedModel = true;
    }
  } catch (error) {
    if (editor !== e) return;
    e.errors.model = friendlyHostError(error, 'pickModel');
  } finally {
    if (editor === e) {
      e.pickingModel = false;
      syncEditorDom();
      if (pickedModel) scheduleEditorSave(0);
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
  if (e.column === 'draft' || e.column === 'ready') {
    if (e.agent.trim().length > AGENT_MAX) errors.agent = `Agent must be at most ${AGENT_MAX} characters.`;
  }
  return errors;
}

function syncEditorFieldsFromState(): void {
  if (!editor || !editorView) return;
  const view = editorView;
  view.titleInput.value = editor.title;
  view.promptInput.value = editor.prompt;
  if (resetUnsupportedThinking(editor)) scheduleEditorSave(0);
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
  cancelDictation();
  releaseEditorPendingPreviews(editor);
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
      variant: card.variant,
      agent: card.agent,
      attachments: editorAttachmentsFromCard(card).map((attachment) => ({
        id: attachment.id,
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        size: attachment.size,
      })),
    },
    title: card.title,
    prompt: card.prompt,
    project,
    model: card.model ? { ...card.model } : null,
    variant: card.variant,
    agent: card.agent ?? '',
    attachments: editorAttachmentsFromCard(card),
    removedAttachmentIds: [],
    attachmentBusy: false,
    errors: {},
    conflict: false,
    saving: false,
    pickingModel: false,
    closing: false,
    saveTimer: null,
  };
  // The dialog layout depends on the column (editable model/agent vs locked
  // fields), so rebuild it when the column changed; otherwise refresh values in place.
  if (previousColumn !== card.column) {
    openEditorOverlay();
  } else {
    syncEditorFieldsFromState();
    editorView?.titleInput.focus();
  }
}

// ---------------------------------------------------------------------------
// Editor auto-save
// ---------------------------------------------------------------------------

function editorChanges(e: EditorState): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  if (e.column !== 'done' && e.title.trim() !== e.original.title) changes.title = e.title.trim();
  if (e.column === 'draft' && e.prompt !== e.original.prompt) changes.prompt = e.prompt;
  if ((e.column === 'draft' || e.column === 'ready') && (e.project.id !== e.original.projectId || e.project.label !== e.original.projectLabel)) {
    changes.project = { id: e.project.id, label: e.project.label };
  }
  if ((e.column === 'draft' || e.column === 'ready') && !modelRefsEqual(e.model, e.original.model)) {
    changes.model = e.model ? { providerID: e.model.providerID, modelID: e.model.modelID } : null;
  }
  if ((e.column === 'draft' || e.column === 'ready') && normalizeVariant(e.variant) !== normalizeVariant(e.original.variant)) {
    changes.variant = normalizeVariant(e.variant);
  }
  if ((e.column === 'draft' || e.column === 'ready') && normalizeAgent(e.agent) !== normalizeAgent(e.original.agent ?? '')) {
    changes.agent = normalizeAgent(e.agent);
  }
  return changes;
}

function applySavedCardToEditor(e: EditorState, card: KanbanCard): void {
  const project = { ...card.project };
  const savedAttachments = card.attachments ?? [];
  const savedById = new Map(savedAttachments.map((attachment) => [attachment.id, attachment]));
  e.expectedRevision = card.revision;
  e.column = card.column;
  e.original = {
    title: card.title,
    prompt: card.prompt,
    projectId: project.id,
    projectLabel: project.label,
    model: card.model ? { ...card.model } : null,
    variant: card.variant,
    agent: card.agent,
    attachments: savedAttachments.map((attachment) => ({ ...attachment })),
  };

  // Keep attachments that were added while this save was in flight, refresh
  // saved metadata, and drop anything the server no longer has.
  const merged: EditorAttachment[] = [];
  const seen = new Set<string>();
  for (const attachment of e.attachments) {
    if (attachment.pending) {
      merged.push(attachment);
      continue;
    }
    const saved = savedById.get(attachment.id);
    if (saved) {
      merged.push({ ...saved, pending: false });
      seen.add(saved.id);
    }
  }
  for (const saved of savedAttachments) {
    if (!seen.has(saved.id)) merged.push({ ...saved, pending: false });
  }
  e.attachments = merged;
  e.removedAttachmentIds = e.removedAttachmentIds.filter((id) => savedById.has(id));
}

function scheduleEditorSave(delay: number): void {
  const e = editor;
  if (!e || e.closing) return;
  if (e.saveTimer !== null) window.clearTimeout(e.saveTimer);
  e.saveTimer = window.setTimeout(() => {
    if (editor !== e) return;
    e.saveTimer = null;
    void requestEditorSaveNow();
  }, delay);
}

function requestEditorSaveNow(): Promise<boolean> {
  editorSaveRequested = true;
  if (editorSavePromise) return editorSavePromise;
  const run = (async (): Promise<boolean> => {
    let ok = true;
    for (;;) {
      editorSaveRequested = false;
      const e = editor;
      if (!e) break;
      ok = await performEditorSave(e);
      if (!ok) break;
      if (!editorSaveRequested) break;
    }
    return ok;
  })();
  editorSavePromise = run;
  const clear = (): void => {
    if (editorSavePromise === run) editorSavePromise = null;
  };
  run.then(clear, clear);
  return run;
}

async function performEditorSave(e: EditorState): Promise<boolean> {
  if (editor !== e) return true;
  if (e.saveTimer !== null) {
    window.clearTimeout(e.saveTimer);
    e.saveTimer = null;
  }
  const errors = validateEditor(e);
  if (Object.keys(errors).length > 0) {
    e.errors = errors;
    e.conflict = false;
    syncEditorDom();
    return false;
  }
  const pendingUploads = (): EditorAttachment[] => e.attachments.filter((attachment) => attachment.pending && attachment.data);
  if (e.mode === 'create') {
    if (!e.title.trim() && !e.prompt.trim() && e.attachments.length === 0) return true;
  } else {
    if (e.cardId === null || e.expectedRevision === null) return true;
    if (
      Object.keys(editorChanges(e)).length === 0
      && pendingUploads().length === 0
      && e.removedAttachmentIds.length === 0
    ) {
      return true;
    }
  }

  e.saving = true;
  e.errors = {};
  e.conflict = false;
  syncEditorDom();
  try {
    let latestCard: KanbanCard | null = null;
    if (e.mode === 'create') {
      const res = await api<{ card: KanbanCard }>('POST', '/cards', {
        title: e.title,
        prompt: e.prompt,
        project: { id: e.project.id, label: e.project.label },
        model: e.model ? { providerID: e.model.providerID, modelID: e.model.modelID } : null,
        variant: normalizeVariant(e.variant),
        agent: normalizeAgent(e.agent),
      });
      if (editor !== e) return true;
      e.mode = 'edit';
      e.cardId = res.card.id;
      e.expectedRevision = res.card.revision;
      e.column = res.card.column;
      latestCard = res.card;
    } else {
      const changes = editorChanges(e);
      if (Object.keys(changes).length > 0) {
        const res = await api<{ card: KanbanCard }>('PATCH', `/cards/${encodeURIComponent(e.cardId!)}`, {
          expectedRevision: e.expectedRevision,
          ...changes,
        });
        if (editor !== e) return true;
        latestCard = res.card;
        e.expectedRevision = res.card.revision;
        e.column = res.card.column;
        // Keep pending attachments in the editor; only refresh saved fields for
        // the next change comparison.
        e.original = {
          ...e.original,
          title: res.card.title,
          prompt: res.card.prompt,
          projectId: res.card.project.id,
          projectLabel: res.card.project.label,
          model: res.card.model ? { ...res.card.model } : null,
          variant: res.card.variant,
          agent: res.card.agent,
        };
      }
    }

    // Upload attachments added since the last save. Each upload is its own
    // small revision bump so a failure leaves earlier uploads saved.
    for (const pending of pendingUploads()) {
      const uploaded = await uploadEditorAttachment(e, pending);
      if (editor !== e) return true;
      latestCard = uploaded.card;
      e.expectedRevision = uploaded.card.revision;
      e.column = uploaded.card.column;
      const index = e.attachments.indexOf(pending);
      if (index >= 0) {
        const localPreview = pending.previewUrl;
        if (localPreview) {
          dropAttachmentPreview(uploaded.attachment.id);
          attachmentPreviewCache.set(uploaded.attachment.id, localPreview);
        }
        e.attachments[index] = { ...uploaded.attachment, pending: false };
      } else {
        // Removed while the upload was in flight: delete the uploaded copy.
        dropAttachmentPreview(uploaded.attachment.id);
        if (pending.previewUrl) URL.revokeObjectURL(pending.previewUrl);
        const removed = await api<{ card: KanbanCard }>(
          'DELETE',
          `/cards/${encodeURIComponent(e.cardId!)}/attachments/${encodeURIComponent(uploaded.attachment.id)}`,
          { expectedRevision: e.expectedRevision },
        );
        if (editor !== e) return true;
        latestCard = removed.card;
        e.expectedRevision = removed.card.revision;
        e.column = removed.card.column;
      }
    }

    // Delete saved attachments the user removed.
    while (e.removedAttachmentIds.length > 0) {
      const attachmentId = e.removedAttachmentIds[0]!;
      const removed = await api<{ card: KanbanCard }>(
        'DELETE',
        `/cards/${encodeURIComponent(e.cardId!)}/attachments/${encodeURIComponent(attachmentId)}`,
        { expectedRevision: e.expectedRevision },
      );
      if (editor !== e) return true;
      e.removedAttachmentIds = e.removedAttachmentIds.filter((id) => id !== attachmentId);
      latestCard = removed.card;
      e.expectedRevision = removed.card.revision;
      e.column = removed.card.column;
    }

    if (latestCard && editor === e) {
      applySavedCardToEditor(e, latestCard);
      syncEditorDom();
    }
  } catch (error) {
    const apiError = error instanceof ApiError ? error : null;
    if (editor === e) {
      if (e.saveTimer !== null) {
        window.clearTimeout(e.saveTimer);
        e.saveTimer = null;
      }
      e.errors = { form: errorText(error) };
      e.conflict = Boolean(
        apiError && (apiError.code === 'REVISION_CONFLICT' || apiError.code === 'CARD_LOCKED' || apiError.code === 'NOT_FOUND'),
      );
    }
    if (apiError && ((editor === e && e.conflict) || apiError.status === 0)) await reloadState();
    return false;
  } finally {
    if (editor === e) {
      e.saving = false;
      syncEditorDom();
    }
  }
  if (editor === e) await reloadState();
  return true;
}

async function requestCloseEditor(restoreFocus = true): Promise<void> {
  const e = editor;
  if (!e || e.closing || e.pickingModel) return;
  if (editorView && editorView.projectAddPhase !== 'idle') return;
  if (dictation) cancelDictation();
  e.closing = true;
  syncEditorDom();
  const ok = await requestEditorSaveNow();
  if (editor !== e) return;
  if (!ok) {
    e.closing = false;
    syncEditorDom();
    return;
  }
  closeEditorOverlay(restoreFocus);
}

// ---------------------------------------------------------------------------
// Prompt dictation
// ---------------------------------------------------------------------------

function friendlyMicrophoneError(error: unknown): string {
  if (error instanceof HostRequestError) {
    switch (error.code) {
      case 'UNSUPPORTED':
        return 'This OpenChamber cannot share the microphone with extensions.';
      case 'DENIED':
        return 'Microphone access was denied. Allow OpenChamber to use the microphone and try again.';
      case 'NOT_FOUND':
        return 'No microphone was found. Connect one and try again.';
      case 'NOT_GRANTED':
        return 'Microphone access is not approved for Kanban Board. Approve Microphone in Settings → Extensions, then reload the extension.';
      case 'HOST_REJECTED':
        return "OpenChamber couldn't open the microphone right now. Try again.";
      case 'DISABLED':
        return 'Kanban Board is paused in Settings → Extensions.';
      case 'HOST_UNAVAILABLE':
        return 'OpenChamber is not available right now.';
      default:
        return error.message || 'OpenChamber could not open the microphone.';
    }
  }
  return errorText(error);
}

function dictationElapsedLabel(startedAt: number): string {
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

function syncDictationDom(): void {
  if (!editorView) return;
  const view = editorView;
  const btn = view.dictationBtn;
  const statusEl = view.dictationStatus;
  if (!btn || !statusEl) return;

  const e = editor;
  const active = dictation && e && dictation.owner === e ? dictation : null;
  const hostCanMic = hostReady?.features?.microphone === true;

  clear(btn);
  btn.classList.toggle('is-recording', active?.phase === 'recording');
  let statusText = '';
  let statusError = false;
  let statusListening = false;

  if (!active) {
    btn.disabled = !e || e.closing || e.pickingModel || !hostCanMic;
    btn.title = hostCanMic
      ? 'Start dictation — speak, then press again to add the transcript to the prompt'
      : 'This OpenChamber cannot share the microphone with extensions.';
    btn.setAttribute('aria-label', 'Start dictation');
    btn.setAttribute('aria-pressed', 'false');
    btn.append(icon('mic', 13), h('span', { text: 'Dictate' }));
    if (dictationNotice) {
      statusText = dictationNotice.text;
      statusError = dictationNotice.tone === 'error';
    }
  } else if (active.phase === 'starting') {
    btn.disabled = true;
    btn.title = 'Waiting for the microphone…';
    btn.setAttribute('aria-label', 'Starting dictation');
    btn.setAttribute('aria-pressed', 'false');
    btn.append(h('span', { class: 'mini-spinner', 'aria-hidden': 'true' }), h('span', { text: 'Starting…' }));
    statusText = 'Waiting for microphone…';
  } else if (active.phase === 'recording') {
    btn.disabled = !e || e.closing;
    btn.title = 'Stop and transcribe into the prompt';
    btn.setAttribute('aria-label', 'Stop dictation and transcribe');
    btn.setAttribute('aria-pressed', 'true');
    btn.append(icon('stop', 12), h('span', { text: 'Stop dictation' }));
    statusText = `Listening… ${dictationElapsedLabel(active.startedAt)}`;
    statusListening = true;
  } else {
    btn.disabled = true;
    btn.title = 'Transcribing…';
    btn.setAttribute('aria-label', 'Transcribing dictation');
    btn.setAttribute('aria-pressed', 'false');
    btn.append(h('span', { class: 'mini-spinner', 'aria-hidden': 'true' }), h('span', { text: 'Transcribing…' }));
    statusText = 'Transcribing with OpenChamber…';
  }

  statusEl.className = `dictation-status${statusError ? ' is-error' : ''}`;
  clear(statusEl);
  if (statusText) {
    if (statusListening) statusEl.append(h('span', { class: 'dictation-dot', 'aria-hidden': 'true' }));
    statusEl.append(h('span', { text: statusText }));
  }
  statusEl.hidden = !statusText;
}

function releaseDictationCapture(session: DictationState): void {
  if (session.timer !== null) {
    window.clearInterval(session.timer);
    session.timer = null;
  }
  if (session.stopEndedListener) {
    try {
      session.stopEndedListener();
    } catch {
      // ignore
    }
    session.stopEndedListener = null;
  }
  if (session.processor) {
    session.processor.onaudioprocess = null;
    try {
      session.processor.disconnect();
    } catch {
      // ignore
    }
    session.processor = null;
  }
  if (session.source) {
    try {
      session.source.disconnect();
    } catch {
      // ignore
    }
    session.source = null;
  }
  if (session.sink) {
    try {
      session.sink.disconnect();
    } catch {
      // ignore
    }
    session.sink = null;
  }
  if (session.context) {
    const context = session.context;
    session.context = null;
    void context.close().catch(() => undefined);
  }
  if (session.mic) {
    const mic = session.mic;
    session.mic = null;
    try {
      mic.close();
    } catch {
      // ignore
    }
  }
}

function cancelDictation(): void {
  const session = dictation;
  dictation = null;
  dictationNotice = null;
  if (session) releaseDictationCapture(session);
  syncDictationDom();
}

function handleDictationButtonClick(): void {
  const owner = editor;
  if (!owner || owner.closing || owner.pickingModel) return;
  if (dictation) {
    if (dictation.owner === owner && dictation.phase === 'recording') {
      void stopDictationAndTranscribe();
    }
    return;
  }
  void startDictation(owner);
}

async function startDictation(owner: EditorState): Promise<void> {
  if (dictation || editor !== owner || owner.column !== 'draft' || owner.closing) return;
  dictationNotice = null;
  if (hostReady?.features?.microphone !== true) {
    dictationNotice = { tone: 'error', text: 'This OpenChamber cannot share the microphone with extensions.' };
    syncDictationDom();
    return;
  }

  let context: AudioContext;
  try {
    context = new AudioContext();
  } catch {
    dictationNotice = { tone: 'error', text: "This frame can't capture audio right now." };
    syncDictationDom();
    return;
  }

  const session: DictationState = {
    owner,
    phase: 'starting',
    mic: null,
    context,
    source: null,
    processor: null,
    sink: null,
    inputRate: context.sampleRate || 48000,
    chunks: [],
    sampleCount: 0,
    startedAt: 0,
    timer: null,
    stopEndedListener: null,
  };
  dictation = session;
  // Create/resume the capture context inside the click so autoplay allows it.
  void context.resume().catch(() => undefined);
  syncDictationDom();

  let mic: GuestMicrophone;
  try {
    mic = await host.openMicrophone();
  } catch (error) {
    if (dictation === session) {
      releaseDictationCapture(session);
      dictation = null;
      dictationNotice = { tone: 'error', text: friendlyMicrophoneError(error) };
      syncDictationDom();
    }
    return;
  }

  if (dictation !== session || editor !== owner || owner.closing) {
    try {
      mic.close();
    } catch {
      // ignore
    }
    releaseDictationCapture(session);
    return;
  }

  session.mic = mic;
  session.stopEndedListener = mic.onEnded((reason) => {
    if (dictation !== session) return;
    releaseDictationCapture(session);
    dictation = null;
    dictationNotice = {
      tone: 'error',
      text: reason === 'revoked' ? 'Microphone access was withdrawn.' : 'The microphone disconnected.',
    };
    syncDictationDom();
  });

  try {
    const audioContext = session.context;
    if (!audioContext) throw new Error('Audio capture is not available.');
    session.inputRate = audioContext.sampleRate || 48000;
    const source = audioContext.createMediaStreamSource(mic.stream);
    const processor = audioContext.createScriptProcessor(4096, 1, 1);
    processor.onaudioprocess = (event) => {
      if (dictation !== session || session.phase !== 'recording') return;
      const input = event.inputBuffer.getChannelData(0);
      if (input.length === 0) return;
      session.chunks.push(new Float32Array(input));
      session.sampleCount += input.length;
    };
    const sink = audioContext.createGain();
    sink.gain.value = 0;
    source.connect(processor);
    processor.connect(sink);
    sink.connect(audioContext.destination);
    session.source = source;
    session.processor = processor;
    session.sink = sink;
    session.phase = 'recording';
    session.startedAt = Date.now();
    session.timer = window.setInterval(() => {
      if (dictation !== session || session.phase !== 'recording') return;
      if (Date.now() - session.startedAt >= MAX_DICTATION_MS) {
        void stopDictationAndTranscribe();
        return;
      }
      syncDictationDom();
    }, 250);
    syncDictationDom();
  } catch (error) {
    releaseDictationCapture(session);
    dictation = null;
    dictationNotice = { tone: 'error', text: `Could not start audio capture: ${errorText(error)}` };
    syncDictationDom();
  }
}

function pcm16FromFloatChunks(chunks: Float32Array[], inputRate: number, targetRate = 16000): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const merged = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  const safeRate = inputRate > 0 ? inputRate : 48000;
  const step = safeRate / targetRate;
  const outCount = Math.max(1, Math.floor(total / step));
  const pcm = new Uint8Array(new ArrayBuffer(outCount * 2));
  const view = new DataView(pcm.buffer);
  for (let index = 0; index < outCount; index += 1) {
    const position = index * step;
    const i0 = Math.min(total - 1, Math.floor(position));
    const i1 = Math.min(total - 1, i0 + 1);
    const fraction = position - i0;
    const s0 = merged[i0] ?? 0;
    const s1 = merged[i1] ?? s0;
    const sample = s0 + (s1 - s0) * fraction;
    const clamped = sample < -1 ? -1 : sample > 1 ? 1 : sample;
    view.setInt16(index * 2, Math.round(clamped * 32767), true);
  }
  return pcm;
}

function insertTranscriptIntoPrompt(owner: EditorState, rawText: string): { ok: boolean; message?: string } {
  const view = editorView;
  if (editor !== owner || owner.column !== 'draft' || !view || owner.closing) {
    return { ok: false, message: 'The prompt is no longer editable.' };
  }
  const text = rawText.trim();
  if (!text) return { ok: false, message: 'No speech detected.' };
  const input = view.promptInput;
  const current = owner.prompt;
  let start = input.selectionStart;
  let end = input.selectionEnd;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > current.length) {
    start = current.length;
    end = current.length;
  }
  const before = current.slice(0, start);
  const after = current.slice(end);
  const lead = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const trail = after.length > 0 && !/^\s/.test(after) ? ' ' : '';
  const available = PROMPT_MAX - before.length - after.length;
  if (available <= 0) return { ok: false, message: 'The prompt is full — the transcript was not added.' };
  let inserted = `${lead}${text}${trail}`;
  if (inserted.length > available) inserted = inserted.slice(0, available).trimEnd();
  if (!inserted.trim()) return { ok: false, message: 'The prompt is full — the transcript was not added.' };
  const next = before + inserted + after;
  owner.prompt = next;
  input.value = next;
  const caret = before.length + inserted.length;
  input.focus();
  input.setSelectionRange(caret, caret);
  clearEditorFieldError('prompt');
  scheduleEditorSave(0);
  return { ok: true };
}

async function stopDictationAndTranscribe(): Promise<void> {
  const session = dictation;
  if (!session || session.phase !== 'recording') return;
  const owner = session.owner;
  session.phase = 'transcribing';
  releaseDictationCapture(session);
  syncDictationDom();

  const durationMs = session.inputRate > 0 ? (session.sampleCount / session.inputRate) * 1000 : 0;
  const chunks = session.chunks;
  session.chunks = [];
  if (session.sampleCount === 0 || durationMs < MIN_DICTATION_MS) {
    if (dictation === session) {
      dictation = null;
      dictationNotice = { tone: 'error', text: 'Recording was too short — press Dictate and speak a little longer.' };
      syncDictationDom();
    }
    return;
  }

  let pcm: Uint8Array<ArrayBuffer>;
  try {
    pcm = pcm16FromFloatChunks(chunks, session.inputRate, 16000);
  } catch (error) {
    if (dictation === session) {
      dictation = null;
      dictationNotice = { tone: 'error', text: `Could not prepare the recording: ${errorText(error)}` };
      syncDictationDom();
    }
    return;
  }

  try {
    const result = await transcribeDictationAudio(pcm);
    if (dictation !== session || editor !== owner) return;
    dictation = null;
    const text = typeof result.text === 'string' ? result.text.trim() : '';
    if (!text) {
      dictationNotice = { tone: 'info', text: 'No speech detected. Try again closer to the microphone.' };
      syncDictationDom();
      return;
    }
    const inserted = insertTranscriptIntoPrompt(owner, text);
    dictationNotice = inserted.ok ? null : { tone: 'error', text: inserted.message ?? 'The transcript could not be added.' };
    syncDictationDom();
  } catch (error) {
    if (dictation !== session || editor !== owner) return;
    dictation = null;
    dictationNotice = { tone: 'error', text: errorText(error) };
    syncDictationDom();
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
  window.addEventListener('resize', updateAllLaneScrollFades);
  renderAll();
  void (async () => {
    void setupProjectsSubscription();
    await reloadState();
    if (board.status === 'ready' && !board.storageError) void runReconcile();
  })();
});

// Keep the subscription reference alive for teardown; the host releases it when the frame closes.
void projectsUnsubscribe;
