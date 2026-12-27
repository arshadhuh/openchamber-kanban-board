import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  ATTACHMENTS_MAX,
  ATTACHMENT_FILENAME_MAX,
  ATTACHMENT_MAX_BYTES,
  CHATS_SCOPE,
  CHATS_SCOPE_ID,
  INTERRUPTED_START_MESSAGE,
  KanbanError,
  TITLE_MAX,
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
  cardsForColumn,
  cleanAttachmentFilename,
  cleanAttachmentMimeType,
  computeDesiredMarkSessions,
  createCard,
  deleteCard,
  emptyState,
  finishStartFailure,
  finishStartSuccess,
  hostStartInput,
  parseStoredState,
  patchFromBody,
  readExpectedRevision,
  readyProblems,
  reconcileTarget,
  recoverInterruptedStarts,
  removeCardAttachment,
  returnToReady,
  type Card,
  type KanbanState,
  type SessionStatus,
  type SyncedSession,
} from '../src/shared/domain.ts';

const NOW = 1_800_000_000_000;
const DEMO_PROJECT = { id: 'path_demo', label: 'Demo' };

function captureError(fn: () => unknown): KanbanError {
  try {
    fn();
  } catch (error) {
    if (error instanceof KanbanError) return error;
    throw error;
  }
  throw new Error('Expected a KanbanError.');
}

function expectCode(fn: () => unknown, code: string): KanbanError {
  const error = captureError(fn);
  expect(error.code).toBe(code);
  return error;
}

function makeDraft(id = 'card_1', input: Record<string, unknown> = {}): { state: KanbanState; card: Card } {
  const state = emptyState();
  const card = createCard(state, {
    title: 'Task',
    prompt: 'Do the thing',
    project: DEMO_PROJECT,
    ...input,
  }, { now: NOW, id });
  return { state, card };
}

function makeReady(id = 'card_1'): { state: KanbanState; card: Card } {
  const { state } = makeDraft(id);
  applyTransition(state, id, 'ready', 1, NOW + 1);
  return { state, card: state.cards[0]! };
}

function makeLinked(id = 'card_1', sessionId = 'ses_1'): { state: KanbanState; card: Card; attemptId: string } {
  const { state, card } = makeReady(id);
  const attemptId = `att_${id}`;
  beginStart(state, id, card.revision, NOW + 2, attemptId);
  finishStartSuccess(state, id, attemptId, { sessionId, directory: `/tmp/${sessionId}` }, NOW + 3);
  return { state, card: state.cards[0]!, attemptId };
}

function makeReview(id = 'card_1', reason: 'needs-input' | 'finished' | 'failed' = 'needs-input', sessionId = 'ses_1'): { state: KanbanState; card: Card } {
  const { state } = makeLinked(id, sessionId);
  const type = reason === 'needs-input' ? 'question-asked' : reason === 'finished' ? 'turn-finished' : 'turn-failed';
  applySessionEvent(state, { type, sessionId }, NOW + 10);
  return { state, card: state.cards[0]! };
}

function makeFailed(id = 'card_1', message = 'Project not found'): { state: KanbanState; card: Card; attemptId: string } {
  const { state, card } = makeReady(id);
  const attemptId = `att_${id}`;
  beginStart(state, id, card.revision, NOW + 2, attemptId);
  finishStartFailure(state, id, attemptId, message, NOW + 3);
  return { state, card: state.cards[0]!, attemptId };
}

describe('Draft and create rules', () => {
  test('new cards are Draft, newest first, with default model and agent', () => {
    const state = emptyState();
    const first = createCard(state, { title: ' First ', prompt: 'Do it', project: DEMO_PROJECT }, { now: NOW, id: 'card_1' });
    expect(first.title).toBe('First');
    expect(first.column).toBe('draft');
    expect(first.model).toBeNull();
    expect(first.variant).toBeNull();
    expect(first.agent).toBeNull();
    expect(first.revision).toBe(1);
    expect(first.startAttempt).toBeNull();
    expect(first.linkedSessionId).toBeNull();
    expect(state.lastUsedProject).toEqual(DEMO_PROJECT);

    const second = createCard(state, { title: 'Second' }, { now: NOW + 1, id: 'card_2' });
    expect(second.project).toEqual(DEMO_PROJECT);
    expect(state.cards.map((card) => card.id)).toEqual(['card_2', 'card_1']);
  });

  test('create accepts model, thinking, and agent overrides', () => {
    const state = emptyState();
    const card = createCard(
      state,
      {
        title: 'With overrides',
        model: { providerID: 'openrouter', modelID: 'vendor/model-x' },
        variant: '  max  ',
        agent: '  build  ',
      },
      { now: NOW, id: 'card_1' },
    );
    expect(card.model).toEqual({ providerID: 'openrouter', modelID: 'vendor/model-x' });
    expect(card.variant).toBe('max');
    expect(card.agent).toBe('build');
    expectCode(() => createCard(state, { agent: 'x'.repeat(81) }, { now: NOW + 1, id: 'card_2' }), 'VALIDATION');
    expectCode(() => createCard(state, { variant: 'v'.repeat(65) }, { now: NOW + 1, id: 'card_2' }), 'VALIDATION');
    expect(state.cards).toHaveLength(1);
  });

  test('Draft may start incomplete, but an untitled/empty-prompt card cannot move to Ready', () => {
    const state = emptyState();
    const card = createCard(state, {}, { now: NOW, id: 'card_1' });
    expect(card.title).toBe('');
    expect(card.prompt).toBe('');
    expect(card.project).toEqual(CHATS_SCOPE);
    expect(state.lastUsedProject).toEqual(CHATS_SCOPE);

    expectCode(() => applyTransition(state, 'card_1', 'ready', 1, NOW), 'VALIDATION');
    applyCardPatch(state, 'card_1', { title: 'Do it' }, 1, NOW + 1);
    expectCode(() => applyTransition(state, 'card_1', 'ready', 2, NOW + 2), 'VALIDATION');
    applyCardPatch(state, 'card_1', { prompt: '   ' }, 2, NOW + 3);
    expectCode(() => applyTransition(state, 'card_1', 'ready', 3, NOW + 4), 'VALIDATION');
    applyCardPatch(state, 'card_1', { prompt: 'Real prompt' }, 3, NOW + 5);
    applyTransition(state, 'card_1', 'ready', 4, NOW + 6);
    expect(state.cards[0]!.column).toBe('ready');
  });

  test('create rejects invalid project scopes and unknown fields', () => {
    const state = emptyState();
    expectCode(() => createCard(state, { project: { id: '', label: 'X' } }, { now: NOW, id: 'c' }), 'VALIDATION');
    expectCode(() => createCard(state, { project: { id: 'path_x' } }, { now: NOW, id: 'c' }), 'VALIDATION');
    expectCode(() => createCard(state, { sneaky: true }, { now: NOW, id: 'c' }), 'VALIDATION');
    expect(state.cards).toHaveLength(0);
  });

  test('Chats scope always normalizes its label', () => {
    const { card } = makeDraft('c', { project: { id: CHATS_SCOPE_ID, label: 'Anything' } });
    expect(card.project).toEqual(CHATS_SCOPE);
  });
});

