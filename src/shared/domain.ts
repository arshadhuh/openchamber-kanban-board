// Pure Kanban rules shared by the service and the panel. No Node or DOM APIs live here.

export const SCHEMA_VERSION = 1 as const;

export const COLUMNS = ['draft', 'ready', 'in-progress', 'review', 'done'] as const;
export type Column = (typeof COLUMNS)[number];

export const COLUMN_LABELS: Record<Column, string> = {
  draft: 'Draft',
  ready: 'Ready',
  'in-progress': 'In Progress',
  review: 'Review',
  done: 'Done',
};

export const REVIEW_REASONS = ['needs-input', 'finished', 'failed'] as const;
export type ReviewReason = (typeof REVIEW_REASONS)[number];

export const REVIEW_REASON_LABELS: Record<ReviewReason, string> = {
  'needs-input': 'Needs input',
  finished: 'Finished',
  failed: 'Failed',
};

export const START_ATTEMPT_STATES = ['starting', 'failed', 'interrupted'] as const;
export type StartAttemptState = (typeof START_ATTEMPT_STATES)[number];

export const SESSION_EVENT_TYPES = [
  'turn-started',
  'turn-finished',
  'turn-failed',
  'permission-asked',
  'question-asked',
] as const;
export type LinkedSessionEventType = (typeof SESSION_EVENT_TYPES)[number];

export const CHATS_SCOPE_ID = 'openchamber:chats';
export const CHATS_SCOPE_LABEL = 'Chats';
export const CHATS_SCOPE: ProjectScope = { id: CHATS_SCOPE_ID, label: CHATS_SCOPE_LABEL };

export const TITLE_MAX = 200;
export const PROMPT_MAX = 64_000;
export const ATTACHMENTS_MAX = 8;
export const ATTACHMENT_FILENAME_MAX = 200;
export const ATTACHMENT_MIME_MAX = 100;
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const ATTACHMENTS_TOTAL_MAX_BYTES = 25 * 1024 * 1024;
export const AGENT_MAX = 80;
export const VARIANT_MAX = 64;
export const PROJECT_ID_MAX = 256;
export const PROJECT_LABEL_MAX = 200;
export const MODEL_PROVIDER_MAX = 128;
export const MODEL_ID_MAX = 256;
export const SESSION_ID_MAX = 256;
export const DIRECTORY_MAX = 4096;
export const START_ERROR_MAX = 2000;
export const INTERRUPTED_START_MESSAGE =
  'OpenChamber stopped while this start was in progress. Check your sessions for one that may have been created, then retry or return the card to Ready.';

export type ProjectScope = {
  id: string;
  label: string;
};

export type ModelRef = {
  providerID: string;
  modelID: string;
};

export type StartAttempt = {
  id: string;
  state: StartAttemptState;
  startedAt: number;
  endedAt?: number;
  error?: string;
};

/** Metadata for a prompt attachment. The bytes live beside state.json in the service data folder. */
export type CardAttachment = {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
};

export type Card = {
  id: string;
  title: string;
  prompt: string;
  column: Column;
  project: ProjectScope;
  model: ModelRef | null;
  variant: string | null;
  agent: string | null;
  linkedSessionId: string | null;
  linkedDirectory: string | null;
  linkedAt: number | null;
  reviewReason: ReviewReason | null;
  startAttempt: StartAttempt | null;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  doneAt: number | null;
  revision: number;
  /** True for cards mirrored in from OpenChamber's In work / Done session state. */
  imported?: boolean;
  /** Prompt attachments, available while the prompt is editable and sent with the first prompt. */
  attachments?: CardAttachment[];
};

export type SyncedSessionWorkState = 'open' | 'done';

export type SyncedSession = {
  sessionId: string;
  title: string;
  directory: string | null;
  project: ProjectScope;
  workState: SyncedSessionWorkState;
  doneAt: number | null;
  createdAt: number | null;
  updatedAt: number | null;
  model: ModelRef | null;
  variant: string | null;
  agent: string | null;
};

export type SessionSyncResult = {
  changed: boolean;
  changedIds: string[];
  createdIds: string[];
  removedIds: string[];
};

export type KanbanState = {
  schemaVersion: typeof SCHEMA_VERSION;
  lastUsedProject: ProjectScope | null;
  cards: Card[];
  /**
   * Creation-time baseline for sidebar-started sessions. Sessions created at or
   * after this timestamp are mirrored onto the board even before OpenChamber
   * marks them In work (for example new Chats sessions). Older history is left
   * alone. Absent until the first successful session sync sets it.
   */
  sidebarSyncSince?: number;
};

export type StartPayload = {
  cardId: string;
  attemptId: string;
  title: string;
  prompt: string;
  project: ProjectScope;
  model: ModelRef | null;
  variant: string | null;
  agent: string | null;
  attachments: CardAttachment[];
};

export type HostStartInput = {
  projectId: string;
  title: string;
  prompt: string;
  model?: string;
  variant?: string;
  agent?: string;
};

export type SessionStatus = 'idle' | 'busy' | 'waiting';

export type ManualTarget = 'ready' | 'draft' | 'done';

export class KanbanError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 409) {
    super(message);
    this.name = 'KanbanError';
    this.code = code;
    this.status = status;
  }
}

export class StateFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StateFileError';
  }
}

type Dict = Record<string, unknown>;

export function isRecord(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function assertAllowedKeys(input: Dict, allowed: readonly string[], label: string): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      throw new KanbanError('VALIDATION', `Unknown field "${key}" on ${label}.`, 400);
    }
  }
}

export function emptyState(): KanbanState {
  return { schemaVersion: SCHEMA_VERSION, lastUsedProject: null, cards: [] };
}

/**
 * Cards for one board column in display order. Draft, Ready, In Progress, and
 * Review keep the board's creation/import queue (storage order, newest first).
 * Done shows the most recently finished card first: `doneAt` descending, which
 * is OpenChamber's done time for imported Done sessions. Array#sort is stable,
 * so equal `doneAt` values keep their creation/import order.
 */
export function cardsForColumn(cards: readonly Card[], column: Column): Card[] {
  const matching = cards.filter((card) => card.column === column);
  if (column === 'done') {
    matching.sort((left, right) => (right.doneAt ?? 0) - (left.doneAt ?? 0));
  }
  return matching;
}

function cleanText(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string') throw new KanbanError('VALIDATION', `${name} must be text.`, 400);
  const text = value.trim();
  if (!text) throw new KanbanError('VALIDATION', `${name} is required.`, 400);
  if (text.length > max) throw new KanbanError('VALIDATION', `${name} must be at most ${max} characters.`, 400);
  return text;
}

