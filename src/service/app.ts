import { randomUUID } from 'node:crypto';

import type { GuestTone, ServiceHost, ServiceMark } from '@openchamber/sdk';

import {
  ATTACHMENT_MAX_BYTES,
  KanbanError,
  addCardAttachment,
  applyCardPatch,
  applyReconcileResults,
  applySessionDeleted,
  applySessionEvent,
  applySessionSync,
  applySessionTitleSync,
  applyTransition,
  beginRetryStart,
  beginStart,
  cleanAttachmentFilename,
  cleanAttachmentMimeType,
  computeDesiredMarkSessions,
  createCard,
  deleteCard,
  finishStartFailure,
  finishStartSuccess,
  hostStartInput,
  isRecord,
  patchFromBody,
  readExpectedRevision,
  removeCardAttachment,
  returnToReady,
  sessionCardTitle,
  type Card,
  type CardAttachment,
  type KanbanState,
  type SessionStatus,
  type StartPayload,
  type SyncedSession,
} from '../shared/domain.ts';
import { readOpenChamberAgents } from './agents.ts';
import {
  AttachmentStore,
  createOpenChamberAttachmentSessionStarter,
  type AttachmentSessionStarter,
  type AttachmentStartFile,
} from './attachments.ts';
import { readOpenChamberDefaults, type OpenChamberDefaults } from './defaults.ts';
import {
  EMPTY_MODEL_CATALOG,
  readOpenChamberModelCatalog,
  type OpenChamberModelCatalog,
} from './models.ts';
import {
  readOpenChamberSessionSync,
  type OpenChamberSessionSync,
} from './sessions.ts';
import { StateStore, type Mutation } from './store.ts';
import {
  createOpenChamberSessionRenamer,
  type SessionTitleRenamer,
} from './titles.ts';
import { createOpenChamberWorkMarker, type SessionWorkMarker } from './work.ts';

export const STATE_CHANGED_TOPIC = 'state-changed';

export const NEEDS_INPUT_MARK: ServiceMark = {
  icon: 'question-line',
  tone: 'warning' satisfies GuestTone,
  text: 'Needs input',
};

// Turn events for a session with no linked card mean the user started or
// continued a sidebar session. Reconciling imports new sidebar sessions right
// away and refreshes their status.
const UNLINKED_SESSION_RECONCILE_EVENTS = new Set(['turn-started', 'turn-finished', 'turn-failed']);

function mergeSessionsForSync(sessionSync: OpenChamberSessionSync, sidebarSince: number): SyncedSession[] {
  const merged: SyncedSession[] = [...sessionSync.sessions];
  const seen = new Set(merged.map((session) => session.sessionId));
  for (const session of sessionSync.sidebarSessions ?? []) {
    if (seen.has(session.sessionId)) continue;
    if (typeof session.createdAt !== 'number' || session.createdAt < sidebarSince) continue;
    seen.add(session.sessionId);
    merged.push(session);
  }
  return merged;
}

export type KanbanHost = {
  sessions: {
    start: ServiceHost['sessions']['start'];
    status: ServiceHost['sessions']['status'];
  };
  setMark: ServiceHost['setMark'];
  emit: ServiceHost['emit'];
};

export type ReconcileError = {
  cardId: string;
  title: string;
  sessionId: string;
  error: string;
};

export type ReconcileReport = {
  ok: true;
  checked: number;
  changed: number;
  changedIds: string[];
  errors: ReconcileError[];
  notice: string | null;
};

export type StartOutcome = {
  card: Card;
  attemptId: string;
  launch: () => void;
};

type PendingTitleRename = {
  cardId: string;
  sessionId: string;
  directory: string | null;
  title: string;
};

function describeError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  return 'OpenChamber could not start the session.';
}

function logError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return String(error);
}

function requireRecord(input: unknown, label: string): Record<string, unknown> {
  if (!isRecord(input)) throw new KanbanError('VALIDATION', `${label} must be a JSON object.`, 400);
  return input;
}

function assertKeys(input: Record<string, unknown>, allowed: readonly string[], label: string): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new KanbanError('VALIDATION', `Unknown field "${key}" on ${label}.`, 400);
  }
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!, index);
    }
  });
  await Promise.all(runners);
  return results;
}