describe('Field locks and editing rules', () => {
  test('Draft: title, prompt, project, model, thinking, and agent editable', () => {
    const { state, card } = makeDraft();
    applyCardPatch(state, 'card_1', { title: 'New title', prompt: 'New prompt', project: { id: 'path_other', label: 'Other' } }, card.revision, NOW + 1);
    expect(state.cards[0]!.title).toBe('New title');
    expect(state.cards[0]!.prompt).toBe('New prompt');
    expect(state.cards[0]!.project).toEqual({ id: 'path_other', label: 'Other' });
    expect(state.lastUsedProject).toEqual({ id: 'path_other', label: 'Other' });
    let current = state.cards[0]!;
    applyCardPatch(state, 'card_1', { model: { providerID: 'p', modelID: 'm' } }, current.revision, NOW + 2);
    current = state.cards[0]!;
    expect(current.model).toEqual({ providerID: 'p', modelID: 'm' });
    applyCardPatch(state, 'card_1', { variant: '  high  ' }, current.revision, NOW + 3);
    current = state.cards[0]!;
    expect(current.variant).toBe('high');
    applyCardPatch(state, 'card_1', { agent: '  build  ' }, current.revision, NOW + 4);
    current = state.cards[0]!;
    expect(current.agent).toBe('build');
    applyCardPatch(state, 'card_1', { model: null, variant: '', agent: '' }, current.revision, NOW + 5);
    expect(state.cards[0]!.model).toBeNull();
    expect(state.cards[0]!.variant).toBeNull();
    expect(state.cards[0]!.agent).toBeNull();
  });

  test('Ready locks the prompt but keeps title, project, model, thinking, agent editable', () => {
    const { state, card } = makeReady();
    expect(card.column).toBe('ready');
    const promptError = expectCode(() => applyCardPatch(state, 'card_1', { prompt: 'Changed' }, card.revision, NOW + 2), 'CARD_LOCKED');
    expect(promptError.message).toContain('prompt is locked');

    applyCardPatch(state, 'card_1', { title: 'Renamed' }, card.revision, NOW + 3);
    let current = state.cards[0]!;
    applyCardPatch(state, 'card_1', { project: { id: 'path_other', label: 'Other' } }, current.revision, NOW + 4);
    current = state.cards[0]!;
    applyCardPatch(state, 'card_1', { model: { providerID: 'opencode-go', modelID: 'model-x' } }, current.revision, NOW + 5);
    current = state.cards[0]!;
    applyCardPatch(state, 'card_1', { variant: '  max  ' }, current.revision, NOW + 6);
    current = state.cards[0]!;
    applyCardPatch(state, 'card_1', { agent: '  build  ' }, current.revision, NOW + 7);
    current = state.cards[0]!;
    expect(current).toMatchObject({
      title: 'Renamed',
      prompt: 'Do the thing',
      project: { id: 'path_other', label: 'Other' },
      model: { providerID: 'opencode-go', modelID: 'model-x' },
      variant: 'max',
      agent: 'build',
    });

    applyCardPatch(state, 'card_1', { model: null, variant: null, agent: '' }, current.revision, NOW + 8);
    current = state.cards[0]!;
    expect(current.model).toBeNull();
    expect(current.variant).toBeNull();
    expect(current.agent).toBeNull();

    expectCode(() => applyCardPatch(state, 'card_1', { title: '   ' }, current.revision, NOW + 9), 'VALIDATION');
    expectCode(() => applyCardPatch(state, 'card_1', { agent: 'x'.repeat(81) }, current.revision, NOW + 9), 'VALIDATION');
    expectCode(() => applyCardPatch(state, 'card_1', { variant: 'v'.repeat(65) }, current.revision, NOW + 9), 'VALIDATION');
  });

  test('In Progress and Review freeze prompt, project, model, thinking, and agent; title stays editable', () => {
    for (const setup of [makeLinked, makeReview]) {
      const { state, card } = setup();
      const column = card.column;
      for (const patch of [
        { prompt: 'changed' },
        { project: { id: 'path_other', label: 'Other' } },
        { model: { providerID: 'p', modelID: 'm' } },
        { variant: 'max' },
        { agent: 'build' },
      ]) {
        expectCode(() => applyCardPatch(state, 'card_1', patch, card.revision, NOW + 20), 'CARD_LOCKED');
      }
      applyCardPatch(state, 'card_1', { title: 'Renamed while ' + column }, card.revision, NOW + 21);
      expect(state.cards[0]!.title).toBe('Renamed while ' + column);
    }
  });

  test('stale revisions are rejected and patches with no actual changes do not bump revision', () => {
    const { state, card } = makeReady();
    const conflict = expectCode(() => applyCardPatch(state, 'card_1', { title: 'X' }, card.revision + 1, NOW + 2), 'REVISION_CONFLICT');
    expect(conflict.status).toBe(409);
    expectCode(() => applyTransition(state, 'card_1', 'draft', card.revision + 1, NOW + 2), 'REVISION_CONFLICT');
    const same = applyCardPatch(state, 'card_1', { title: card.title, agent: '' }, card.revision, NOW + 3);
    expect(same.changed).toBe(false);
    expect(state.cards[0]!.revision).toBe(card.revision);
  });

  test('patch body parsing validates unknown fields, expectedRevision, and emptiness', () => {
    expectCode(() => patchFromBody({ expectedRevision: 1, nope: true }), 'VALIDATION');
    expectCode(() => patchFromBody({ title: 'x' }), 'VALIDATION');
    expectCode(() => patchFromBody({ expectedRevision: 1 }), 'VALIDATION');
    expectCode(() => readExpectedRevision({ expectedRevision: 0 }), 'VALIDATION');
    expectCode(() => readExpectedRevision({ expectedRevision: 1.5 }), 'VALIDATION');
    expect(patchFromBody({ expectedRevision: 2, title: 'A', agent: null })).toEqual({
      expectedRevision: 2,
      patch: { title: 'A', agent: null },
    });
  });

  test('Done cards are read-only except delete', () => {
    const { state, card } = makeReview();
    applyTransition(state, 'card_1', 'done', card.revision, NOW + 30);
    const done = state.cards[0]!;
    expect(done.column).toBe('done');
    expect(done.doneAt).toBe(NOW + 30);
    expect(done.reviewReason).toBeNull();
    for (const patch of [{ title: 'x' }, { prompt: 'x' }, { project: DEMO_PROJECT }, { model: null }, { variant: 'max' }, { agent: 'build' }]) {
      expectCode(() => applyCardPatch(state, 'card_1', patch, done.revision, NOW + 31), 'CARD_LOCKED');
    }
    deleteCard(state, 'card_1', done.revision);
    expect(state.cards).toHaveLength(0);
  });
});

describe('Manual transitions and Done finality', () => {
  test('Ready -> Draft is allowed on a clean Ready card and unlocks the prompt', () => {
    const { state, card } = makeReady();
    applyTransition(state, 'card_1', 'draft', card.revision, NOW + 2);
    expect(state.cards[0]!.column).toBe('draft');
    applyCardPatch(state, 'card_1', { prompt: 'Now editable' }, state.cards[0]!.revision, NOW + 3);
    expect(state.cards[0]!.prompt).toBe('Now editable');
  });

  test('Done is reachable only from Review and is final', () => {
    const { state: draftState, card: draftCard } = makeDraft();
    expectCode(() => applyTransition(draftState, 'card_1', 'done', draftCard.revision, NOW), 'INVALID_TRANSITION');
    const { state: readyState, card: readyCard } = makeReady();
    expectCode(() => applyTransition(readyState, 'card_1', 'done', readyCard.revision, NOW), 'INVALID_TRANSITION');
    const { state: linkedState, card: linkedCard } = makeLinked();
    expectCode(() => applyTransition(linkedState, 'card_1', 'done', linkedCard.revision, NOW), 'INVALID_TRANSITION');
    expectCode(() => applyTransition(linkedState, 'card_1', 'ready', linkedCard.revision, NOW), 'INVALID_TRANSITION');
    expectCode(() => applyTransition(linkedState, 'card_1', 'draft', linkedCard.revision, NOW), 'INVALID_TRANSITION');

    const { state, card } = makeReview();
    applyTransition(state, 'card_1', 'done', card.revision, NOW + 40);
    const done = state.cards[0]!;
    for (const to of ['draft', 'ready', 'review']) {
      expectCode(() => applyTransition(state, 'card_1', to, done.revision, NOW + 41), 'INVALID_TRANSITION');
    }
    expectCode(() => applyTransition(state, 'card_1', 'done', done.revision, NOW + 41), 'INVALID_TRANSITION');
    expectCode(() => applyTransition(state, 'card_1', 'weird', done.revision, NOW + 41), 'INVALID_TRANSITION');
  });

  test('only manual targets are accepted', () => {
    const { state, card } = makeReview();
    expectCode(() => applyTransition(state, 'card_1', 'review', card.revision, NOW), 'INVALID_TRANSITION');
    expectCode(() => applyTransition(state, 'card_1', 'in-progress', card.revision, NOW), 'INVALID_TRANSITION');
  });
});