export function cleanTitle(value: unknown): string {
  if (typeof value !== 'string') throw new KanbanError('VALIDATION', 'Title must be text.', 400);
  const title = value.trim();
  if (title.length > TITLE_MAX) {
    throw new KanbanError('VALIDATION', `Title must be at most ${TITLE_MAX} characters.`, 400);
  }
  return title;
}

export function cleanPrompt(value: unknown): string {
  if (typeof value !== 'string') throw new KanbanError('VALIDATION', 'Prompt must be text.', 400);
  if (value.length > PROMPT_MAX) {
    throw new KanbanError('VALIDATION', `Prompt must be at most ${PROMPT_MAX.toLocaleString('en-US')} characters.`, 400);
  }
  return value;
}

export function cleanAttachmentFilename(value: unknown, fallback = ''): string {
  if (typeof value !== 'string') throw new KanbanError('VALIDATION', 'Attachment filename must be text.', 400);
  let name = value
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    ?.trim() ?? '';
  if (!name || name === '.' || name === '..') {
    name = fallback.trim();
    if (!name) throw new KanbanError('VALIDATION', 'Attachment filename is required.', 400);
  }
  if (name.length > ATTACHMENT_FILENAME_MAX) {
    const dot = name.lastIndexOf('.');
    const extension = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
    name = `${name.slice(0, ATTACHMENT_FILENAME_MAX - extension.length).trimEnd()}${extension}`;
  }
  return name;
}

export function cleanAttachmentMimeType(value: unknown): string {
  if (value === null || value === undefined) return 'application/octet-stream';
  if (typeof value !== 'string') throw new KanbanError('VALIDATION', 'Attachment type must be text.', 400);
  const mimeType = value.trim().toLowerCase();
  if (!mimeType) return 'application/octet-stream';
  if (
    mimeType.length > ATTACHMENT_MIME_MAX
    || !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mimeType)
  ) {
    throw new KanbanError('VALIDATION', 'Attachment type is invalid.', 400);
  }
  return mimeType;
}

export function cleanAgent(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new KanbanError('VALIDATION', 'Agent must be text.', 400);
  const agent = value.trim();
  if (agent.length > AGENT_MAX) {
    throw new KanbanError('VALIDATION', `Agent must be at most ${AGENT_MAX} characters.`, 400);
  }
  return agent.length > 0 ? agent : null;
}

export function cleanVariant(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new KanbanError('VALIDATION', 'Thinking level must be text.', 400);
  const variant = value.trim();
  if (variant.length > VARIANT_MAX) {
    throw new KanbanError('VALIDATION', `Thinking level must be at most ${VARIANT_MAX} characters.`, 400);
  }
  return variant.length > 0 ? variant : null;
}

export function cleanModel(value: unknown): ModelRef | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) throw new KanbanError('VALIDATION', 'Model must be a provider and model ID.', 400);
  return {
    providerID: cleanText(value.providerID, 'Model provider ID', MODEL_PROVIDER_MAX),
    modelID: cleanText(value.modelID, 'Model ID', MODEL_ID_MAX),
  };
}

export function cleanProject(value: unknown): ProjectScope {
  if (!isRecord(value)) throw new KanbanError('VALIDATION', 'Choose a project for this card.', 400);
  const id = cleanText(value.id, 'Project ID', PROJECT_ID_MAX);
  if (id === CHATS_SCOPE_ID) return { ...CHATS_SCOPE };
  const label = cleanText(value.label, 'Project name', PROJECT_LABEL_MAX);
  return { id, label };
}

export type ReadyProblem = {
  field: 'title' | 'prompt' | 'project';
  message: string;
};

export function readyProblems(input: { title: unknown; prompt: unknown; project: unknown }): ReadyProblem[] {
  const problems: ReadyProblem[] = [];
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title) problems.push({ field: 'title', message: 'Add a title first.' });
  else if (title.length > TITLE_MAX) {
    problems.push({ field: 'title', message: `Title must be at most ${TITLE_MAX} characters.` });
  }
  const prompt = typeof input.prompt === 'string' ? input.prompt : '';
  if (!prompt.trim()) problems.push({ field: 'prompt', message: 'Add a prompt first.' });
  else if (prompt.length > PROMPT_MAX) {
    problems.push({ field: 'prompt', message: `Prompt must be at most ${PROMPT_MAX.toLocaleString('en-US')} characters.` });
  }
  try {
    cleanProject(input.project);
  } catch (error) {
    problems.push({ field: 'project', message: error instanceof Error ? error.message : 'Choose a project for this card.' });
  }
  return problems;
}

function assertReadyRequirements(card: Card): void {
  const problem = readyProblems(card)[0];
  if (problem) throw new KanbanError('VALIDATION', problem.message, 400);
}

export function readExpectedRevision(input: Dict): number {
  const value = input.expectedRevision;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new KanbanError('VALIDATION', "expectedRevision must be the card's current revision number.", 400);
  }
  return value;
}

function requireCard(state: KanbanState, cardId: string): Card {
  const card = state.cards.find((entry) => entry.id === cardId);
  if (!card) throw new KanbanError('NOT_FOUND', 'That card no longer exists.', 404);
  return card;
}

function assertRevision(card: Card, expectedRevision: number): void {
  if (card.revision !== expectedRevision) {
    throw new KanbanError(
      'REVISION_CONFLICT',
      'This card changed since you last loaded it. The board was refreshed; review it and try again.',
      409,
    );
  }
}

function touch(card: Card, now: number): void {
  card.revision += 1;
  card.updatedAt = now;
}

export type CreateCardInput = {
  title?: unknown;
  prompt?: unknown;
  project?: unknown;
  model?: unknown;
  variant?: unknown;
  agent?: unknown;
};

export function createCard(state: KanbanState, input: unknown, ctx: { now: number; id: string }): Card {
  if (!isRecord(input)) throw new KanbanError('VALIDATION', 'Card data must be a JSON object.', 400);
  assertAllowedKeys(input, ['title', 'prompt', 'project', 'model', 'variant', 'agent'], 'card');
  const title = input.title === undefined ? '' : cleanTitle(input.title);
  const prompt = input.prompt === undefined ? '' : cleanPrompt(input.prompt);
  const project = input.project === undefined
    ? cleanProject(state.lastUsedProject ?? CHATS_SCOPE)
    : cleanProject(input.project);
  const model = cleanModel(input.model);
  const variant = cleanVariant(input.variant);
  const agent = cleanAgent(input.agent);
  const card: Card = {
    id: ctx.id,
    title,
    prompt,
    column: 'draft',
    project,
    model,
    variant,
    agent,
    linkedSessionId: null,
    linkedDirectory: null,
    linkedAt: null,
    reviewReason: null,
    startAttempt: null,
    createdAt: ctx.now,
    updatedAt: ctx.now,
    startedAt: null,
    doneAt: null,
    revision: 1,
  };
  state.cards.unshift(card);
  state.lastUsedProject = { ...project };
  return card;
}