export type KanbanServiceOptions = {
  store: StateStore;
  host: KanbanHost;
  now?: () => number;
  newId?: () => string;
  log?: (message: string) => void;
  readDefaults?: () => Promise<OpenChamberDefaults>;
  readAgents?: () => Promise<string[]>;
  readModels?: () => Promise<OpenChamberModelCatalog>;
  markSessionWorkDone?: SessionWorkMarker;
  readSessions?: () => Promise<SyncedSession[]>;
  readSessionSync?: () => Promise<OpenChamberSessionSync>;
  renameSessionTitle?: SessionTitleRenamer;
  attachmentStore?: AttachmentStore;
  startAttachments?: AttachmentSessionStarter;
};

export class KanbanService {
  readonly store: StateStore;
  private readonly host: KanbanHost;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly log: (message: string) => void;
  private readonly readDefaults: () => Promise<OpenChamberDefaults>;
  private readonly readAgents: () => Promise<string[]>;
  private readonly readModels: () => Promise<OpenChamberModelCatalog>;
  private readonly markSessionWorkDone: SessionWorkMarker;
  private readonly readSessionSync: () => Promise<OpenChamberSessionSync>;
  private readonly renameSessionTitle: SessionTitleRenamer;
  private readonly attachmentStore: AttachmentStore;
  private readonly startAttachments: AttachmentSessionStarter;

  private modelCatalogCache: { value: OpenChamberModelCatalog; fetchedAt: number } | null = null;
  private modelCatalogInflight: Promise<OpenChamberModelCatalog> | null = null;
  private modelCatalogFailureAt: number | null = null;
  private readonly modelCatalogTtlMs = 60_000;
  private readonly modelCatalogFailureCooldownMs = 20_000;
  private readonly markedSessions = new Set<string>();
  private readonly workMarkedSessions = new Set<string>();
  private readonly pendingTitleRenames = new Map<string, PendingTitleRename>();
  private lastSessionSyncError: string | null = null;
  private eventReconcileScheduled = false;
  private eventReconcilePending = false;
  private readonly effects = new Set<Promise<void>>();
  private effectChain: Promise<void> = Promise.resolve();
  private reconcileChain: Promise<unknown> = Promise.resolve();
  private readonly background = new Set<Promise<void>>();

  constructor(options: KanbanServiceOptions) {
    this.store = options.store;
    this.host = options.host;
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? randomUUID;
    this.log = options.log ?? ((message) => console.error(`[kanban-board] ${message}`));
    this.readDefaults = options.readDefaults ?? readOpenChamberDefaults;
    this.readAgents = options.readAgents ?? readOpenChamberAgents;
    this.readModels = options.readModels ?? readOpenChamberModelCatalog;
    this.markSessionWorkDone = options.markSessionWorkDone ?? createOpenChamberWorkMarker();
    this.renameSessionTitle = options.renameSessionTitle ?? createOpenChamberSessionRenamer();
    if (options.readSessionSync) {
      this.readSessionSync = options.readSessionSync;
    } else if (options.readSessions) {
      const readSessions = options.readSessions;
      this.readSessionSync = async () => {
        const sessions = await readSessions();
        return {
          sessions,
          titles: new Map(sessions.map((session) => [session.sessionId, session.title])),
          existingSessionIds: new Set(sessions.map((session) => session.sessionId)),
          complete: true,
        };
      };
    } else {
      this.readSessionSync = readOpenChamberSessionSync;
    }
    this.attachmentStore = options.attachmentStore ?? new AttachmentStore(options.store.dataDir);
    this.startAttachments = options.startAttachments ?? createOpenChamberAttachmentSessionStarter();
  }

  async init(): Promise<{ interruptedIds: string[] }> {
    const loaded = await this.store.load(this.now());
    if (loaded.interruptedIds.length > 0) {
      this.log(`Marked ${loaded.interruptedIds.length} unfinished start attempt(s) as interrupted. They wait for the user.`);
    }
    if (loaded.storageError) {
      this.log(loaded.storageError);
    }
    return { interruptedIds: loaded.interruptedIds };
  }

  /** Called once the loopback listener is up. Restores marks and reconciles once. */
  afterListen(): void {
    this.schedulePublish(true);
    void this.reconcile().catch((error) => {
      this.log(`Startup reconciliation failed: ${logError(error)}`);
    });
  }

  getState(): { state: KanbanState; storageError: string | null } {
    return { state: this.store.getState(), storageError: this.store.storageError };
  }

  getDefaults(): Promise<OpenChamberDefaults> {
    return this.readDefaults();
  }

  getAgents(): Promise<string[]> {
    return this.readAgents();
  }