describe('Start attempts, failures, and return to Ready', () => {
  test('start persists an attempt, moves to In Progress, and guards duplicates and linked cards', () => {
    const { state, card } = makeReady();
    const readyRevision = card.revision;
    const { card: started, start } = beginStart(state, 'card_1', card.revision, NOW + 2, 'att_1');
    expect(started.column).toBe('in-progress');
    expect(started.startAttempt).toEqual({ id: 'att_1', state: 'starting', startedAt: NOW + 2 });
    expect(started.revision).toBe(readyRevision + 1);
    expect(start.attemptId).toBe('att_1');
    expect(start.prompt).toBe('Do the thing');

    expectCode(() => beginStart(state, 'card_1', started.revision, NOW + 3, 'att_2'), 'START_IN_FLIGHT');
    // Even a stale revision still gets the in-flight guard rather than a second attempt.
    expectCode(() => beginStart(state, 'card_1', 1, NOW + 3, 'att_2'), 'START_IN_FLIGHT');
    expectCode(() => beginRetryStart(state, 'card_1', started.revision, NOW + 3, 'att_2'), 'START_IN_FLIGHT');

    // An old attempt id (for example a second click) cannot finish the newer attempt.
    expect(finishStartFailure(state, 'card_1', 'att_other', 'nope', NOW + 4).changed).toBe(false);
    expect(state.cards[0]!.startAttempt?.state).toBe('starting');

    finishStartSuccess(state, 'card_1', 'att_1', { sessionId: 'ses_1', directory: null }, NOW + 5);
    const linked = state.cards[0]!;
    expect(linked.column).toBe('in-progress');
    expect(linked.startAttempt).toBeNull();
    expect(linked.linkedSessionId).toBe('ses_1');
    expect(linked.linkedDirectory).toBeNull();
    expect(linked.linkedAt).toBe(NOW + 5);

    expectCode(() => beginStart(state, 'card_1', linked.revision, NOW + 6, 'att_3'), 'ALREADY_STARTED');
    expectCode(() => beginRetryStart(state, 'card_1', linked.revision, NOW + 6, 'att_3'), 'ALREADY_STARTED');
    expectCode(() => returnToReady(state, 'card_1', linked.revision, NOW + 6), 'ALREADY_STARTED');
    expectCode(() => applyTransition(state, 'card_1', 'draft', linked.revision, NOW + 6), 'INVALID_TRANSITION');
  });

  test('start requires Ready, current revision, and complete fields', () => {
    const { state: draftState, card: draftCard } = makeDraft();
    expectCode(() => beginStart(draftState, 'card_1', draftCard.revision, NOW, 'att'), 'INVALID_TRANSITION');

    const { state, card } = makeReady();
    expectCode(() => beginStart(state, 'card_1', card.revision + 1, NOW, 'att'), 'REVISION_CONFLICT');
    expectCode(() => beginRetryStart(state, 'card_1', card.revision, NOW, 'att'), 'INVALID_TRANSITION');
    expectCode(() => returnToReady(state, 'card_1', card.revision, NOW), 'INVALID_TRANSITION');
    // A failed start cannot be restarted through the normal start route.
    const failed = makeFailed();
    expectCode(() => beginStart(failed.state, 'card_1', failed.card.revision, NOW + 20, 'att_x'), 'INVALID_TRANSITION');
  });

  test('failure stays In Progress with a flag and never retries automatically', () => {
    const { state, card, attemptId } = makeFailed('card_1', 'Project not found: path_gone');
    expect(card.column).toBe('in-progress');
    expect(card.linkedSessionId).toBeNull();
    expect(card.startAttempt).toMatchObject({
      id: attemptId,
      state: 'failed',
      error: 'Project not found: path_gone',
      endedAt: NOW + 3,
    });
    expect(card.startAttempt?.startedAt).toBe(NOW + 2);
    expect(state.cards[0]!.revision).toBeGreaterThan(card.revision - 1);

    // Explicit retry replaces the failed attempt with a new persisted one.
    const retry = beginRetryStart(state, 'card_1', card.revision, NOW + 10, 'att_retry');
    expect(retry.card.startAttempt).toEqual({ id: 'att_retry', state: 'starting', startedAt: NOW + 10 });
    expect(retry.card.column).toBe('in-progress');
    // The old failed attempt's id cannot complete the retry.
    expect(finishStartSuccess(state, 'card_1', attemptId, { sessionId: 'ses_old', directory: null }, NOW + 11).changed).toBe(false);
    expect(state.cards[0]!.startAttempt?.state).toBe('starting');
  });

  test('retry needs a current revision and a failed or interrupted attempt', () => {
    const { state, card } = makeFailed();
    expectCode(() => beginRetryStart(state, 'card_1', card.revision + 1, NOW + 10, 'att_2'), 'REVISION_CONFLICT');
    const retry = beginRetryStart(state, 'card_1', card.revision, NOW + 10, 'att_2');
    finishStartFailure(state, 'card_1', 'att_2', 'Second failure', NOW + 11);
    expect(state.cards[0]!.startAttempt?.error).toBe('Second failure');
    expect(retry.card.startAttempt?.id).toBe('att_2');
  });

  test('Return to Ready clears the failed attempt, keeps the prompt locked, and allows Ready -> Draft afterwards', () => {
    const { state, card } = makeFailed();
    expectCode(() => applyTransition(state, 'card_1', 'draft', card.revision, NOW + 5), 'INVALID_TRANSITION');
    expectCode(() => returnToReady(state, 'card_1', card.revision + 1, NOW + 6), 'REVISION_CONFLICT');

    const returned = returnToReady(state, 'card_1', card.revision, NOW + 7).card;
    expect(returned.column).toBe('ready');
    expect(returned.startAttempt).toBeNull();
    expect(returned.startedAt).toBeNull();
    expect(returned.linkedSessionId).toBeNull();
    expect(returned.startedAt).toBeNull();

    // Project, model, and agent are editable again; the prompt stays locked.
    applyCardPatch(state, 'card_1', { project: { id: 'path_fixed', label: 'Fixed' } }, returned.revision, NOW + 8);
    let current = state.cards[0]!;
    applyCardPatch(state, 'card_1', { model: { providerID: 'p', modelID: 'm' } }, current.revision, NOW + 9);
    current = state.cards[0]!;
    applyCardPatch(state, 'card_1', { agent: 'build' }, current.revision, NOW + 10);
    current = state.cards[0]!;
    expectCode(() => applyCardPatch(state, 'card_1', { prompt: 'Still locked' }, current.revision, NOW + 11), 'CARD_LOCKED');

    // The cleared attempt no longer blocks Ready -> Draft.
    applyTransition(state, 'card_1', 'draft', current.revision, NOW + 12);
    const draft = state.cards[0]!;
    applyCardPatch(state, 'card_1', { prompt: 'Now editable' }, draft.revision, NOW + 13);
    expect(state.cards[0]!.prompt).toBe('Now editable');
  });

  test('Return to Ready is rejected while a start is in flight', () => {
    const { state, card } = makeReady();
    beginStart(state, 'card_1', card.revision, NOW + 2, 'att_1');
    const starting = state.cards[0]!;
    expectCode(() => returnToReady(state, 'card_1', starting.revision, NOW + 3), 'START_IN_FLIGHT');
    expect(state.cards[0]!.column).toBe('in-progress');
    expect(state.cards[0]!.startAttempt?.state).toBe('starting');
  });

  test('a service restart interrupts unfinished starts exactly once and leaves failures alone', () => {
    const { state, card } = makeReady();
    beginStart(state, 'card_1', card.revision, NOW + 2, 'att_1');
    const startingRevision = state.cards[0]!.revision;
    const failed = makeFailed('card_2');
    state.cards.push(...failed.state.cards);

    const changed = recoverInterruptedStarts(state, NOW + 50);
    expect(changed).toEqual(['card_1']);
    const interrupted = state.cards.find((entry) => entry.id === 'card_1')!;
    expect(interrupted.column).toBe('in-progress');
    expect(interrupted.startAttempt).toEqual({
      id: 'att_1',
      state: 'interrupted',
      startedAt: NOW + 2,
      endedAt: NOW + 50,
      error: INTERRUPTED_START_MESSAGE,
    });
    expect(interrupted.revision).toBe(startingRevision + 1);
    const stillFailed = state.cards.find((entry) => entry.id === 'card_2')!;
    expect(stillFailed.startAttempt?.state).toBe('failed');

    // No attempt is resumed: recovery is idempotent, and retry/return still work.
    expect(recoverInterruptedStarts(state, NOW + 60)).toEqual([]);
    expectCode(() => returnToReady(state, 'card_1', interrupted.revision + 1, NOW + 61), 'REVISION_CONFLICT');
    returnToReady(state, 'card_1', interrupted.revision, NOW + 62);
    expect(state.cards.find((entry) => entry.id === 'card_1')!.column).toBe('ready');
  });

  test('host start input omits unset model, thinking, and agent and formats overrides', () => {
    const { state, card } = makeReady();
    const simple = beginStart(state, 'card_1', card.revision, NOW + 2, 'att_simple');
    const defaultInput = hostStartInput(simple.start);
    expect(defaultInput).toEqual({
      projectId: 'path_demo',
      title: 'Task',
      prompt: 'Do the thing',
    });
    expect('model' in defaultInput).toBe(false);
    expect('variant' in defaultInput).toBe(false);
    expect('agent' in defaultInput).toBe(false);

    const state2 = emptyState();
    createCard(state2, { title: 'Chats task', prompt: 'Prompt', project: { id: CHATS_SCOPE_ID, label: 'Chats' } }, { now: NOW, id: 'c2' });
    applyTransition(state2, 'c2', 'ready', 1, NOW + 1);
    applyCardPatch(
      state2,
      'c2',
      { model: { providerID: 'openrouter', modelID: 'vendor/model-x' }, variant: 'max', agent: 'build' },
      2,
      NOW + 2,
    );
    const started = beginStart(state2, 'c2', 3, NOW + 3, 'att_2');
    expect(hostStartInput(started.start)).toEqual({
      projectId: CHATS_SCOPE_ID,
      title: 'Chats task',
      prompt: 'Prompt',
      model: 'openrouter/vendor/model-x',
      variant: 'max',
      agent: 'build',
    });
  });

  test('beginStart snapshots prompt/title/model so later edits do not alter the host call', () => {
    const { state, card } = makeReady();
    applyCardPatch(state, 'card_1', { model: { providerID: 'p', modelID: 'm' } }, card.revision, NOW + 1);
    const current = state.cards[0]!;
    const { start } = beginStart(state, 'card_1', current.revision, NOW + 2, 'att_1');
    applyCardPatch(state, 'card_1', { title: 'Renamed while starting' }, state.cards[0]!.revision, NOW + 3);
    expect(start.title).toBe('Task');
    expect(start.prompt).toBe('Do the thing');
    expect(start.model).toEqual({ providerID: 'p', modelID: 'm' });
    finishStartSuccess(state, 'card_1', 'att_1', { sessionId: 'ses_1', directory: '/d' }, NOW + 4);
    expect(state.cards[0]!.title).toBe('Renamed while starting');
    expect(state.cards[0]!.linkedSessionId).toBe('ses_1');
  });
});