export type CardPatch = {
  title?: unknown;
  prompt?: unknown;
  project?: unknown;
  model?: unknown;
  variant?: unknown;
  agent?: unknown;
};

export function applyCardPatch(
  state: KanbanState,
  cardId: string,
  patch: CardPatch,
  expectedRevision: number,
  now: number,
): { card: Card; changed: boolean } {
  const card = requireCard(state, cardId);
  const keys = Object.keys(patch);
  if (keys.length === 0) throw new KanbanError('VALIDATION', 'Nothing to update.', 400);
  assertRevision(card, expectedRevision);
  if (card.column === 'done') {
    throw new KanbanError('CARD_LOCKED', 'Done cards are read-only. Delete the card if you no longer need it.', 409);
  }

  let changed = false;

  if (hasOwn(patch, 'title')) {
    const title = cleanTitle(patch.title);
    if (!title && card.column !== 'draft') {
      throw new KanbanError('VALIDATION', 'Title cannot be empty once a card leaves Draft.', 400);
    }
    if (title !== card.title) {
      card.title = title;
      changed = true;
    }
  }

  if (hasOwn(patch, 'prompt')) {
    if (card.column !== 'draft') {
      throw new KanbanError('CARD_LOCKED', 'The prompt is locked. Move the card back to Draft to edit it.', 409);
    }
    const prompt = cleanPrompt(patch.prompt);
    if (prompt !== card.prompt) {
      card.prompt = prompt;
      changed = true;
    }
  }

  if (hasOwn(patch, 'project')) {
    if (card.column !== 'draft' && card.column !== 'ready') {
      throw new KanbanError('CARD_LOCKED', 'The project is locked once work starts.', 409);
    }
    const project = cleanProject(patch.project);
    if (project.id !== card.project.id || project.label !== card.project.label) {
      card.project = project;
      changed = true;
    }
    if (state.lastUsedProject?.id !== project.id || state.lastUsedProject?.label !== project.label) {
      state.lastUsedProject = { ...project };
      changed = true;
    }
  }

  if (hasOwn(patch, 'model')) {
    if (card.column !== 'draft' && card.column !== 'ready') {
      throw new KanbanError('CARD_LOCKED', 'The model can only be changed in Draft or Ready.', 409);
    }
    const model = cleanModel(patch.model);
    if (
      (model?.providerID ?? null) !== (card.model?.providerID ?? null)
      || (model?.modelID ?? null) !== (card.model?.modelID ?? null)
    ) {
      card.model = model;
      changed = true;
    }
  }

  if (hasOwn(patch, 'agent')) {
    if (card.column !== 'draft' && card.column !== 'ready') {
      throw new KanbanError('CARD_LOCKED', 'The agent can only be changed in Draft or Ready.', 409);
    }
    const agent = cleanAgent(patch.agent);
    if (agent !== card.agent) {
      card.agent = agent;
      changed = true;
    }
  }

  if (hasOwn(patch, 'variant')) {
    if (card.column !== 'draft' && card.column !== 'ready') {
      throw new KanbanError('CARD_LOCKED', 'The thinking level can only be changed in Draft or Ready.', 409);
    }
    const variant = cleanVariant(patch.variant);
    if (variant !== card.variant) {
      card.variant = variant;
      changed = true;
    }
  }

  if (changed) touch(card, now);
  return { card, changed };
}

export type AddAttachmentInput = {
  id: unknown;
  filename: unknown;
  mimeType: unknown;
  size: unknown;
};

export function addCardAttachment(
  state: KanbanState,
  cardId: string,
  input: AddAttachmentInput,
  expectedRevision: number | undefined,
  now: number,
): { card: Card; attachment: CardAttachment; changed: boolean } {
  const card = requireCard(state, cardId);
  if (card.column !== 'draft') {
    throw new KanbanError('CARD_LOCKED', 'Attachments are locked. Move the card back to Draft to edit them.', 409);
  }
  if (expectedRevision !== undefined) assertRevision(card, expectedRevision);

  const id = typeof input.id === 'string' ? input.id.trim() : '';
  if (!id || id.length > 256 || !/^[A-Za-z0-9_-]+$/.test(id)) {
    throw new KanbanError('VALIDATION', 'Attachment ID is invalid.', 400);
  }
  const filename = cleanAttachmentFilename(input.filename);
  const mimeType = cleanAttachmentMimeType(input.mimeType);
  if (typeof input.size !== 'number' || !Number.isInteger(input.size) || input.size <= 0) {
    throw new KanbanError('VALIDATION', 'Attachment is empty.', 400);
  }
  if (input.size > ATTACHMENT_MAX_BYTES) {
    throw new KanbanError(
      'ATTACHMENT_TOO_LARGE',
      `Attachments can be at most ${ATTACHMENT_MAX_BYTES / (1024 * 1024)} MB each.`,
      413,
    );
  }

  const existing = card.attachments ?? [];
  if (existing.some((attachment) => attachment.id === id)) {
    throw new KanbanError('VALIDATION', 'That attachment is already on this card.', 400);
  }
  if (existing.length >= ATTACHMENTS_MAX) {
    throw new KanbanError('TOO_MANY_ATTACHMENTS', `A card can have at most ${ATTACHMENTS_MAX} attachments.`, 400);
  }
  const totalSize = existing.reduce((sum, attachment) => sum + attachment.size, 0) + input.size;
  if (totalSize > ATTACHMENTS_TOTAL_MAX_BYTES) {
    throw new KanbanError(
      'ATTACHMENTS_TOO_LARGE',
      `Attachments can total at most ${ATTACHMENTS_TOTAL_MAX_BYTES / (1024 * 1024)} MB per card.`,
      413,
    );
  }

  const attachment: CardAttachment = { id, filename, mimeType, size: input.size };
  card.attachments = [...existing, attachment];
  touch(card, now);
  return { card, attachment: { ...attachment }, changed: true };
}