  getModels(): Promise<OpenChamberModelCatalog> {
    const now = this.now();
    const cached = this.modelCatalogCache;
    if (cached && now - cached.fetchedAt < this.modelCatalogTtlMs) {
      return Promise.resolve(cached.value);
    }
    if (
      this.modelCatalogFailureAt !== null
      && now - this.modelCatalogFailureAt < this.modelCatalogFailureCooldownMs
    ) {
      return Promise.resolve(cached?.value ?? EMPTY_MODEL_CATALOG);
    }
    if (this.modelCatalogInflight) return this.modelCatalogInflight;
    this.modelCatalogInflight = (async () => {
      try {
        const value = await this.readModels();
        this.modelCatalogFailureAt = null;
        this.modelCatalogCache = { value, fetchedAt: this.now() };
        return value;
      } catch {
        this.modelCatalogFailureAt = this.now();
        return this.modelCatalogCache?.value ?? EMPTY_MODEL_CATALOG;
      } finally {
        this.modelCatalogInflight = null;
      }
    })();
    return this.modelCatalogInflight;
  }

  private newAttemptId(): string {
    return `att_${this.newId()}`;
  }

  private async mutate<T>(fn: Mutation<T>): Promise<T> {
    const outcome = await this.store.mutate(fn);
    if (outcome.changed) this.schedulePublish();
    return outcome.value;
  }

  async createCard(input: unknown): Promise<{ card: Card }> {
    const card = await this.mutate((draft) => {
      const created = createCard(draft, input, { now: this.now(), id: `card_${this.newId()}` });
      return { changed: true, value: structuredClone(created) };
    });
    return { card };
  }

  async patchCard(cardId: string, input: unknown): Promise<{ card: Card }> {
    const body = requireRecord(input, 'card update');
    const { patch, expectedRevision } = patchFromBody(body);
    const pending: { entry: PendingTitleRename | null } = { entry: null };
    try {
      const card = await this.mutate((draft) => {
        const existing = draft.cards.find((entry) => entry.id === cardId);
        const previousTitle = existing?.title ?? '';
        const result = applyCardPatch(draft, cardId, patch, expectedRevision, this.now());
        if (result.changed && result.card.title !== previousTitle && result.card.linkedSessionId) {
          pending.entry = this.rememberTitleRename(result.card, result.card.title);
        }
        return { changed: result.changed, value: structuredClone(result.card) };
      });
      if (pending.entry) this.enqueueTitleRename(pending.entry.sessionId);
      return { card };
    } catch (error) {
      if (pending.entry) this.forgetTitleRename(pending.entry);
      throw error;
    }
  }

  async addAttachment(
    cardId: string,
    input: { filename?: unknown; mimeType?: unknown; bytes: Uint8Array; expectedRevision?: unknown },
  ): Promise<{ card: Card; attachment: CardAttachment }> {
    const filename = cleanAttachmentFilename(input.filename);
    const mimeType = cleanAttachmentMimeType(input.mimeType);
    const bytes = input.bytes;
    if (bytes.byteLength === 0) {
      throw new KanbanError('VALIDATION', 'Attachment is empty.', 400);
    }
    if (bytes.byteLength > ATTACHMENT_MAX_BYTES) {
      throw new KanbanError(
        'ATTACHMENT_TOO_LARGE',
        `Attachments can be at most ${ATTACHMENT_MAX_BYTES / (1024 * 1024)} MB each.`,
        413,
      );
    }
    const expectedRevision = input.expectedRevision === undefined
      ? undefined
      : readExpectedRevision({ expectedRevision: input.expectedRevision });

    // Refuse obviously locked/missing cards before writing a file that would
    // immediately be removed again.
    const existingCard = this.store.getState().cards.find((card) => card.id === cardId);
    if (!existingCard) throw new KanbanError('NOT_FOUND', 'That card no longer exists.', 404);
    if (existingCard.column !== 'draft') {
      throw new KanbanError('CARD_LOCKED', 'Attachments are locked. Move the card back to Draft to edit them.', 409);
    }

    const id = `att_${randomUUID()}`;
    await this.attachmentStore.write(id, bytes);
    try {
      const outcome = await this.mutate((draft) => {
        const result = addCardAttachment(
          draft,
          cardId,
          { id, filename, mimeType, size: bytes.byteLength },
          expectedRevision,
          this.now(),
        );
        return {
          changed: result.changed,
          value: { card: structuredClone(result.card), attachment: result.attachment },
        };
      });
      return outcome;
    } catch (error) {
      await this.attachmentStore.remove(id).catch((removeError) => {
        this.log(`Could not remove unused attachment ${id}: ${logError(removeError)}`);
      });
      throw error;
    }
  }