describe('Prompt attachments', () => {
  test('cleans filenames and MIME types for storage', () => {
    expect(cleanAttachmentFilename('  C:\\Users\\me\\shot.png  ')).toBe('shot.png');
    expect(cleanAttachmentFilename('folder/photo.jpg')).toBe('photo.jpg');
    expect(cleanAttachmentFilename('bad\u0000name\u001f.txt')).toBe('badname.txt');
    expect(cleanAttachmentFilename('', 'image.png')).toBe('image.png');
    expect(() => cleanAttachmentFilename('..')).toThrow(/required/i);
    const longName = cleanAttachmentFilename(`${'a'.repeat(400)}.png`);
    expect(longName.length).toBe(ATTACHMENT_FILENAME_MAX);
    expect(longName.endsWith('.png')).toBe(true);
    expect(cleanAttachmentMimeType(' Image/PNG ')).toBe('image/png');
    expect(cleanAttachmentMimeType('')).toBe('application/octet-stream');
    expect(() => cleanAttachmentMimeType('not a mime')).toThrow(/invalid/i);
  });

  test('adds and removes attachments only while Draft, with revision and size guards', () => {
    const { state, card } = makeDraft();
    const revisionBefore = card.revision;
    const added = addCardAttachment(
      state,
      'card_1',
      { id: 'att_1', filename: 'shot.png', mimeType: 'image/png', size: 1234 },
      revisionBefore,
      NOW + 5,
    );
    expect(added.card.attachments).toEqual([{ id: 'att_1', filename: 'shot.png', mimeType: 'image/png', size: 1234 }]);
    expect(added.card.revision).toBe(revisionBefore + 1);
    expectCode(
      () => addCardAttachment(state, 'card_1', { id: 'att_2', filename: 'b.png', mimeType: 'image/png', size: 1 }, revisionBefore, NOW + 6),
      'REVISION_CONFLICT',
    );
    expectCode(
      () => addCardAttachment(state, 'card_1', { id: 'att_2', filename: 'b.png', mimeType: 'image/png', size: 0 }, added.card.revision, NOW + 6),
      'VALIDATION',
    );
    expectCode(
      () => addCardAttachment(
        state,
        'card_1',
        { id: 'att_3', filename: 'huge.bin', mimeType: 'application/octet-stream', size: ATTACHMENT_MAX_BYTES + 1 },
        added.card.revision,
        NOW + 6,
      ),
      'ATTACHMENT_TOO_LARGE',
    );

    // Fill the remaining attachment slots; the next one is refused.
    let revision = added.card.revision;
    for (let index = 2; index <= ATTACHMENTS_MAX; index += 1) {
      const result = addCardAttachment(
        state,
        'card_1',
        { id: `att_${index}`, filename: `f${index}.txt`, mimeType: 'text/plain', size: 10 },
        revision,
        NOW + 10 + index,
      );
      revision = result.card.revision;
    }
    expectCode(
      () => addCardAttachment(
        state,
        'card_1',
        { id: 'att_extra', filename: 'extra.txt', mimeType: 'text/plain', size: 10 },
        revision,
        NOW + 30,
      ),
      'TOO_MANY_ATTACHMENTS',
    );

    const removed = removeCardAttachment(state, 'card_1', 'att_1', revision, NOW + 31);
    expect(removed.removed.id).toBe('att_1');
    expect(removed.card.attachments?.some((attachment) => attachment.id === 'att_1')).toBe(false);
    expectCode(() => removeCardAttachment(state, 'card_1', 'att_missing', removed.card.revision, NOW + 32), 'NOT_FOUND');

    // Removing the last attachment removes the optional field.
    let current = removed.card.revision;
    for (const attachment of [...(removed.card.attachments ?? [])]) {
      current = removeCardAttachment(state, 'card_1', attachment.id, current, NOW + 33).card.revision;
    }
    expect('attachments' in state.cards[0]!).toBe(false);

    // Attachments lock as soon as the card leaves Draft.
    addCardAttachment(state, 'card_1', { id: 'att_ready', filename: 'a.png', mimeType: 'image/png', size: 5 }, current, NOW + 34);
    const draftCard = state.cards[0]!;
    applyTransition(state, 'card_1', 'ready', draftCard.revision, NOW + 35);
    const readyCard = state.cards[0]!;
    expectCode(
      () => addCardAttachment(state, 'card_1', { id: 'att_x', filename: 'x.png', mimeType: 'image/png', size: 5 }, readyCard.revision, NOW + 36),
      'CARD_LOCKED',
    );
    expectCode(() => removeCardAttachment(state, 'card_1', 'att_ready', readyCard.revision, NOW + 36), 'CARD_LOCKED');
  });

  test('start snapshots include attachments while the host text call stays text-only', () => {
    const state = emptyState();
    createCard(state, { title: 'Visual task', prompt: 'See [shot.png]', project: DEMO_PROJECT }, { now: NOW, id: 'card_visual' });
    let card = state.cards[0]!;
    card = addCardAttachment(
      state,
      card.id,
      { id: 'att_a', filename: 'shot.png', mimeType: 'image/png', size: 42 },
      card.revision,
      NOW + 1,
    ).card;
    applyTransition(state, card.id, 'ready', card.revision, NOW + 2);
    card = state.cards[0]!;
    const started = beginStart(state, card.id, card.revision, NOW + 3, 'att_start');
    expect(started.start.attachments).toEqual([{ id: 'att_a', filename: 'shot.png', mimeType: 'image/png', size: 42 }]);
    expect(hostStartInput(started.start)).toEqual({ projectId: 'path_demo', title: 'Visual task', prompt: 'See [shot.png]' });
    started.start.attachments[0]!.filename = 'mutated.png';
    expect(state.cards[0]!.attachments?.[0]?.filename).toBe('shot.png');
  });

  test('stored state round-trips attachments and rejects broken attachment records', () => {
    const { state, card } = makeDraft();
    addCardAttachment(state, 'card_1', { id: 'att_1', filename: 'shot.png', mimeType: 'image/png', size: 12 }, card.revision, NOW + 1);
    const parsed = parseStoredState(JSON.parse(JSON.stringify(state)));
    expect(parsed.cards[0]!.attachments).toEqual([{ id: 'att_1', filename: 'shot.png', mimeType: 'image/png', size: 12 }]);

    const duplicate = JSON.parse(JSON.stringify(state)) as KanbanState;
    duplicate.cards[0]!.attachments!.push({ id: 'att_1', filename: 'other.png', mimeType: 'image/png', size: 4 });
    expect(() => parseStoredState(duplicate)).toThrow(/duplicate attachment/i);

    const broken = JSON.parse(JSON.stringify(state)) as any;
    broken.cards[0].attachments[0].size = -1;
    expect(() => parseStoredState(broken)).toThrow(/size is invalid/i);

    const badId = JSON.parse(JSON.stringify(state)) as any;
    badId.cards[0].attachments[0].id = '../escape';
    expect(() => parseStoredState(badId)).toThrow(/id is invalid/i);
  });
});