export function removeCardAttachment(
  state: KanbanState,
  cardId: string,
  attachmentId: string,
  expectedRevision: number | undefined,
  now: number,
): { card: Card; removed: CardAttachment; changed: boolean } {
  const card = requireCard(state, cardId);
  if (card.column !== 'draft') {
    throw new KanbanError('CARD_LOCKED', 'Attachments are locked. Move the card back to Draft to edit them.', 409);
  }
  if (expectedRevision !== undefined) assertRevision(card, expectedRevision);
  const existing = card.attachments ?? [];
  const removed = existing.find((attachment) => attachment.id === attachmentId);
  if (!removed) throw new KanbanError('NOT_FOUND', 'That attachment no longer exists.', 404);
  const next = existing.filter((attachment) => attachment.id !== attachmentId);
  if (next.length > 0) card.attachments = next;
  else delete card.attachments;
  touch(card, now);
  return { card, removed: { ...removed }, changed: true };
}

export function patchFromBody(input: Dict): { patch: CardPatch; expectedRevision: number } {
  assertAllowedKeys(input, ['expectedRevision', 'title', 'prompt', 'project', 'model', 'variant', 'agent'], 'card update');
  const expectedRevision = readExpectedRevision(input);
  const patch: CardPatch = {};
  for (const key of ['title', 'prompt', 'project', 'model', 'variant', 'agent'] as const) {
    if (hasOwn(input, key)) patch[key] = input[key];
  }
  if (Object.keys(patch).length === 0) throw new KanbanError('VALIDATION', 'Nothing to update.', 400);
  return { patch, expectedRevision };
}

export function applyTransition(
  state: KanbanState,
  cardId: string,
  to: unknown,
  expectedRevision: number,
  now: number,
): { card: Card; changed: boolean } {
  const card = requireCard(state, cardId);
  if (to !== 'ready' && to !== 'draft' && to !== 'done') {
    throw new KanbanError(
      'INVALID_TRANSITION',
      'That move is not available. Manual moves are Draft → Ready, Ready → Draft, and Review → Done.',
      409,
    );
  }

  if (to === 'ready') {
    if (card.column !== 'draft') throw new KanbanError('INVALID_TRANSITION', 'Only Draft cards can move to Ready.', 409);
    assertRevision(card, expectedRevision);
    assertReadyRequirements(card);
    card.column = 'ready';
    card.reviewReason = null;
    card.doneAt = null;
    touch(card, now);
    return { card, changed: true };
  }

  if (to === 'draft') {
    if (card.column !== 'ready') throw new KanbanError('INVALID_TRANSITION', 'Only Ready cards can move back to Draft.', 409);
    if (card.linkedSessionId || card.startAttempt) {
      throw new KanbanError(
        'CARD_LOCKED',
        'This card has a linked session or start attempt, so it cannot move back to Draft.',
        409,
      );
    }
    assertRevision(card, expectedRevision);
    card.column = 'draft';
    card.reviewReason = null;
    touch(card, now);
    return { card, changed: true };
  }

  // Done is final and only reachable from Review.
  if (card.column !== 'review') throw new KanbanError('INVALID_TRANSITION', 'Only Review cards can move to Done.', 409);
  assertRevision(card, expectedRevision);
  card.column = 'done';
  card.reviewReason = null;
  card.doneAt = now;
  touch(card, now);
  return { card, changed: true };
}

function snapshotAttachments(attachments: readonly CardAttachment[] | undefined): CardAttachment[] {
  return (attachments ?? []).map((attachment) => ({ ...attachment }));
}

function snapshotStartPayload(card: Card, attemptId: string): StartPayload {
  return {
    cardId: card.id,
    attemptId,
    title: card.title,
    prompt: card.prompt,
    project: { ...card.project },
    model: card.model ? { ...card.model } : null,
    variant: card.variant,
    agent: card.agent,
    attachments: snapshotAttachments(card.attachments),
  };
}

export function hostStartInput(payload: StartPayload): HostStartInput {
  const input: HostStartInput = {
    projectId: payload.project.id,
    title: payload.title,
    prompt: payload.prompt,
  };
  if (payload.model) input.model = `${payload.model.providerID}/${payload.model.modelID}`;
  if (payload.variant) input.variant = payload.variant;
  if (payload.agent) input.agent = payload.agent;
  return input;
}

export function beginStart(
  state: KanbanState,
  cardId: string,
  expectedRevision: number,
  now: number,
  attemptId: string,
): { card: Card; start: StartPayload } {
  const card = requireCard(state, cardId);
  if (card.startAttempt?.state === 'starting') {
    throw new KanbanError('START_IN_FLIGHT', 'A start is already in progress for this card.', 409);
  }
  if (card.linkedSessionId) {
    throw new KanbanError('ALREADY_STARTED', 'This card is already linked to a session.', 409);
  }
  if (card.column === 'in-progress' && card.startAttempt) {
    throw new KanbanError('INVALID_TRANSITION', "This card's start failed. Use Retry start or Return to Ready.", 409);
  }
  if (card.column !== 'ready') {
    throw new KanbanError('INVALID_TRANSITION', 'Only Ready cards can start work.', 409);
  }
  if (card.startAttempt) {
    throw new KanbanError('START_IN_FLIGHT', 'A start is already in progress for this card.', 409);
  }
  assertRevision(card, expectedRevision);
  assertReadyRequirements(card);

  card.column = 'in-progress';
  card.reviewReason = null;
  card.doneAt = null;
  card.startedAt = now;
  card.startAttempt = { id: attemptId, state: 'starting', startedAt: now };
  touch(card, now);
  return { card, start: snapshotStartPayload(card, attemptId) };
}

export function beginRetryStart(
  state: KanbanState,
  cardId: string,
  expectedRevision: number,
  now: number,
  attemptId: string,
): { card: Card; start: StartPayload } {
  const card = requireCard(state, cardId);
  if (card.startAttempt?.state === 'starting') {
    throw new KanbanError('START_IN_FLIGHT', 'A start is already in progress for this card.', 409);
  }
  if (card.linkedSessionId) {
    throw new KanbanError('ALREADY_STARTED', 'This card is already linked to a session.', 409);
  }
  if (card.column !== 'in-progress' || !card.startAttempt) {
    throw new KanbanError(
      'INVALID_TRANSITION',
      'Only an In Progress card with a failed or interrupted start can retry.',
      409,
    );
  }
  assertRevision(card, expectedRevision);
  assertReadyRequirements(card);

  card.startedAt = now;
  card.startAttempt = { id: attemptId, state: 'starting', startedAt: now };
  touch(card, now);
  return { card, start: snapshotStartPayload(card, attemptId) };
}