  async removeAttachment(
    cardId: string,
    attachmentId: string,
    input: unknown,
  ): Promise<{ card: Card; removedId: string }> {
    const body = input === undefined || input === null ? {} : requireRecord(input, 'attachment delete request');
    assertKeys(body, ['expectedRevision'], 'attachment delete request');
    const expectedRevision = Object.prototype.hasOwnProperty.call(body, 'expectedRevision')
      ? readExpectedRevision(body)
      : undefined;
    const outcome = await this.mutate((draft) => {
      const result = removeCardAttachment(draft, cardId, attachmentId, expectedRevision, this.now());
      return {
        changed: result.changed,
        value: { card: structuredClone(result.card), removed: result.removed },
      };
    });
    try {
      await this.attachmentStore.remove(outcome.removed.id);
    } catch (error) {
      this.log(`Could not remove attachment file ${outcome.removed.id}: ${logError(error)}`);
    }
    return { card: outcome.card, removedId: outcome.removed.id };
  }

  findAttachment(attachmentId: string): CardAttachment | null {
    for (const card of this.store.getState().cards) {
      const attachment = card.attachments?.find((entry) => entry.id === attachmentId);
      if (attachment) return { ...attachment };
    }
    return null;
  }

  async readAttachmentContent(attachmentId: string): Promise<{ attachment: CardAttachment; bytes: Buffer }> {
    const attachment = this.findAttachment(attachmentId);
    if (!attachment) throw new KanbanError('NOT_FOUND', 'That attachment no longer exists.', 404);
    try {
      const bytes = await this.attachmentStore.read(attachmentId);
      return { attachment, bytes };
    } catch (error) {
      this.log(`Could not read attachment file ${attachmentId}: ${logError(error)}`);
      throw new KanbanError(
        'ATTACHMENT_MISSING',
        `Attachment "${attachment.filename}" could not be read from the Kanban data folder.`,
        404,
      );
    }
  }

  async transition(cardId: string, input: unknown): Promise<{ card: Card }> {
    const body = requireRecord(input, 'transition request');
    assertKeys(body, ['to', 'expectedRevision'], 'transition request');
    const expectedRevision = readExpectedRevision(body);
    const card = await this.mutate((draft) => {
      const result = applyTransition(draft, cardId, body.to, expectedRevision, this.now());
      return { changed: result.changed, value: structuredClone(result.card) };
    });
    if (card.column === 'done') {
      this.enqueueEffect(() => this.markDoneSessionWork(card));
    }
    return { card };
  }

  async startCard(cardId: string, input: unknown): Promise<StartOutcome> {
    const body = requireRecord(input, 'start request');
    assertKeys(body, ['expectedRevision'], 'start request');
    const expectedRevision = readExpectedRevision(body);
    const outcome = await this.mutate((draft) => {
      const result = beginStart(draft, cardId, expectedRevision, this.now(), this.newAttemptId());
      return {
        changed: true,
        value: { card: structuredClone(result.card), start: result.start },
      };
    });
    return {
      card: outcome.card,
      attemptId: outcome.start.attemptId,
      launch: () => this.launchStart(outcome.start),
    };
  }

  async retryStart(cardId: string, input: unknown): Promise<StartOutcome> {
    const body = requireRecord(input, 'retry request');
    assertKeys(body, ['expectedRevision'], 'retry request');
    const expectedRevision = readExpectedRevision(body);
    const outcome = await this.mutate((draft) => {
      const result = beginRetryStart(draft, cardId, expectedRevision, this.now(), this.newAttemptId());
      return {
        changed: true,
        value: { card: structuredClone(result.card), start: result.start },
      };
    });
    return {
      card: outcome.card,
      attemptId: outcome.start.attemptId,
      launch: () => this.launchStart(outcome.start),
    };
  }

  async returnToReady(cardId: string, input: unknown): Promise<{ card: Card }> {
    const body = requireRecord(input, 'return request');
    assertKeys(body, ['expectedRevision'], 'return request');
    const expectedRevision = readExpectedRevision(body);
    const card = await this.mutate((draft) => {
      const result = returnToReady(draft, cardId, expectedRevision, this.now());
      return { changed: result.changed, value: structuredClone(result.card) };
    });
    return { card };
  }