describe('Session events, review reasons, and marks', () => {
  test('question-asked / permission-asked move In Progress to Review with Needs input and request a mark', () => {
    for (const type of ['question-asked', 'permission-asked']) {
      const { state, card } = makeLinked();
      const revisionBefore = card.revision;
      const result = applySessionEvent(state, { type, sessionId: 'ses_1' }, NOW + 20);
      expect(result.changed).toBe(true);
      const review = state.cards[0]!;
      expect(review.column).toBe('review');
      expect(review.reviewReason).toBe('needs-input');
      expect(review.revision).toBe(revisionBefore + 1);
      expect(computeDesiredMarkSessions(state.cards)).toEqual(['ses_1']);
    }
  });

  test('turn-finished and turn-failed move to Review and clear the mark', () => {
    for (const [type, reason] of [['turn-finished', 'finished'], ['turn-failed', 'failed']] as const) {
      const { state } = makeLinked();
      applySessionEvent(state, { type, sessionId: 'ses_1' }, NOW + 20);
      expect(state.cards[0]!.column).toBe('review');
      expect(state.cards[0]!.reviewReason).toBe(reason);
      expect(computeDesiredMarkSessions(state.cards)).toEqual([]);
    }
  });

  test('events in Review may change the reason, but only turn-started changes the column', () => {
    const { state } = makeReview('card_1', 'finished');
    applySessionEvent(state, { type: 'question-asked', sessionId: 'ses_1' }, NOW + 20);
    expect(state.cards[0]).toMatchObject({ column: 'review', reviewReason: 'needs-input' });
    expect(computeDesiredMarkSessions(state.cards)).toEqual(['ses_1']);

    applySessionEvent(state, { type: 'turn-failed', sessionId: 'ses_1' }, NOW + 21);
    expect(state.cards[0]).toMatchObject({ column: 'review', reviewReason: 'failed' });
    expect(computeDesiredMarkSessions(state.cards)).toEqual([]);

    applySessionEvent(state, { type: 'permission-asked', sessionId: 'ses_1' }, NOW + 22);
    expect(state.cards[0]).toMatchObject({ column: 'review', reviewReason: 'needs-input' });

    applySessionEvent(state, { type: 'turn-finished', sessionId: 'ses_1' }, NOW + 23);
    expect(state.cards[0]).toMatchObject({ column: 'review', reviewReason: 'finished' });
    expect(computeDesiredMarkSessions(state.cards)).toEqual([]);

    const started = applySessionEvent(state, { type: 'turn-started', sessionId: 'ses_1' }, NOW + 24);
    expect(started.changed).toBe(true);
    expect(state.cards[0]).toMatchObject({ column: 'in-progress', reviewReason: null });
  });

  test('duplicate events are idempotent and do not bump revisions', () => {
    const { state, card } = makeReview('card_1', 'needs-input');
    const revision = card.revision;
    for (const type of ['question-asked', 'permission-asked']) {
      const result = applySessionEvent(state, { type, sessionId: 'ses_1' }, NOW + 20);
      expect(result.changed).toBe(false);
    }
    expect(state.cards[0]!.revision).toBe(revision);

    const { state: finished, card: finishedCard } = makeReview('card_1', 'finished');
    expect(applySessionEvent(finished, { type: 'turn-finished', sessionId: 'ses_1' }, NOW + 20).changed).toBe(false);
    expect(finished.cards[0]!.revision).toBe(finishedCard.revision);
  });

  test('turn-started only returns Review cards to In Progress; unknown sessions and unknown events are ignored', () => {
    const { state, card } = makeLinked();
    expect(applySessionEvent(state, { type: 'turn-started', sessionId: 'ses_1' }, NOW + 20).changed).toBe(false);
    expect(applySessionEvent(state, { type: 'question-asked', sessionId: 'ses_unknown' }, NOW + 20).changed).toBe(false);
    expect(applySessionEvent(state, { type: 'question-asked', sessionId: 'ses_child' }, NOW + 20).changed).toBe(false);
    expect(applySessionEvent(state, { type: 'something-else', sessionId: 'ses_1' }, NOW + 20).changed).toBe(false);
    expect(state.cards[0]!.revision).toBe(card.revision);

    const review = makeReview('card_1', 'failed');
    applySessionEvent(review.state, { type: 'turn-started', sessionId: 'ses_1' }, NOW + 20);
    expect(review.state.cards[0]).toMatchObject({ column: 'in-progress', reviewReason: null });
  });

  test('Done cards are never changed by session events', () => {
    const { state, card } = makeReview('card_1', 'needs-input');
    applyTransition(state, 'card_1', 'done', card.revision, NOW + 20);
    const done = state.cards[0]!;
    for (const type of ['question-asked', 'permission-asked', 'turn-finished', 'turn-failed', 'turn-started']) {
      expect(applySessionEvent(state, { type, sessionId: 'ses_1' }, NOW + 21).changed).toBe(false);
    }
    expect(state.cards[0]).toEqual(done);
    expect(computeDesiredMarkSessions(state.cards)).toEqual([]);
  });

  test('session deletion removes every linked card, including board-created and Done cards', () => {
    const linked = makeLinked('card_linked', 'ses_deleted');
    const state = linked.state;
    const done = makeReview('card_done', 'finished', 'ses_deleted');
    state.cards.push(...done.state.cards);
    applyTransition(state, 'card_done', 'done', state.cards[1]!.revision, NOW + 20);
    const other = makeLinked('card_other', 'ses_other');
    state.cards.push(...other.state.cards);
    const draft = makeDraft('card_draft');
    state.cards.push(...draft.state.cards);

    const result = applySessionDeleted(state, 'ses_deleted');
    expect(result.changed).toBe(true);
    expect(result.removedIds).toEqual(['card_linked', 'card_done']);
    expect(state.cards.map((card) => card.id)).toEqual(['card_other', 'card_draft']);

    expect(applySessionDeleted(state, 'ses_deleted')).toEqual({ changed: false, removedIds: [] });
    expect(applySessionDeleted(state, 'ses_unknown')).toEqual({ changed: false, removedIds: [] });
  });

  test('multiple cards on one session are all updated by events and share one desired mark', () => {
    const a = makeLinked('card_a', 'ses_shared');
    const b = makeLinked('card_b', 'ses_shared');
    const state = a.state;
    state.cards.push(...b.state.cards);

    const result = applySessionEvent(state, { type: 'question-asked', sessionId: 'ses_shared' }, NOW + 30);
    expect(result.changed).toBe(true);
    expect(state.cards.map((card) => card.column)).toEqual(['review', 'review']);
    expect(state.cards.map((card) => card.reviewReason)).toEqual(['needs-input', 'needs-input']);
    expect(computeDesiredMarkSessions(state.cards)).toEqual(['ses_shared']);

    const revisionBefore = state.cards[0]!.revision;
    applySessionEvent(state, { type: 'permission-asked', sessionId: 'ses_shared' }, NOW + 31);
    expect(state.cards[0]!.revision).toBe(revisionBefore);
    expect(computeDesiredMarkSessions(state.cards)).toEqual(['ses_shared']);

    // One mark is shared: it stays while any linked card still needs input.
    state.cards[0]!.column = 'in-progress';
    state.cards[0]!.reviewReason = null;
    expect(computeDesiredMarkSessions(state.cards)).toEqual(['ses_shared']);
    state.cards[1]!.column = 'in-progress';
    state.cards[1]!.reviewReason = null;
    expect(computeDesiredMarkSessions(state.cards)).toEqual([]);
  });
});