export function finishStartSuccess(
  state: KanbanState,
  cardId: string,
  attemptId: string,
  session: { sessionId: string; directory: string | null },
  now: number,
): { changed: boolean; card: Card | null } {
  const card = state.cards.find((entry) => entry.id === cardId) ?? null;
  if (!card) return { changed: false, card: null };
  if (card.startAttempt?.id !== attemptId || card.startAttempt.state !== 'starting') {
    return { changed: false, card };
  }
  card.linkedSessionId = session.sessionId;
  card.linkedDirectory = session.directory;
  card.linkedAt = now;
  card.startAttempt = null;
  card.startedAt = card.startedAt ?? now;
  touch(card, now);
  return { changed: true, card };
}

export function finishStartFailure(
  state: KanbanState,
  cardId: string,
  attemptId: string,
  message: string,
  now: number,
): { changed: boolean; card: Card | null } {
  const card = state.cards.find((entry) => entry.id === cardId) ?? null;
  if (!card) return { changed: false, card: null };
  if (card.startAttempt?.id !== attemptId || card.startAttempt.state !== 'starting') {
    return { changed: false, card };
  }
  const error = (message.trim() || 'OpenChamber could not start the session.').slice(0, START_ERROR_MAX);
  card.startAttempt = {
    id: attemptId,
    state: 'failed',
    startedAt: card.startAttempt.startedAt,
    endedAt: now,
    error,
  };
  touch(card, now);
  return { changed: true, card };
}

export function returnToReady(
  state: KanbanState,
  cardId: string,
  expectedRevision: number,
  now: number,
): { card: Card; changed: boolean } {
  const card = requireCard(state, cardId);
  if (card.linkedSessionId) {
    throw new KanbanError('ALREADY_STARTED', "This card already has a linked session, so it can't return to Ready.", 409);
  }
  if (card.startAttempt?.state === 'starting') {
    throw new KanbanError('START_IN_FLIGHT', 'The start is still in progress.', 409);
  }
  if (card.column !== 'in-progress' || !card.startAttempt) {
    throw new KanbanError(
      'INVALID_TRANSITION',
      card.column === 'ready'
        ? 'This card is already Ready.'
        : 'Only an In Progress card with a failed or interrupted start can return to Ready.',
      409,
    );
  }
  assertRevision(card, expectedRevision);
  card.column = 'ready';
  card.startAttempt = null;
  card.startedAt = null;
  card.reviewReason = null;
  card.doneAt = null;
  touch(card, now);
  return { card, changed: true };
}

export function recoverInterruptedStarts(state: KanbanState, now: number): string[] {
  const changedIds: string[] = [];
  for (const card of state.cards) {
    if (card.startAttempt?.state !== 'starting') continue;
    card.startAttempt = {
      id: card.startAttempt.id,
      state: 'interrupted',
      startedAt: card.startAttempt.startedAt,
      endedAt: now,
      error: INTERRUPTED_START_MESSAGE,
    };
    touch(card, now);
    changedIds.push(card.id);
  }
  return changedIds;
}

export function deleteCard(
  state: KanbanState,
  cardId: string,
  expectedRevision: number | undefined,
): { card: Card; changed: boolean } {
  const index = state.cards.findIndex((entry) => entry.id === cardId);
  if (index < 0) throw new KanbanError('NOT_FOUND', 'That card no longer exists.', 404);
  const card = state.cards[index]!;
  if (expectedRevision !== undefined) assertRevision(card, expectedRevision);
  state.cards.splice(index, 1);
  return { card, changed: true };
}

export type SessionEventInput = {
  type: string;
  sessionId: string;
};

/**
 * Removes every card linked to a session OpenChamber deleted. Board-created and
 * auto-imported cards are both removed, including Done cards, because the
 * session they point at no longer exists.
 */
export function applySessionDeleted(
  state: KanbanState,
  sessionId: string,
): { changed: boolean; removedIds: string[] } {
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!id) return { changed: false, removedIds: [] };
  const removedIds: string[] = [];
  const kept: Card[] = [];
  for (const card of state.cards) {
    if (card.linkedSessionId === id) removedIds.push(card.id);
    else kept.push(card);
  }
  if (removedIds.length === 0) return { changed: false, removedIds: [] };
  state.cards = kept;
  return { changed: true, removedIds };
}

export function applySessionEvent(
  state: KanbanState,
  event: SessionEventInput,
  now: number,
): { changed: boolean; cardIds: string[] } {
  const changedIds: string[] = [];
  for (const card of state.cards) {
    if (card.linkedSessionId !== event.sessionId) continue;
    if (card.column !== 'in-progress' && card.column !== 'review') continue;

    let nextColumn: Column | null = null;
    let nextReason: ReviewReason | null = null;

    switch (event.type) {
      case 'question-asked':
      case 'permission-asked':
        nextColumn = 'review';
        nextReason = 'needs-input';
        break;
      case 'turn-finished':
        nextColumn = 'review';
        nextReason = 'finished';
        break;
      case 'turn-failed':
        nextColumn = 'review';
        nextReason = 'failed';
        break;
      case 'turn-started':
        if (card.column === 'review') {
          nextColumn = 'in-progress';
          nextReason = null;
        }
        break;
      default:
        break;
    }

    if (!nextColumn) continue;
    if (card.column === nextColumn && card.reviewReason === nextReason) continue;

    card.column = nextColumn;
    card.reviewReason = nextReason;
    touch(card, now);
    changedIds.push(card.id);
  }
  return { changed: changedIds.length > 0, cardIds: changedIds };
}

export function computeDesiredMarkSessions(cards: readonly Card[]): string[] {
  const sessions = new Set<string>();
  for (const card of cards) {
    if (card.column === 'review' && card.reviewReason === 'needs-input' && card.linkedSessionId) {
      sessions.add(card.linkedSessionId);
    }
  }
  return [...sessions];
}

export function reconcileTarget(
  card: Card,
  status: SessionStatus,
): { column: Column; reviewReason: ReviewReason | null } | null {
  if (!card.linkedSessionId) return null;
  if (card.column !== 'in-progress' && card.column !== 'review') return null;

  if (status === 'waiting') return { column: 'review', reviewReason: 'needs-input' };
  if (status === 'busy') {
    return card.column === 'review' ? { column: 'in-progress', reviewReason: null } : null;
  }
  // idle
  if (card.column === 'in-progress') return { column: 'review', reviewReason: 'finished' };
  if (card.reviewReason === 'needs-input') return { column: 'review', reviewReason: 'finished' };
  return null;
}