  async deleteCard(cardId: string, input: unknown): Promise<{ deletedId: string }> {
    const body = input === undefined || input === null ? {} : requireRecord(input, 'delete request');
    assertKeys(body, ['expectedRevision'], 'delete request');
    let expectedRevision: number | undefined;
    if (Object.prototype.hasOwnProperty.call(body, 'expectedRevision')) {
      expectedRevision = readExpectedRevision(body);
    }
    const removed = await this.mutate((draft) => {
      const result = deleteCard(draft, cardId, expectedRevision);
      return { changed: result.changed, value: structuredClone(result.card) };
    });
    await this.cleanupRemovedCards([removed], `deleted card ${cardId}`);
    return { deletedId: cardId };
  }

  private async cleanupRemovedCards(cards: readonly Card[], context: string): Promise<void> {
    if (cards.length === 0) return;
    for (const card of cards) {
      if (!card.linkedSessionId) continue;
      const pending = this.pendingTitleRenames.get(card.linkedSessionId);
      if (pending && pending.cardId === card.id) this.pendingTitleRenames.delete(card.linkedSessionId);
    }
    const attachments = new Map<string, CardAttachment>();
    for (const card of cards) {
      for (const attachment of card.attachments ?? []) {
        if (!attachments.has(attachment.id)) attachments.set(attachment.id, attachment);
      }
    }
    if (attachments.size === 0) return;
    await mapWithConcurrency([...attachments.values()], 4, async (attachment) => {
      try {
        await this.attachmentStore.remove(attachment.id);
      } catch (error) {
        this.log(`Could not remove attachment file ${attachment.id} for ${context}: ${logError(error)}`);
      }
    });
  }

  private launchStart(start: StartPayload): void {
    let task: Promise<void>;
    task = this.runStart(start)
      .catch((error) => {
        this.log(`Start task failed for ${start.cardId}: ${logError(error)}`);
      })
      .finally(() => {
        this.background.delete(task);
      });
    this.background.add(task);
  }

  private async runStart(start: StartPayload): Promise<void> {
    let started: { sessionId: string; directory: string | null };
    try {
      let result: { sessionId?: unknown; directory?: unknown } | null | undefined;
      if (start.attachments.length > 0) {
        const files: AttachmentStartFile[] = [];
        for (const attachment of start.attachments) {
          let data: Buffer;
          try {
            data = await this.attachmentStore.read(attachment.id);
          } catch {
            throw new Error(`Attachment "${attachment.filename}" could not be read from the Kanban data folder.`);
          }
          files.push({ filename: attachment.filename, mimeType: attachment.mimeType, data });
        }
        result = await this.startAttachments(start, files);
      } else {
        result = await this.host.sessions.start(hostStartInput(start));
      }
      const sessionId = typeof result?.sessionId === 'string' ? result.sessionId.trim() : '';
      if (!sessionId) throw new Error('OpenChamber returned no session ID.');
      const directory = typeof result.directory === 'string' && result.directory.length > 0 ? result.directory : null;
      started = { sessionId, directory };
    } catch (error) {
      const message = describeError(error);
      try {
        await this.mutate((draft) => {
          const result = finishStartFailure(draft, start.cardId, start.attemptId, message, this.now());
          return { changed: result.changed, value: result.changed };
        });
      } catch (storeError) {
        this.log(`Could not record the failed start for ${start.cardId}: ${logError(storeError)}`);
      }
      this.resumePendingEventReconcile();
      return;
    }

    const pending: { entry: PendingTitleRename | null } = { entry: null };
    try {
      await this.mutate((draft) => {
        const result = finishStartSuccess(draft, start.cardId, start.attemptId, started, this.now());
        if (!result.changed) {
          this.log(`Session ${started.sessionId} started for ${start.cardId}, but the card or attempt no longer exists; the card was not linked.`);
        } else if (result.card && result.card.linkedSessionId && result.card.title !== start.title) {
          // The title was edited while the start was in flight. Push the latest
          // card title so the new session does not overwrite it on the next sync.
          pending.entry = this.rememberTitleRename(result.card, result.card.title);
        }
        return { changed: result.changed, value: result.changed };
      });
      if (pending.entry) this.enqueueTitleRename(pending.entry.sessionId);
    } catch (error) {
      if (pending.entry) this.forgetTitleRename(pending.entry);
      this.log(`Session ${started.sessionId} started for ${start.cardId}, but linking it failed: ${logError(error)}`);
    }
    this.resumePendingEventReconcile();
  }