describe('Reconciliation rules', () => {
  test('maps waiting, busy, and idle without touching Done cards', () => {
    const status = (card: Card, value: SessionStatus) => reconcileTarget(card, value);

    const inProgress: Card = { ...makeLinked().card };
    expect(status(inProgress, 'waiting')).toEqual({ column: 'review', reviewReason: 'needs-input' });
    expect(status(inProgress, 'busy')).toBeNull();
    expect(status(inProgress, 'idle')).toEqual({ column: 'review', reviewReason: 'finished' });

    const needsInput: Card = { ...makeReview('card_1', 'needs-input').card };
    expect(status(needsInput, 'waiting')).toEqual({ column: 'review', reviewReason: 'needs-input' });
    expect(status(needsInput, 'busy')).toEqual({ column: 'in-progress', reviewReason: null });
    expect(status(needsInput, 'idle')).toEqual({ column: 'review', reviewReason: 'finished' });

    const finished: Card = { ...makeReview('card_1', 'finished').card };
    expect(status(finished, 'waiting')).toEqual({ column: 'review', reviewReason: 'needs-input' });
    expect(status(finished, 'busy')).toEqual({ column: 'in-progress', reviewReason: null });
    expect(status(finished, 'idle')).toBeNull();

    const failed: Card = { ...makeReview('card_1', 'failed').card };
    expect(status(failed, 'waiting')).toEqual({ column: 'review', reviewReason: 'needs-input' });
    expect(status(failed, 'busy')).toEqual({ column: 'in-progress', reviewReason: null });
    expect(status(failed, 'idle')).toBeNull();

    const { state, card } = makeReview('done_card', 'finished');
    applyTransition(state, 'done_card', 'done', card.revision, NOW + 20);
    const done = state.cards[0]!;
    for (const value of ['waiting', 'busy', 'idle'] as const) {
      expect(reconcileTarget(done, value)).toBeNull();
    }
    expect(reconcileTarget({ ...inProgress, linkedSessionId: null }, 'waiting')).toBeNull();
  });

  test('applyReconcileResults updates matching cards only and keeps marks in step', () => {
    const linked = makeLinked('card_a', 'ses_a');
    const review = makeReview('card_b', 'needs-input', 'ses_b');
    const state = linked.state;
    state.cards.push(...review.state.cards);
    const revA = state.cards.find((card) => card.id === 'card_a')!.revision;
    const revB = state.cards.find((card) => card.id === 'card_b')!.revision;

    const result = applyReconcileResults(state, [
      { cardId: 'card_a', sessionId: 'ses_a', status: 'waiting' },
      { cardId: 'card_b', sessionId: 'ses_b', status: 'idle' },
      { cardId: 'card_b', sessionId: 'ses_wrong', status: 'waiting' },
      { cardId: 'card_missing', sessionId: 'ses_x', status: 'waiting' },
    ], NOW + 30);
    expect(result.changed).toBe(true);
    expect(result.cardIds).toEqual(['card_a', 'card_b']);
    expect(state.cards.find((card) => card.id === 'card_a')).toMatchObject({ column: 'review', reviewReason: 'needs-input' });
    expect(state.cards.find((card) => card.id === 'card_a')!.revision).toBe(revA + 1);
    expect(state.cards.find((card) => card.id === 'card_b')).toMatchObject({ column: 'review', reviewReason: 'finished' });
    expect(state.cards.find((card) => card.id === 'card_b')!.revision).toBe(revB + 1);
    expect(computeDesiredMarkSessions(state.cards)).toEqual(['ses_a']);
  });
});