export type ReconcileCheckResult = {
  cardId: string;
  sessionId: string;
  status: SessionStatus;
};

export function applyReconcileResults(
  state: KanbanState,
  results: readonly ReconcileCheckResult[],
  now: number,
): { changed: boolean; cardIds: string[] } {
  const changedIds: string[] = [];
  for (const result of results) {
    const card = state.cards.find((entry) => entry.id === result.cardId);
    if (!card || card.linkedSessionId !== result.sessionId) continue;
    const target = reconcileTarget(card, result.status);
    if (!target) continue;
    if (card.column === target.column && card.reviewReason === target.reviewReason) continue;
    card.column = target.column;
    card.reviewReason = target.reviewReason;
    touch(card, now);
    changedIds.push(card.id);
  }
  return { changed: changedIds.length > 0, cardIds: changedIds };
}

function importedTitle(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return 'Untitled session';
  return trimmed.slice(0, TITLE_MAX);
}

/** Normalizes a synced session title for a card, or null when the session has no title. */
export function sessionCardTitle(value: unknown): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) return null;
  return trimmed.slice(0, TITLE_MAX);
}

function importedProject(value: unknown): ProjectScope {
  try {
    return cleanProject(value);
  } catch {
    return { ...CHATS_SCOPE };
  }
}

function safeCleanModel(value: unknown): ModelRef | null {
  try {
    return cleanModel(value);
  } catch {
    return null;
  }
}

function safeCleanVariant(value: unknown): string | null {
  try {
    return cleanVariant(value);
  } catch {
    return null;
  }
}

function safeCleanAgent(value: unknown): string | null {
  try {
    return cleanAgent(value);
  } catch {
    return null;
  }
}

export type SessionSyncContext = {
  now: number;
  newId: () => string;
  /**
   * Every session id that still exists in OpenChamber, including chats,
   * archived, untracked, and child sessions. When provided, any linked card
   * whose session is absent is removed, including board-created and Done cards.
   */
  existingSessionIds?: ReadonlySet<string>;
  /**
   * When the session list fetch started. Cards linked at or after this time are
   * left alone when absent so a start finishing during the fetch is not
   * mistaken for a deleted session.
   */
  syncStartedAt?: number;
};

/**
 * Mirrors OpenChamber's sidebar session state onto the board:
 * - In work (`open`) sessions become cards in Review (reconciliation then moves
 *   busy ones to In Progress or waiting ones to Review · Needs input).
 * - Marked-done (`done`) sessions become cards in Done.
 * - Existing linked cards follow the same state (Done cards move back to
 *   Review if their session re-enters In work).
 * - Auto-imported cards whose session is no longer in In work or done are removed.
 * - When `existingSessionIds` is provided, linked cards whose session no longer
 *   exists at all are removed as well (board-created and imported alike).
 */
export function applySessionSync(
  state: KanbanState,
  sessions: readonly SyncedSession[],
  ctx: SessionSyncContext,
): SessionSyncResult {
  const sessionsById = new Map<string, SyncedSession>();
  for (const session of sessions) {
    const id = typeof session.sessionId === 'string' ? session.sessionId.trim() : '';
    if (!id || id.length > SESSION_ID_MAX) continue;
    sessionsById.set(id, session);
  }
  const targetIds = new Set(sessionsById.keys());
  const changedIds = new Set<string>();
  const removedIds: string[] = [];
  const createdIds: string[] = [];
  const existingSessionIds = ctx.existingSessionIds;
  const recentlyLinked = (card: Card): boolean =>
    ctx.syncStartedAt !== undefined
    && card.linkedAt !== null
    && card.linkedAt >= ctx.syncStartedAt;

  const keptCards: Card[] = [];
  for (const card of state.cards) {
    if (card.imported && (card.linkedSessionId === null || !targetIds.has(card.linkedSessionId))) {
      removedIds.push(card.id);
      continue;
    }
    if (
      existingSessionIds
      && card.linkedSessionId !== null
      && !existingSessionIds.has(card.linkedSessionId)
      && !recentlyLinked(card)
    ) {
      removedIds.push(card.id);
      continue;
    }
    keptCards.push(card);
  }
  if (removedIds.length > 0) state.cards = keptCards;

  for (const card of state.cards) {
    if (card.linkedSessionId === null) continue;
    const session = sessionsById.get(card.linkedSessionId);
    if (!session) continue;
    let changed = false;
    const directory = session.directory && session.directory.length <= DIRECTORY_MAX ? session.directory : null;
    if (directory !== null && card.linkedDirectory !== directory) {
      card.linkedDirectory = directory;
      changed = true;
    }
    const created = session.createdAt ?? ctx.now;
    if (session.workState === 'done') {
      if (card.column === 'review' || card.column === 'in-progress') {
        card.column = 'done';
        card.reviewReason = null;
        card.startAttempt = null;
        card.startedAt = card.startedAt ?? created;
        card.linkedAt = card.linkedAt ?? created;
        card.doneAt = session.doneAt ?? session.updatedAt ?? ctx.now;
        changed = true;
      }
    } else if (card.column === 'done') {
      card.column = 'review';
      card.reviewReason = 'finished';
      card.doneAt = null;
      card.startAttempt = null;
      card.startedAt = card.startedAt ?? created;
      card.linkedAt = card.linkedAt ?? created;
      changed = true;
    }
    if (changed) {
      touch(card, ctx.now);
      changedIds.add(card.id);
    }
  }

  const ordered = [...sessionsById.values()].sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0));
  const newCards: Card[] = [];
  for (const session of ordered) {
    const sessionId = session.sessionId.trim();
    if (state.cards.some((card) => card.linkedSessionId === sessionId) || newCards.some((card) => card.linkedSessionId === sessionId)) {
      continue;
    }
    const created = session.createdAt ?? ctx.now;
    const done = session.workState === 'done';
    const directory = session.directory && session.directory.length <= DIRECTORY_MAX ? session.directory : null;
    const card: Card = {
      id: `card_${ctx.newId()}`,
      title: importedTitle(session.title),
      prompt: '',
      column: done ? 'done' : 'review',
      project: importedProject(session.project),
      model: safeCleanModel(session.model),
      variant: safeCleanVariant(session.variant),
      agent: safeCleanAgent(session.agent),
      linkedSessionId: sessionId,
      linkedDirectory: directory,
      linkedAt: created,
      reviewReason: done ? null : 'finished',
      startAttempt: null,
      createdAt: created,
      updatedAt: ctx.now,
      startedAt: created,
      doneAt: done ? (session.doneAt ?? session.updatedAt ?? ctx.now) : null,
      revision: 1,
      imported: true,
    };
    newCards.push(card);
    createdIds.push(card.id);
  }
  if (newCards.length > 0) {
    state.cards.unshift(...newCards);
    for (const card of newCards) changedIds.add(card.id);
  }
  for (const id of removedIds) changedIds.add(id);
  return {
    changed: removedIds.length > 0 || createdIds.length > 0 || changedIds.size > 0,
    changedIds: [...changedIds],
    createdIds,
    removedIds,
  };
}