  async handleSessionEvent(event: { type: string; sessionId: string }): Promise<{ changed: boolean; cardIds: string[] }> {
    if (event.type === 'session-deleted') {
      const outcome = await this.store.mutate((draft) => {
        const before = new Map(draft.cards.map((card) => [card.id, structuredClone(card)]));
        const applied = applySessionDeleted(draft, event.sessionId);
        const removed = applied.removedIds
          .map((id) => before.get(id))
          .filter((card): card is Card => Boolean(card));
        return { changed: applied.changed, value: { cardIds: applied.removedIds, removed } };
      });
      if (outcome.changed) {
        await this.cleanupRemovedCards(outcome.value.removed, `deleted session ${event.sessionId}`);
        this.schedulePublish();
      }
      return { changed: outcome.changed, cardIds: outcome.value.cardIds };
    }
    const result = await this.store.mutate((draft) => {
      const applied = applySessionEvent(draft, event, this.now());
      return { changed: applied.changed, value: applied.cardIds };
    });
    if (result.changed) this.schedulePublish();
    if (
      UNLINKED_SESSION_RECONCILE_EVENTS.has(event.type)
      && !this.store.getState().cards.some((card) => card.linkedSessionId === event.sessionId)
    ) {
      this.scheduleEventReconcile();
    }
    return { changed: result.changed, cardIds: result.value };
  }

  private hasStartingCard(): boolean {
    return this.store.getState().cards.some((card) => card.startAttempt?.state === 'starting');
  }

  /** Import a sidebar session that just became active without waiting for a board reopen. */
  private scheduleEventReconcile(): void {
    if (this.eventReconcileScheduled) return;
    if (this.hasStartingCard()) {
      // A board start is creating its own session; wait until it links so the
      // new session is not imported as a second card.
      this.eventReconcilePending = true;
      return;
    }
    this.eventReconcileScheduled = true;
    let task: Promise<void>;
    task = this.reconcile()
      .then(
        () => undefined,
        (error) => {
          this.log(`Event-triggered reconciliation failed: ${logError(error)}`);
        },
      )
      .finally(() => {
        this.eventReconcileScheduled = false;
        this.background.delete(task);
        if (this.eventReconcilePending) {
          this.eventReconcilePending = false;
          this.scheduleEventReconcile();
        }
      });
    this.background.add(task);
  }

  private resumePendingEventReconcile(): void {
    if (!this.eventReconcilePending) return;
    this.eventReconcilePending = false;
    this.scheduleEventReconcile();
  }