describe('Delete', () => {
  test('deletes from any column, respects optional revision, never touches session fields', () => {
    const { state, card } = makeLinked();
    expectCode(() => deleteCard(state, 'card_1', card.revision + 1), 'REVISION_CONFLICT');
    expectCode(() => deleteCard(state, 'missing', undefined), 'NOT_FOUND');
    deleteCard(state, 'card_1', card.revision);
    expect(state.cards).toHaveLength(0);

    const done = makeReview();
    applyTransition(done.state, 'card_1', 'done', done.card.revision, NOW + 10);
    deleteCard(done.state, 'card_1', undefined);
    expect(done.state.cards).toHaveLength(0);
  });
});

describe('Stored state validation', () => {
  function populatedState(): KanbanState {
    const draft = makeDraft('card_draft');
    const state = draft.state;
    // card_ready
    createCard(state, { title: 'Ready task', prompt: 'Ready prompt', project: DEMO_PROJECT }, { now: NOW + 1, id: 'card_ready' });
    applyTransition(state, 'card_ready', 'ready', 1, NOW + 2);
    // card_progress (linked)
    createCard(state, { title: 'Linked', prompt: 'Prompt', project: DEMO_PROJECT }, { now: NOW + 3, id: 'card_progress' });
    applyTransition(state, 'card_progress', 'ready', 1, NOW + 4);
    beginStart(state, 'card_progress', 2, NOW + 5, 'att_1');
    finishStartSuccess(state, 'card_progress', 'att_1', { sessionId: 'ses_1', directory: 'C:\\work' }, NOW + 6);
    // card_review
    createCard(state, { title: 'Review', prompt: 'Prompt', project: DEMO_PROJECT }, { now: NOW + 7, id: 'card_review' });
    applyTransition(state, 'card_review', 'ready', 1, NOW + 8);
    beginStart(state, 'card_review', 2, NOW + 9, 'att_2');
    finishStartSuccess(state, 'card_review', 'att_2', { sessionId: 'ses_2', directory: null }, NOW + 10);
    applySessionEvent(state, { type: 'question-asked', sessionId: 'ses_2' }, NOW + 11);
    // card_done
    createCard(state, { title: 'Done', prompt: 'Prompt', project: DEMO_PROJECT }, { now: NOW + 12, id: 'card_done' });
    applyTransition(state, 'card_done', 'ready', 1, NOW + 13);
    beginStart(state, 'card_done', 2, NOW + 14, 'att_3');
    finishStartSuccess(state, 'card_done', 'att_3', { sessionId: 'ses_3', directory: null }, NOW + 15);
    applySessionEvent(state, { type: 'turn-finished', sessionId: 'ses_3' }, NOW + 16);
    const reviewCard = state.cards.find((card) => card.id === 'card_done')!;
    applyTransition(state, 'card_done', 'done', reviewCard.revision, NOW + 17);
    return state;
  }

  test('round-trips a valid, fully populated state', () => {
    const state = populatedState();
    const parsed = parseStoredState(JSON.parse(JSON.stringify(state)));
    expect(parsed).toEqual(state);
    expect(parsed.cards.map((card) => card.column)).toEqual(['done', 'review', 'in-progress', 'ready', 'draft']);
  });

  test('rejects unsupported versions, malformed shapes, and column invariant violations', () => {
    const state = populatedState();
    expect(() => parseStoredState({ ...state, schemaVersion: 2 })).toThrow(/version/i);
    expect(() => parseStoredState({ ...state, cards: 'nope' })).toThrow(/array/i);

    const duplicate = JSON.parse(JSON.stringify(state)) as KanbanState;
    duplicate.cards[1]!.id = duplicate.cards[0]!.id;
    expect(() => parseStoredState(duplicate)).toThrow(/Duplicate/);

    const draftWithLink = JSON.parse(JSON.stringify(state)) as KanbanState;
    const draft = draftWithLink.cards.find((card) => card.id === 'card_draft')!;
    draft.linkedSessionId = 'ses_x';
    expect(() => parseStoredState(draftWithLink)).toThrow(/linked session/i);

    const reviewWithoutReason = JSON.parse(JSON.stringify(state)) as KanbanState;
    const review = reviewWithoutReason.cards.find((card) => card.id === 'card_review')!;
    review.reviewReason = null;
    expect(() => parseStoredState(reviewWithoutReason)).toThrow(/review/i);

    const bothLinkAndAttempt = JSON.parse(JSON.stringify(state)) as KanbanState;
    const progress = bothLinkAndAttempt.cards.find((card) => card.id === 'card_progress')!;
    progress.startAttempt = { id: 'att_x', state: 'starting', startedAt: NOW };
    expect(() => parseStoredState(bothLinkAndAttempt)).toThrow(/exactly one/i);

    const attemptWithError = JSON.parse(JSON.stringify(state)) as KanbanState;
    const starting = attemptWithError.cards.find((card) => card.id === 'card_progress')!;
    starting.startAttempt = { id: 'att_x', state: 'starting', startedAt: NOW, error: 'bad' };
    starting.linkedSessionId = null;
    starting.linkedDirectory = null;
    starting.linkedAt = null;
    expect(() => parseStoredState(attemptWithError)).toThrow(/already has a result/i);

    const doneWithReason = JSON.parse(JSON.stringify(state)) as KanbanState;
    const done = doneWithReason.cards.find((card) => card.id === 'card_done')!;
    done.reviewReason = 'finished';
    expect(() => parseStoredState(doneWithReason)).toThrow(/Done/i);
  });

  test('keeps a failed start attempt and interrupts an unfinished one across serialization', () => {
    const { state, card } = makeReady();
    beginStart(state, 'card_1', card.revision, NOW + 2, 'att_1');
    const parsed = parseStoredState(JSON.parse(JSON.stringify(state)));
    expect(parsed.cards[0]!.startAttempt?.state).toBe('starting');
    expect(recoverInterruptedStarts(parsed, NOW + 10)).toEqual(['card_1']);
  });
});

describe('Question-asked / permission-asked clearing rules via review move', () => {
  test('marked sessions clear on Done, delete, and turn-started', () => {
    const { state, card } = makeReview('card_1', 'needs-input');
    expect(computeDesiredMarkSessions(state.cards)).toEqual(['ses_1']);
    applyTransition(state, 'card_1', 'done', card.revision, NOW + 30);
    expect(computeDesiredMarkSessions(state.cards)).toEqual([]);

    const second = makeReview('card_2', 'needs-input', 'ses_2');
    expect(computeDesiredMarkSessions(second.state.cards)).toEqual(['ses_2']);
    deleteCard(second.state, 'card_2', undefined);
    expect(computeDesiredMarkSessions(second.state.cards)).toEqual([]);

    const third = makeReview('card_3', 'needs-input', 'ses_3');
    applySessionEvent(third.state, { type: 'turn-started', sessionId: 'ses_3' }, NOW + 31);
    expect(computeDesiredMarkSessions(third.state.cards)).toEqual([]);
  });

  test('readyProblems reports title, prompt, and project problems in order', () => {
    expect(readyProblems({ title: '', prompt: '', project: null }).map((problem) => problem.field)).toEqual(['title', 'prompt', 'project']);
  });
});