/**
 * Copies session titles from OpenChamber onto every linked card. This covers
 * manual renames as well as AI-generated session titles, for auto-imported and
 * board-created cards alike. Empty or missing session titles never overwrite a
 * card title.
 */
export function applySessionTitleSync(
  state: KanbanState,
  sessionTitles: ReadonlyMap<string, string>,
  now: number,
): { changed: boolean; cardIds: string[] } {
  const changedIds: string[] = [];
  for (const card of state.cards) {
    if (!card.linkedSessionId) continue;
    const title = sessionCardTitle(sessionTitles.get(card.linkedSessionId));
    if (title === null || title === card.title) continue;
    card.title = title;
    touch(card, now);
    changedIds.push(card.id);
  }
  return { changed: changedIds.length > 0, cardIds: changedIds };
}

// ---------------------------------------------------------------------------
// Stored state validation
// ---------------------------------------------------------------------------

function fail(message: string): never {
  throw new StateFileError(message);
}

function storedText(value: unknown, name: string, max: number, allowEmpty = false): string {
  if (typeof value !== 'string') fail(`${name} must be text.`);
  if (value.length > max) fail(`${name} is longer than ${max} characters.`);
  if (!allowEmpty && !value.trim()) fail(`${name} cannot be empty.`);
  return value;
}

function storedTimestamp(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) fail(`${name} must be a timestamp.`);
  return value;
}

function storedNullableTimestamp(value: unknown, name: string): number | null {
  if (value === null || value === undefined) return null;
  return storedTimestamp(value, name);
}

function storedProject(value: unknown, name: string): ProjectScope {
  if (!isRecord(value)) fail(`${name} must be a project scope.`);
  try {
    return cleanProject(value);
  } catch (error) {
    fail(`${name}: ${error instanceof Error ? error.message : 'invalid project scope.'}`);
  }
}

function storedModel(value: unknown, name: string): ModelRef | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) fail(`${name} must be a provider and model ID.`);
  const providerID = value.providerID;
  const modelID = value.modelID;
  if (typeof providerID !== 'string' || !providerID.trim() || providerID.length > MODEL_PROVIDER_MAX) {
    fail(`${name}.providerID is invalid.`);
  }
  if (typeof modelID !== 'string' || !modelID.trim() || modelID.length > MODEL_ID_MAX) {
    fail(`${name}.modelID is invalid.`);
  }
  return { providerID: providerID.trim(), modelID: modelID.trim() };
}

function storedAgent(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') fail(`${name} must be text or null.`);
  const agent = value.trim();
  if (agent.length > AGENT_MAX) fail(`${name} is longer than ${AGENT_MAX} characters.`);
  return agent.length > 0 ? agent : null;
}

function storedVariant(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') fail(`${name} must be text or null.`);
  const variant = value.trim();
  if (variant.length > VARIANT_MAX) fail(`${name} is longer than ${VARIANT_MAX} characters.`);
  return variant.length > 0 ? variant : null;
}

function storedStartAttempt(value: unknown, name: string): StartAttempt | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) fail(`${name} must be an object or null.`);
  const id = value.id;
  if (typeof id !== 'string' || !id.trim() || id.length > 256) fail(`${name}.id is invalid.`);
  const state = value.state;
  if (state !== 'starting' && state !== 'failed' && state !== 'interrupted') {
    fail(`${name}.state is invalid.`);
  }
  const startedAt = storedTimestamp(value.startedAt, `${name}.startedAt`);
  if (state === 'starting') {
    if (value.error !== undefined || value.endedAt !== undefined) {
      fail(`${name} is starting but already has a result.`);
    }
    return { id, state, startedAt };
  }
  const endedAt = storedTimestamp(value.endedAt, `${name}.endedAt`);
  const error = value.error;
  if (typeof error !== 'string' || !error.trim() || error.length > START_ERROR_MAX) {
    fail(`${name}.error must be a short message.`);
  }
  return { id, state, startedAt, endedAt, error };
}

function storedAttachments(value: unknown, name: string): CardAttachment[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(`${name} must be an array.`);
  if (value.length > ATTACHMENTS_MAX) fail(`${name} has too many attachments.`);
  const ids = new Set<string>();
  const attachments: CardAttachment[] = [];
  let totalSize = 0;
  for (let index = 0; index < value.length; index += 1) {
    const raw = value[index];
    const where = `${name}[${index}]`;
    if (!isRecord(raw)) fail(`${where} must be an object.`);
    const id = raw.id;
    if (typeof id !== 'string' || !id.trim() || id.length > 256 || !/^[A-Za-z0-9_-]+$/.test(id)) {
      fail(`${where}.id is invalid.`);
    }
    if (ids.has(id)) fail(`${name} has a duplicate attachment id: ${id}.`);
    ids.add(id);
    let filename: string;
    let mimeType: string;
    try {
      filename = cleanAttachmentFilename(raw.filename);
      mimeType = cleanAttachmentMimeType(raw.mimeType);
    } catch (error) {
      fail(`${where}: ${error instanceof Error ? error.message : 'invalid attachment.'}`);
    }
    const size = raw.size;
    if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0 || size > ATTACHMENT_MAX_BYTES) {
      fail(`${where}.size is invalid.`);
    }
    totalSize += size;
    if (totalSize > ATTACHMENTS_TOTAL_MAX_BYTES) fail(`${name} is too large.`);
    attachments.push({ id, filename, mimeType, size });
  }
  return attachments;
}