  reconcile(): Promise<ReconcileReport> {
    const run = this.reconcileChain.then(
      () => this.reconcileNow(),
      () => this.reconcileNow(),
    );
    this.reconcileChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async reconcileNow(): Promise<ReconcileReport> {
    if (this.store.storageError) {
      throw new KanbanError('STATE_UNREADABLE', this.store.storageError, 409);
    }

    const changedIds = new Set<string>();
    const syncStartedAt = this.now();
    let sessionSync: OpenChamberSessionSync | null = null;
    try {
      sessionSync = await this.readSessionSync();
      this.lastSessionSyncError = null;
    } catch (error) {
      const message = describeError(error);
      if (message !== this.lastSessionSyncError) {
        this.log(`Could not sync OpenChamber sessions: ${message}`);
        this.lastSessionSyncError = message;
      }
    }

    if (sessionSync !== null) {
      const { titles, existingSessionIds, complete } = sessionSync;
      const knownSessionIds = complete ? existingSessionIds : undefined;
      const now = this.now();
      const retryRenameSessions = new Set<string>();
      const initialSidebarSince = typeof sessionSync.latestSidebarCreatedAt === 'number'
        ? sessionSync.latestSidebarCreatedAt
        : syncStartedAt;
      const syncOutcome = await this.store.mutate((draft) => {
        const before = new Map(draft.cards.map((card) => [card.id, structuredClone(card)]));
        let baselineChanged = false;
        if (typeof draft.sidebarSyncSince !== 'number') {
          draft.sidebarSyncSince = initialSidebarSince;
          baselineChanged = true;
        }
        const sessions = mergeSessionsForSync(sessionSync, draft.sidebarSyncSince);
        const applied = applySessionSync(draft, sessions, {
          now,
          newId: () => this.newId(),
          existingSessionIds: knownSessionIds,
          syncStartedAt,
        });
        const removedCards = applied.removedIds
          .map((id) => before.get(id))
          .filter((card): card is Card => Boolean(card));
        const titlesForCards = new Map<string, string>();
        for (const [sessionId, title] of titles) {
          const pending = this.pendingTitleRenames.get(sessionId);
          if (pending) {
            if (sessionCardTitle(title) === pending.title) {
              this.forgetTitleRename(pending);
            } else {
              // A local card rename has not reached OpenChamber yet. Keep the
              // card title and retry the push instead of reverting to stale data.
              retryRenameSessions.add(sessionId);
              continue;
            }
          }
          titlesForCards.set(sessionId, title);
        }
        for (const sessionId of this.pendingTitleRenames.keys()) {
          if (!titles.has(sessionId)) retryRenameSessions.add(sessionId);
        }
        const titleApplied = applySessionTitleSync(draft, titlesForCards, now);
        return {
          changed: applied.changed || titleApplied.changed || baselineChanged,
          value: { applied, titleApplied, removedCards, sessions },
        };
      });
      for (const id of syncOutcome.value.applied.changedIds) changedIds.add(id);
      for (const id of syncOutcome.value.titleApplied.cardIds) changedIds.add(id);
      await this.cleanupRemovedCards(syncOutcome.value.removedCards, 'a card removed from the board');
      for (const sessionId of retryRenameSessions) this.enqueueTitleRename(sessionId);

      for (const session of syncOutcome.value.sessions) {
        const sessionId = session.sessionId.trim();
        if (!sessionId) continue;
        if (session.workState === 'done') this.workMarkedSessions.add(sessionId);
        else this.workMarkedSessions.delete(sessionId);
      }
    }

    const snapshot = this.store.getState();
    const candidates = snapshot.cards
      .filter((card) => card.linkedSessionId !== null && (card.column === 'in-progress' || card.column === 'review'))
      .map((card) => ({ cardId: card.id, title: card.title, sessionId: card.linkedSessionId as string }));

    const checks = await mapWithConcurrency(candidates, 6, async (candidate): Promise<CheckOutcome> => {
      try {
        const result = await this.host.sessions.status(candidate.sessionId);
        const status = result?.status;
        if (status !== 'idle' && status !== 'busy' && status !== 'waiting') {
          throw new Error(`OpenChamber returned an unknown session status: ${String(status)}`);
        }
        return { ...candidate, status };
      } catch (error) {
        return { ...candidate, error: describeError(error) };
      }
    });

    const successful = checks.filter((check): check is CheckSuccess => check.status !== undefined);
    if (successful.length > 0) {
      const outcome = await this.store.mutate((draft) => {
        const applied = applyReconcileResults(
          draft,
          successful.map((check) => ({ cardId: check.cardId, sessionId: check.sessionId, status: check.status })),
          this.now(),
        );
        return { changed: applied.changed, value: applied.cardIds };
      });
      for (const id of outcome.value) changedIds.add(id);
    }

    const current = this.store.getState();
    const errors: ReconcileError[] = checks
      .filter((check): check is CheckFailure => check.error !== undefined)
      .filter((check) => {
        const card = current.cards.find((entry) => entry.id === check.cardId);
        return Boolean(card && card.linkedSessionId === check.sessionId && (card.column === 'in-progress' || card.column === 'review'));
      })
      .map((check) => ({
        cardId: check.cardId,
        title: check.title,
        sessionId: check.sessionId,
        error: check.error,
      }));

    const notice = errors.length === 0
      ? null
      : errors.length === 1
        ? "Couldn't check 1 linked session. That card was left unchanged."
        : `Couldn't check ${errors.length} linked sessions. Those cards were left unchanged.`;

    // Mark Done cards' sessions as done in OpenChamber's In work list, then
    // rebuild marks from saved cards and tell open panels to reload. Retrying
    // Done cards here covers cards that were already Done on startup and any
    // earlier metadata write that failed.
    this.enqueueEffect(() => this.syncDoneSessionWork());

    // Rebuild marks from saved cards and tell open panels to reload. Setting a
    // mark to the same value is free for the host, so reconciliation always
    // re-asserts desired marks (and retries any that failed earlier).
    this.schedulePublish(true);

    const changedIdList = [...changedIds];
    return {
      ok: true,
      checked: candidates.length,
      changed: changedIdList.length,
      changedIds: changedIdList,
      errors,
      notice,
    };
  }

  private enqueueEffect(task: () => Promise<void>): void {
    const run = this.effectChain.then(task, task);
    this.effectChain = run.then(
      () => undefined,
      () => undefined,
    );
    let tracked: Promise<void>;
    tracked = run
      .catch((error) => {
        this.log(`Background task failed: ${logError(error)}`);
      })
      .then(() => {
        this.effects.delete(tracked);
      });
    this.effects.add(tracked);
  }

  private schedulePublish(rebuildMarks = false): void {
    this.enqueueEffect(async () => {
      await this.syncMarksNow(rebuildMarks);
      try {
        await this.host.emit(STATE_CHANGED_TOPIC, { at: this.now() });
      } catch (error) {
        this.log(`Could not notify open panels: ${describeError(error)}`);
      }
    });
  }

  private async syncMarksNow(rebuildMarks = false): Promise<void> {
    const desired = new Set(computeDesiredMarkSessions(this.store.getState().cards));
    const sessions = new Set<string>([...desired, ...this.markedSessions]);
    for (const sessionId of sessions) {
      if (desired.has(sessionId)) {
        if (!rebuildMarks && this.markedSessions.has(sessionId)) continue;
        try {
          await this.host.setMark({ sessionId }, NEEDS_INPUT_MARK);
          this.markedSessions.add(sessionId);
        } catch (error) {
          this.log(`Could not set the sidebar mark for ${sessionId}: ${describeError(error)}`);
        }
      } else {
        try {
          await this.host.setMark({ sessionId }, null);
          this.markedSessions.delete(sessionId);
        } catch (error) {
          this.log(`Could not clear the sidebar mark for ${sessionId}: ${describeError(error)}`);
        }
      }
    }
  }

  private rememberTitleRename(card: Card, title: string): PendingTitleRename | null {
    if (!card.linkedSessionId || !title) return null;
    const existing = this.pendingTitleRenames.get(card.linkedSessionId);
    if (existing && existing.cardId === card.id && existing.title === title) return existing;
    const pending: PendingTitleRename = {
      cardId: card.id,
      sessionId: card.linkedSessionId,
      directory: card.linkedDirectory,
      title,
    };
    this.pendingTitleRenames.set(pending.sessionId, pending);
    return pending;
  }

  private forgetTitleRename(pending: PendingTitleRename): void {
    if (this.pendingTitleRenames.get(pending.sessionId) === pending) {
      this.pendingTitleRenames.delete(pending.sessionId);
    }
  }

  private enqueueTitleRename(sessionId: string): void {
    this.enqueueEffect(() => this.pushPendingTitleRename(sessionId));
  }

  private async pushPendingTitleRename(sessionId: string): Promise<void> {
    const pending = this.pendingTitleRenames.get(sessionId);
    if (!pending) return;
    const card = this.store.getState().cards.find((entry) => entry.id === pending.cardId);
    if (!card || card.linkedSessionId !== sessionId || card.title !== pending.title) {
      this.forgetTitleRename(pending);
      return;
    }
    try {
      await this.renameSessionTitle({
        sessionId,
        directory: pending.directory ?? card.linkedDirectory,
        title: pending.title,
      });
      this.forgetTitleRename(pending);
    } catch (error) {
      const message = describeError(error);
      if (/\bHTTP (400|404)\b/.test(message)) this.forgetTitleRename(pending);
      this.log(`Could not rename OpenChamber session ${sessionId}: ${message}`);
    }
  }

  private async markDoneSessionWork(card: Card): Promise<void> {
    const sessionId = card.linkedSessionId;
    if (!sessionId) return;
    try {
      await this.markSessionWorkDone({
        sessionId,
        directory: card.linkedDirectory,
        doneAt: card.doneAt ?? this.now(),
      });
      this.workMarkedSessions.add(sessionId);
    } catch (error) {
      this.log(`Could not mark session ${sessionId} as done in OpenChamber: ${describeError(error)}`);
    }
  }

  private async syncDoneSessionWork(): Promise<void> {
    const cards = this.store.getState().cards.filter(
      (card) => card.column === 'done'
        && card.linkedSessionId !== null
        && !this.workMarkedSessions.has(card.linkedSessionId),
    );
    if (cards.length === 0) return;
    await mapWithConcurrency(cards, 4, async (card) => {
      await this.markDoneSessionWork(card);
    });
  }

  /** Test helper: wait for queued mark and state-changed work to settle. */
  async flushEffects(): Promise<void> {
    for (let i = 0; i < 20; i += 1) {
      const pending = [...this.effects];
      if (pending.length === 0) break;
      await Promise.all(pending);
    }
    await this.reconcileChain.catch(() => undefined);
  }

  /** Test helper: wait for background start tasks that are still running. */
  async flushStarts(): Promise<void> {
    while (this.background.size > 0) {
      await Promise.all([...this.background]);
    }
  }
}

type CheckBase = {
  cardId: string;
  title: string;
  sessionId: string;
};

type CheckSuccess = CheckBase & { status: SessionStatus; error?: undefined };
type CheckFailure = CheckBase & { status?: undefined; error: string };
type CheckOutcome = CheckSuccess | CheckFailure;