describe('Session title sync', () => {
  test('updates linked board-created and imported card titles from session titles', () => {
    const { state, attemptId } = makeLinked('card_board', 'ses_board');
    finishStartSuccess(state, 'card_board', attemptId, { sessionId: 'ses_board', directory: 'C:/mock' }, NOW + 2);
    state.cards.push({
      id: 'card_imported',
      title: 'Old imported title',
      prompt: '',
      column: 'done',
      project: DEMO_PROJECT,
      model: null,
      variant: null,
      agent: null,
      linkedSessionId: 'ses_imported',
      linkedDirectory: 'C:/mock',
      linkedAt: NOW,
      reviewReason: null,
      startAttempt: null,
      createdAt: NOW,
      updatedAt: NOW,
      startedAt: NOW,
      doneAt: NOW + 1,
      revision: 3,
      imported: true,
    });
    const boardBefore = state.cards[0]!;
    const importedBefore = state.cards[1]!;
    const boardRevision = boardBefore.revision;
    const importedRevision = importedBefore.revision;

    const result = applySessionTitleSync(
      state,
      new Map([
        ['ses_board', '  AI renamed board  '],
        ['ses_imported', 'AI renamed imported'],
        ['ses_unlinked', 'Ignored title'],
      ]),
      NOW + 50,
    );

    expect(result).toEqual({ changed: true, cardIds: ['card_board', 'card_imported'] });
    expect(boardBefore.title).toBe('AI renamed board');
    expect(boardBefore.revision).toBe(boardRevision + 1);
    expect(boardBefore.updatedAt).toBe(NOW + 50);
    expect(importedBefore.title).toBe('AI renamed imported');
    expect(importedBefore.prompt).toBe('');
    expect(importedBefore.imported).toBe(true);
    expect(importedBefore.revision).toBe(importedRevision + 1);
    expect(importedBefore.updatedAt).toBe(NOW + 50);
  });

  test('ignores empty titles, truncates long titles, and is a no-op when unchanged', () => {
    const { state, attemptId } = makeLinked('card_1', 'ses_1');
    finishStartSuccess(state, 'card_1', attemptId, { sessionId: 'ses_1', directory: null }, NOW + 2);
    const card = state.cards[0]!;
    const originalRevision = card.revision;

    expect(applySessionTitleSync(state, new Map([['ses_1', '   ']]), NOW + 3)).toEqual({
      changed: false,
      cardIds: [],
    });
    expect(applySessionTitleSync(state, new Map([['ses_1', card.title]]), NOW + 4)).toEqual({
      changed: false,
      cardIds: [],
    });
    expect(card.revision).toBe(originalRevision);

    const longTitle = 'x'.repeat(TITLE_MAX + 25);
    const changed = applySessionTitleSync(state, new Map([['ses_1', longTitle]]), NOW + 5);
    expect(changed).toEqual({ changed: true, cardIds: ['card_1'] });
    expect(card.title).toBe('x'.repeat(TITLE_MAX));
    expect(card.revision).toBe(originalRevision + 1);
  });
});

describe('Board column order', () => {
  function makeDoneCard(id: string, createdAt: number, doneAt: number): Card {
    return {
      id,
      title: id,
      prompt: 'Finished task',
      column: 'done',
      project: DEMO_PROJECT,
      model: null,
      variant: null,
      agent: null,
      linkedSessionId: `ses_${id}`,
      linkedDirectory: null,
      linkedAt: createdAt,
      reviewReason: null,
      startAttempt: null,
      createdAt,
      updatedAt: doneAt,
      startedAt: createdAt,
      doneAt,
      revision: 1,
    };
  }

  test('Done lists the most recently finished card first by doneAt, not creation order', () => {
    const state = emptyState();
    state.cards.push(
      makeDoneCard('card_new', NOW + 20, NOW + 100),
      makeDoneCard('card_mid', NOW + 10, NOW + 300),
      makeDoneCard('card_old', NOW, NOW + 200),
    );

    expect(cardsForColumn(state.cards, 'done').map((card) => card.id)).toEqual(['card_mid', 'card_old', 'card_new']);
  });

  test('equal doneAt timestamps keep the board creation/import order', () => {
    const state = emptyState();
    state.cards.push(
      makeDoneCard('card_newer', NOW + 20, NOW + 200),
      makeDoneCard('card_older', NOW, NOW + 200),
    );

    expect(cardsForColumn(state.cards, 'done').map((card) => card.id)).toEqual(['card_newer', 'card_older']);
  });

  test('other columns keep the board queue order, not the time they entered the column', () => {
    const state = emptyState();
    createCard(state, { title: 'Old task', prompt: 'First', project: DEMO_PROJECT }, { now: NOW, id: 'card_old' });
    createCard(state, { title: 'New task', prompt: 'Second', project: DEMO_PROJECT }, { now: NOW + 1, id: 'card_new' });
    expect(cardsForColumn(state.cards, 'draft').map((card) => card.id)).toEqual(['card_new', 'card_old']);
    expect(cardsForColumn(state.cards, 'done')).toEqual([]);

    applyTransition(state, 'card_old', 'ready', 1, NOW + 2);
    applyTransition(state, 'card_new', 'ready', 1, NOW + 3);
    expect(cardsForColumn(state.cards, 'ready').map((card) => card.id)).toEqual(['card_new', 'card_old']);
    expect(cardsForColumn(state.cards, 'draft')).toEqual([]);
  });

  test('imported Done cards are ordered by OpenChamber done time', () => {
    const state = emptyState();
    state.cards.push(makeDoneCard('card_board', NOW + 5, NOW + 250));
    const synced: SyncedSession[] = [
      {
        sessionId: 'ses_done_old',
        title: 'Finished long ago but updated recently',
        directory: null,
        project: DEMO_PROJECT,
        workState: 'done',
        doneAt: NOW + 50,
        createdAt: NOW + 10,
        updatedAt: NOW + 900,
        model: null,
        variant: null,
        agent: null,
      },
      {
        sessionId: 'ses_done_new',
        title: 'Finished last',
        directory: null,
        project: DEMO_PROJECT,
        workState: 'done',
        doneAt: NOW + 500,
        createdAt: NOW,
        updatedAt: NOW + 500,
        model: null,
        variant: null,
        agent: null,
      },
    ];
    let counter = 0;
    applySessionSync(state, synced, { now: NOW + 1000, newId: () => `card_imported_${++counter}` });

    // The import queue puts the recently updated session first...
    expect(state.cards.map((card) => card.linkedSessionId)).toEqual(['ses_done_old', 'ses_done_new', 'ses_card_board']);
    // ...but Done display order follows OpenChamber's done time.
    expect(cardsForColumn(state.cards, 'done').map((card) => card.linkedSessionId)).toEqual([
      'ses_done_new',
      'ses_card_board',
      'ses_done_old',
    ]);
  });
});

describe('Manifest', () => {
  test('declares the locked extension shape and passes the SDK host check at 2.12.0', async () => {
    const { parseManifestJson } = await import('@openchamber/sdk/schemas');
    const raw = readFileSync(resolve(import.meta.dir, '..', 'package.json'), 'utf8');
    const parsed = parseManifestJson(raw, { hostVersion: '2.12.0' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const manifest = parsed.manifest as unknown as {
      contributes: Record<string, unknown>;
    };
    expect(parsed.version).toBe('1.0.0');
    expect(manifest.contributes.panel).toEqual({
      id: 'kanban-board',
      name: 'Kanban Board',
      icon: 'icon.svg',
      entry: 'panel/index.html',
    });
    expect(manifest.contributes.capabilities).toEqual(['sessions', 'microphone']);
    expect(manifest.contributes.service).toEqual({ entry: 'service/main.js', runtime: 'host', keepRunning: true });
    expect(manifest.contributes.sessionControl).toEqual({});
    expect(manifest.contributes.sessionEvents).toEqual({
      events: ['turn-started', 'turn-finished', 'turn-failed', 'permission-asked', 'question-asked', 'session-deleted'],
    });
    expect(manifest.contributes.marks).toBe(true);
    expect(manifest.contributes.attach).toBeUndefined();
    expect(manifest.contributes.page).toBeUndefined();
  });
});