function storedCard(value: unknown, index: number): Card {
  const where = `cards[${index}]`;
  if (!isRecord(value)) fail(`${where} must be an object.`);
  const id = value.id;
  if (typeof id !== 'string' || !id.trim() || id.length > 256) fail(`${where}.id is invalid.`);
  const column = value.column;
  if (typeof column !== 'string' || !(COLUMNS as readonly string[]).includes(column)) {
    fail(`${where}.column is invalid.`);
  }
  const cardColumn = column as Column;

  const rawTitle = value.title;
  if (typeof rawTitle !== 'string') fail(`${where}.title must be text.`);
  if (rawTitle.length > TITLE_MAX) fail(`${where}.title is too long.`);
  const title = rawTitle.trim();
  if (cardColumn !== 'draft' && !title) fail(`${where}.title cannot be empty outside Draft.`);

  if (value.imported !== undefined && typeof value.imported !== 'boolean') {
    fail(`${where}.imported must be true or false.`);
  }
  const imported = value.imported === true;

  const rawPrompt = value.prompt;
  if (typeof rawPrompt !== 'string') fail(`${where}.prompt must be text.`);
  if (rawPrompt.length > PROMPT_MAX) fail(`${where}.prompt is too long.`);
  if (cardColumn !== 'draft' && !imported && !rawPrompt.trim()) fail(`${where}.prompt cannot be empty outside Draft.`);

  const attachments = storedAttachments(value.attachments, `${where}.attachments`);

  const project = storedProject(value.project, `${where}.project`);
  const model = storedModel(value.model, `${where}.model`);
  const variant = storedVariant(value.variant, `${where}.variant`);
  const agent = storedAgent(value.agent, `${where}.agent`);

  const linkedSessionId = value.linkedSessionId ?? null;
  if (linkedSessionId !== null) {
    if (typeof linkedSessionId !== 'string' || !linkedSessionId.trim() || linkedSessionId.length > SESSION_ID_MAX) {
      fail(`${where}.linkedSessionId is invalid.`);
    }
  }
  const linkedDirectory = value.linkedDirectory ?? null;
  if (linkedDirectory !== null) {
    if (typeof linkedDirectory !== 'string' || linkedDirectory.length > DIRECTORY_MAX) {
      fail(`${where}.linkedDirectory is invalid.`);
    }
  }
  const linkedAt = storedNullableTimestamp(value.linkedAt, `${where}.linkedAt`);

  const reviewReason = value.reviewReason ?? null;
  if (reviewReason !== null && !(REVIEW_REASONS as readonly unknown[]).includes(reviewReason)) {
    fail(`${where}.reviewReason is invalid.`);
  }
  const startAttempt = storedStartAttempt(value.startAttempt, `${where}.startAttempt`);
  const createdAt = storedTimestamp(value.createdAt, `${where}.createdAt`);
  const updatedAt = storedTimestamp(value.updatedAt, `${where}.updatedAt`);
  const startedAt = storedNullableTimestamp(value.startedAt, `${where}.startedAt`);
  const doneAt = storedNullableTimestamp(value.doneAt, `${where}.doneAt`);
  const revision = value.revision;
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1) {
    fail(`${where}.revision must be a positive integer.`);
  }

  // Column invariants. A state file that breaks them is treated as unreadable
  // rather than silently "repaired", so writes cannot mask corruption.
  if (cardColumn === 'draft' || cardColumn === 'ready') {
    if (linkedSessionId !== null || linkedDirectory !== null || linkedAt !== null) {
      fail(`${where} is ${cardColumn} but has a linked session.`);
    }
    if (reviewReason !== null || startAttempt !== null || startedAt !== null || doneAt !== null) {
      fail(`${where} has fields that do not belong in ${cardColumn}.`);
    }
  } else if (cardColumn === 'in-progress') {
    if (reviewReason !== null || doneAt !== null || startedAt === null) {
      fail(`${where} is in-progress but is missing its start details.`);
    }
    const linked = linkedSessionId !== null;
    const attempting = startAttempt !== null;
    if (linked === attempting) {
      fail(`${where} must have exactly one linked session or start attempt.`);
    }
    if (linked) {
      if (linkedAt === null) fail(`${where} is linked but has no linkedAt timestamp.`);
    } else if (linkedDirectory !== null || linkedAt !== null) {
      fail(`${where} has a start attempt but also linked session fields.`);
    }
  } else if (cardColumn === 'review') {
    if (linkedSessionId === null || linkedAt === null || reviewReason === null || startAttempt !== null || doneAt !== null || startedAt === null) {
      fail(`${where} is in Review but its review fields are incomplete.`);
    }
  } else if (cardColumn === 'done') {
    if (linkedSessionId === null || linkedAt === null || startedAt === null || doneAt === null) {
      fail(`${where} is Done but its completion fields are incomplete.`);
    }
    if (reviewReason !== null || startAttempt !== null) {
      fail(`${where} is Done but still has active review or start fields.`);
    }
  }

  return {
    id,
    title,
    prompt: rawPrompt,
    column: cardColumn,
    project,
    model,
    variant,
    agent,
    linkedSessionId,
    linkedDirectory,
    linkedAt,
    reviewReason: reviewReason as ReviewReason | null,
    startAttempt,
    createdAt,
    updatedAt,
    startedAt,
    doneAt,
    revision,
    ...(imported ? { imported: true } : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
  };
}

export function parseStoredState(value: unknown): KanbanState {
  if (!isRecord(value)) fail('The state file does not contain a JSON object.');
  if (value.schemaVersion !== SCHEMA_VERSION) {
    fail(`Unsupported state file version: ${String(value.schemaVersion)}. This extension understands version ${SCHEMA_VERSION}.`);
  }
  const lastUsedProject = value.lastUsedProject === null || value.lastUsedProject === undefined
    ? null
    : storedProject(value.lastUsedProject, 'lastUsedProject');
  if (!Array.isArray(value.cards)) fail('cards must be an array.');
  const cards: Card[] = [];
  const ids = new Set<string>();
  for (let index = 0; index < value.cards.length; index += 1) {
    const card = storedCard(value.cards[index], index);
    if (ids.has(card.id)) fail(`Duplicate card id: ${card.id}.`);
    ids.add(card.id);
    cards.push(card);
  }
  const rawSidebarSyncSince = value.sidebarSyncSince;
  let sidebarSyncSince: number | undefined;
  if (rawSidebarSyncSince !== undefined) {
    if (
      typeof rawSidebarSyncSince !== 'number'
      || !Number.isFinite(rawSidebarSyncSince)
      || rawSidebarSyncSince < 0
    ) {
      fail('sidebarSyncSince must be a timestamp.');
    }
    sidebarSyncSince = rawSidebarSyncSince;
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    lastUsedProject,
    cards,
    ...(sidebarSyncSince !== undefined ? { sidebarSyncSince } : {}),
  };
}
