import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CHATS_SCOPE,
  applySessionSync,
  emptyState,
  parseStoredState,
  type SyncedSession,
} from '../src/shared/domain.ts';
import {
  mapOpenChamberSessionIds,
  mapOpenChamberSessionTitles,
  mapOpenChamberSessions,
  mapOpenChamberSidebarSessions,
  parseOpenChamberSyncConfig,
  readOpenChamberSessionSync,
  readOpenChamberSyncedSessions,
} from '../src/service/sessions.ts';

function rawSession(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 'ses_test',
    projectID: 'proj_sidebar',
    location: { directory: 'C:/mock/sidebar' },
    title: 'Test session',
    agent: 'build',
    model: { providerID: 'openrouter', id: 'deepseek/deepseek-v4.1-flash', variant: 'max' },
    time: { created: 100, updated: 200 },
    metadata: { openchamber: {} },
    ...overrides,
  };
}

const CONFIG = parseOpenChamberSyncConfig(
  JSON.stringify({
    projects: [{ id: 'path_sidebar', path: 'C:/mock/sidebar', label: 'Sidebar' }],
    sessionWorkEnabled: true,
    sessionWorkIncludesPinned: false,
  }),
  'C:/oc',
);

describe('OpenChamber session mapping', () => {
  test('maps In work and done sessions, excludes chat/child/archived/pinned/no-work sessions', () => {
    const items = [
      rawSession({
        id: 'ses_open',
        metadata: { openchamber: { work: { state: 'open', openedAt: 150, openedBy: 'auto' } } },
      }),
      rawSession({
        id: 'ses_done',
        title: 'Done session',
        model: { providerID: 'p', id: 'm', variant: 'high' },
        metadata: { openchamber: { work: { state: 'done', doneAt: 333 } } },
      }),
      rawSession({
        id: 'ses_archived',
        time: { created: 100, updated: 200, archived: 250 },
        metadata: { openchamber: { work: { state: 'open' } } },
      }),
      rawSession({
        id: 'ses_chat',
        location: { directory: 'C:/oc/chats/2026-12-26/session-abc' },
        metadata: { openchamber: { work: { state: 'open' } } },
      }),
      rawSession({
        id: 'ses_child',
        metadata: { openchamber: { kind: 'operator-child', parentID: 'ses_open', work: { state: 'open' } } },
      }),
      rawSession({
        id: 'ses_pinned',
        metadata: { openchamber: { pinned: { at: 100 }, work: { state: 'open' } } },
      }),
      rawSession({ id: 'ses_none', metadata: { openchamber: {} } }),
    ];
    const projects = [{ id: 'proj_sidebar', canonical: 'C:/mock/sidebar' }];
    const mapped = mapOpenChamberSessions(items, projects, CONFIG);
    expect(mapped.map((session) => session.sessionId)).toEqual(['ses_open', 'ses_done']);
    expect(mapped[0]).toEqual({
      sessionId: 'ses_open',
      title: 'Test session',
      directory: 'C:/mock/sidebar',
      project: { id: 'path_sidebar', label: 'Sidebar' },
      workState: 'open',
      doneAt: null,
      createdAt: 100,
      updatedAt: 200,
      model: { providerID: 'openrouter', modelID: 'deepseek/deepseek-v4.1-flash' },
      variant: 'max',
      agent: 'build',
    });
    expect(mapped[1]!.workState).toBe('done');
    expect(mapped[1]!.doneAt).toBe(333);
    expect(mapped[1]!.variant).toBe('high');

    const pinnedIncluded = mapOpenChamberSessions(
      [rawSession({ id: 'ses_pinned', metadata: { openchamber: { pinned: { at: 100 }, work: { state: 'open' } } } })],
      projects,
      { ...CONFIG, sessionWorkIncludesPinned: true },
    );
    expect(pinnedIncluded.map((session) => session.sessionId)).toEqual(['ses_pinned']);

    const workDisabled = mapOpenChamberSessions(
      [rawSession({ id: 'ses_open', metadata: { openchamber: { work: { state: 'open' } } } })],
      projects,
      { ...CONFIG, sessionWorkEnabled: false },
    );
    expect(workDisabled).toEqual([]);
  });

  test('maps chats, configured projects, and unknown canonical paths to projects', () => {
    const items = [
      rawSession({ id: 'ses_chat', projectID: 'proj_chat', metadata: { openchamber: { work: { state: 'done' } } } }),
      rawSession({ id: 'ses_other', projectID: 'proj_other', location: { directory: 'C:/elsewhere/repo' }, metadata: { openchamber: { work: { state: 'open' } } } }),
      rawSession({ id: 'ses_chatdir', projectID: 'proj_chat', location: { directory: 'C:/oc/chats/day/session-x' }, metadata: { openchamber: { work: { state: 'done' } } } }),
      rawSession({ id: 'ses_badchat', projectID: 'proj_chat2', location: { directory: 'C:/mock/sidebar' }, metadata: { openchamber: { work: { state: 'done' } } } }),
    ];
    const projects = [
      { id: 'proj_chat', canonical: 'C:/oc/chats/day/session-x' },
      { id: 'proj_chat2', canonical: 'C:/oc/chats/other' },
      { id: 'proj_sidebar', canonical: 'C:/mock/sidebar' },
      { id: 'proj_other', canonical: 'C:/elsewhere/repo' },
    ];
    const mapped = mapOpenChamberSessions(items, projects, CONFIG);
    const byId = new Map(mapped.map((session) => [session.sessionId, session]));
    expect(byId.get('ses_chat')?.project).toEqual({ ...CHATS_SCOPE });
    expect(byId.get('ses_chat')?.directory).toBe('C:/mock/sidebar');
    expect(byId.has('ses_chatdir')).toBe(false);
    expect(byId.get('ses_badchat')?.project).toEqual({ ...CHATS_SCOPE });
    expect(byId.get('ses_other')?.project.id.startsWith('path_')).toBe(true);
    expect(byId.get('ses_other')?.project.label).toBe('repo');
  });

  test('collects titles for every session, even when sidebar state skips it', () => {
    const titles = mapOpenChamberSessionTitles([
      rawSession({ id: 'ses_work', title: '  Work title  ', metadata: { openchamber: { work: { state: 'open' } } } }),
      rawSession({ id: 'ses_no_work', title: 'No work title', metadata: { openchamber: {} } }),
      rawSession({ id: 'ses_chat', title: 'Chat title', location: { directory: 'C:/oc/chats/day/session-x' } }),
      rawSession({ id: 'ses_archived', title: 'Archived title', time: { created: 1, updated: 2, archived: 3 } }),
      rawSession({ id: 'ses_blank', title: '   ' }),
      rawSession({ id: '' }),
      rawSession({ id: 'ses_work', title: 'Duplicate ignored' }),
    ]);
    expect(titles.get('ses_work')).toBe('Work title');
    expect(titles.get('ses_no_work')).toBe('No work title');
    expect(titles.get('ses_chat')).toBe('Chat title');
    expect(titles.get('ses_archived')).toBe('Archived title');
    expect(titles.has('ses_blank')).toBe(false);
    expect(titles.has('')).toBe(false);
    expect(titles.size).toBe(4);
  });

  test('collects every returned session id for deletion detection, including skipped sessions', () => {
    const ids = mapOpenChamberSessionIds([
      rawSession({ id: 'ses_open', metadata: { openchamber: { work: { state: 'open' } } } }),
      rawSession({ id: 'ses_archived', time: { created: 1, updated: 2, archived: 3 } }),
      rawSession({ id: 'ses_chat', location: { directory: 'C:/oc/chats/day/session-x' } }),
      rawSession({ id: 'ses_child', parentID: 'ses_open' }),
      rawSession({ id: 'ses_none', metadata: { openchamber: {} } }),
      rawSession({ id: '   ' }),
      rawSession({ id: 'x'.repeat(300) }),
      null,
    ]);
    expect([...ids].sort()).toEqual(['ses_archived', 'ses_chat', 'ses_child', 'ses_none', 'ses_open']);
  });
});

describe('OpenChamber sidebar session mapping', () => {
  test('maps sidebar sessions outside In work/Done, including Chats, and ignores extension or side sessions', () => {
    const items = [
      rawSession({ id: 'ses_work', metadata: { openchamber: { work: { state: 'open' } } } }),
      rawSession({
        id: 'ses_chat_new',
        title: 'Sidebar chat',
        location: { directory: 'C:/oc/chats/2026-12-27/session-a' },
        time: { created: 350, updated: 360 },
        metadata: { openchamber: {} },
      }),
      rawSession({
        id: 'ses_project_new',
        title: 'Sidebar project',
        time: { created: 300, updated: 310 },
        metadata: { openchamber: {} },
      }),
      rawSession({
        id: 'ses_extension',
        title: 'Extension session',
        time: { created: 400, updated: 410 },
        metadata: { openchamber: { startedByExtension: 'kanban-board' } },
      }),
      rawSession({
        id: 'ses_btw',
        title: 'Side thread',
        time: { created: 500, updated: 510 },
        metadata: { openchamber: { kind: 'btw' } },
      }),
      rawSession({
        id: 'ses_child',
        title: 'Child',
        parentID: 'ses_work',
        time: { created: 600, updated: 610 },
        metadata: { openchamber: {} },
      }),
      rawSession({
        id: 'ses_archived',
        title: 'Archived',
        time: { created: 700, updated: 710, archived: 720 },
        metadata: { openchamber: {} },
      }),
    ];
    const projects = [{ id: 'proj_sidebar', canonical: 'C:/mock/sidebar' }];
    const result = mapOpenChamberSidebarSessions(items, projects, CONFIG);
    expect(result.sessions.map((session) => session.sessionId)).toEqual(['ses_chat_new', 'ses_project_new']);
    expect(result.sessions[0]).toEqual({
      sessionId: 'ses_chat_new',
      title: 'Sidebar chat',
      directory: 'C:/oc/chats/2026-12-27/session-a',
      project: { ...CHATS_SCOPE },
      workState: 'open',
      doneAt: null,
      createdAt: 350,
      updatedAt: 360,
      model: { providerID: 'openrouter', modelID: 'deepseek/deepseek-v4.1-flash' },
      variant: 'max',
      agent: 'build',
    });
    expect(result.sessions[1]!.project).toEqual({ id: 'path_sidebar', label: 'Sidebar' });
    expect(result.sessions[1]!.workState).toBe('open');
    // Newest sidebar-eligible session (the extension and side sessions are skipped).
    expect(result.latestCreatedAt).toBe(350);
  });

  test('tracks chat sessions marked done and includes sidebar work sessions in the baseline', () => {
    const items = [
      rawSession({
        id: 'ses_chat_done',
        location: { directory: 'C:/oc/chats/2026-12-27/session-b' },
        metadata: { openchamber: { work: { state: 'done', doneAt: 999 } } },
      }),
      rawSession({
        id: 'ses_project_open',
        time: { created: 900, updated: 950 },
        metadata: { openchamber: { work: { state: 'open' } } },
      }),
    ];
    const result = mapOpenChamberSidebarSessions(items, [], CONFIG);
    expect(result.sessions.map((session) => session.sessionId)).toEqual(['ses_chat_done']);
    expect(result.sessions[0]!.workState).toBe('done');
    expect(result.sessions[0]!.doneAt).toBe(999);
    expect(result.sessions[0]!.project).toEqual({ ...CHATS_SCOPE });
    expect(result.latestCreatedAt).toBe(900);
  });

  test('round-trips sidebarSyncSince in stored state and rejects invalid values', () => {
    const state = emptyState();
    state.sidebarSyncSince = 123456;
    expect(parseStoredState(JSON.parse(JSON.stringify(state))).sidebarSyncSince).toBe(123456);
    expect(parseStoredState({ schemaVersion: 1, lastUsedProject: null, cards: [] }).sidebarSyncSince).toBeUndefined();
    for (const invalid of [-1, '123', null, Number.NaN]) {
      expect(() =>
        parseStoredState({ schemaVersion: 1, lastUsedProject: null, cards: [], sidebarSyncSince: invalid }),
      ).toThrow(/sidebarSyncSince/);
    }
  });
});

describe('OpenChamber session reader', () => {
  test('reads paginated sessions and project canonical paths from the local API', async () => {
    const requests: string[] = [];
    const server = http.createServer((req, res) => {
      requests.push(req.url ?? '');
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      res.setHeader('content-type', 'application/json');
      if (url.pathname === '/api/project') {
        res.end(JSON.stringify([{ id: 'proj_sidebar', canonical: 'C:/mock/sidebar' }]));
        return;
      }
      if (url.pathname === '/api/session') {
        if (url.searchParams.get('cursor') === 'next-1') {
          res.end(JSON.stringify({
            data: [
              rawSession({ id: 'ses_two', title: 'Two title', metadata: { openchamber: { work: { state: 'done', doneAt: 5 } } } }),
              rawSession({ id: 'ses_none', title: 'None title', metadata: { openchamber: {} } }),
              rawSession({ id: 'ses_child', title: 'Child title', parentID: 'ses_one' }),
            ],
            cursor: {},
          }));
          return;
        }
        res.end(JSON.stringify({
          data: [rawSession({ id: 'ses_one', title: 'One title', metadata: { openchamber: { work: { state: 'open' } } } })],
          cursor: { next: 'next-1' },
        }));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Server did not bind.');
    const dir = await mkdtemp(join(tmpdir(), 'kanban-sessions-test-'));
    const settingsPath = join(dir, 'settings.json');
    await writeFile(
      settingsPath,
      JSON.stringify({
        desktopLocalPort: address.port,
        projects: [{ id: 'path_sidebar', path: 'C:/mock/sidebar', label: 'Sidebar' }],
      }),
      'utf8',
    );
    try {
      const sync = await readOpenChamberSessionSync({ settingsPath });
      expect(sync.sessions.map((session) => session.sessionId)).toEqual(['ses_one', 'ses_two']);
      expect(sync.sessions[0]!.project).toEqual({ id: 'path_sidebar', label: 'Sidebar' });
      expect(sync.titles.get('ses_one')).toBe('One title');
      expect(sync.titles.get('ses_two')).toBe('Two title');
      expect(sync.titles.get('ses_none')).toBe('None title');
      expect([...sync.existingSessionIds].sort()).toEqual(['ses_child', 'ses_none', 'ses_one', 'ses_two']);
      expect(sync.sidebarSessions?.map((session) => session.sessionId)).toEqual(['ses_none']);
      expect(sync.latestSidebarCreatedAt).toBe(100);
      expect(sync.complete).toBe(true);
      expect(requests.some((url) => url.includes('limit=200'))).toBe(true);
      expect(requests.some((url) => url.includes('cursor=next-1'))).toBe(true);
      expect(requests).toContain('/api/project');

      const sessions = await readOpenChamberSyncedSessions({ settingsPath });
      expect(sessions.map((session) => session.sessionId)).toEqual(['ses_one', 'ses_two']);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('fails when settings have no desktop port', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kanban-sessions-test-'));
    const settingsPath = join(dir, 'settings.json');
    await writeFile(settingsPath, '{}', 'utf8');
    try {
      await expect(readOpenChamberSyncedSessions({ settingsPath })).rejects.toThrow(/desktop port/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('applySessionSync', () => {
  const syncedOpen: SyncedSession = {
    sessionId: 'ses_open',
    title: 'Open session',
    directory: 'C:/mock/sidebar',
    project: { id: 'path_sidebar', label: 'Sidebar' },
    workState: 'open',
    doneAt: null,
    createdAt: 100,
    updatedAt: 200,
    model: { providerID: 'openrouter', modelID: 'deepseek/deepseek-v4.1-flash' },
    variant: 'max',
    agent: 'build',
  };
  const syncedDone: SyncedSession = {
    sessionId: 'ses_done',
    title: 'Done session',
    directory: 'C:/mock/sidebar',
    project: { id: 'path_sidebar', label: 'Sidebar' },
    workState: 'done',
    doneAt: 333,
    createdAt: 50,
    updatedAt: 300,
    model: null,
    variant: null,
    agent: 'plan',
  };

  test('imports cards, updates existing cards both ways, and removes stale imported cards', () => {
    const state = emptyState();
    let counter = 0;
    const ctx = { now: 1000, newId: () => `id_${++counter}` };
    const first = applySessionSync(state, [syncedOpen, syncedDone], ctx);
    expect(first.createdIds.length).toBe(2);
    expect(first.changed).toBe(true);
    expect(state.cards.map((card) => card.column)).toEqual(['done', 'review']);
    const doneCard = state.cards.find((card) => card.linkedSessionId === 'ses_done')!;
    const openCard = state.cards.find((card) => card.linkedSessionId === 'ses_open')!;
    expect(doneCard.imported).toBe(true);
    expect(doneCard.title).toBe('Done session');
    expect(doneCard.prompt).toBe('');
    expect(doneCard.linkedDirectory).toBe('C:/mock/sidebar');
    expect(doneCard.linkedAt).toBe(50);
    expect(doneCard.startedAt).toBe(50);
    expect(doneCard.doneAt).toBe(333);
    expect(doneCard.agent).toBe('plan');
    expect(openCard.column).toBe('review');
    expect(openCard.reviewReason).toBe('finished');
    expect(openCard.doneAt).toBeNull();
    expect(openCard.model).toEqual({ providerID: 'openrouter', modelID: 'deepseek/deepseek-v4.1-flash' });
    expect(openCard.variant).toBe('max');
    expect(openCard.agent).toBe('build');
    expect(openCard.updatedAt).toBe(1000);

    // Persisted state validates and keeps the imported flag with an empty prompt.
    const restored = parseStoredState(JSON.parse(JSON.stringify(state)));
    expect(restored.cards.find((card) => card.id === openCard.id)?.imported).toBe(true);
    expect(restored.cards.find((card) => card.id === openCard.id)?.prompt).toBe('');

    const second = applySessionSync(state, [syncedOpen, syncedDone], { now: 2000, newId: () => `id_${++counter}` });
    expect(second.changed).toBe(false);

    // Sidebar marks the open session done -> its card moves to Done.
    const doneOpen = applySessionSync(
      state,
      [syncedOpen, { ...syncedOpen, workState: 'done', doneAt: 1500 }],
      { now: 2000, newId: () => `id_${++counter}` },
    );
    expect(doneOpen.changed).toBe(true);
    const movedDone = state.cards.find((card) => card.linkedSessionId === 'ses_open')!;
    expect(movedDone.column).toBe('done');
    expect(movedDone.reviewReason).toBeNull();
    expect(movedDone.doneAt).toBe(1500);

    // Reopening a done session moves its card back to Review.
    const reopened = applySessionSync(
      state,
      [{ ...syncedOpen, workState: 'open', doneAt: null }, { ...syncedDone, workState: 'open' }],
      { now: 2500, newId: () => `id_${++counter}` },
    );
    expect(reopened.changed).toBe(true);
    for (const sessionId of ['ses_open', 'ses_done']) {
      const card = state.cards.find((entry) => entry.linkedSessionId === sessionId)!;
      expect(card.column).toBe('review');
      expect(card.reviewReason).toBe('finished');
      expect(card.doneAt).toBeNull();
    }

    // Removing a session only removes the auto-imported card.
    const before = state.cards.length;
    const removed = applySessionSync(state, [syncedOpen], { now: 3000, newId: () => `id_${++counter}` });
    expect(removed.removedIds.length).toBe(1);
    expect(state.cards.length).toBe(before - 1);
    expect(state.cards.some((card) => card.linkedSessionId === 'ses_done')).toBe(false);
    expect(state.cards.some((card) => card.linkedSessionId === 'ses_open')).toBe(true);
  });

  test('keeps board-created linked cards (prompt and flags) while following sidebar state', () => {
    const state = emptyState();
    state.cards.push({
      id: 'card_board',
      title: 'Board card',
      prompt: 'Keep this prompt',
      column: 'review',
      project: { id: 'openchamber:chats', label: 'Chats' },
      model: null,
      variant: null,
      agent: null,
      linkedSessionId: 'ses_board',
      linkedDirectory: 'C:/mock/sidebar',
      linkedAt: 100,
      reviewReason: 'needs-input',
      startAttempt: null,
      createdAt: 100,
      updatedAt: 100,
      startedAt: 100,
      doneAt: null,
      revision: 3,
    });
    const session: SyncedSession = {
      sessionId: 'ses_board',
      title: 'Renamed in OpenChamber',
      directory: 'C:/mock/sidebar',
      project: { id: 'path_sidebar', label: 'Sidebar' },
      workState: 'done',
      doneAt: 500,
      createdAt: 100,
      updatedAt: 500,
      model: null,
      variant: null,
      agent: null,
    };
    const result = applySessionSync(state, [session], { now: 1000, newId: () => 'unused' });
    expect(result.changed).toBe(true);
    expect(result.changedIds).toEqual(['card_board']);
    const card = state.cards[0]!;
    expect(card.column).toBe('done');
    expect(card.doneAt).toBe(500);
    expect(card.prompt).toBe('Keep this prompt');
    expect(card.imported).toBeUndefined();
    expect(card.revision).toBe(4);
    expect(card.project).toEqual({ id: 'openchamber:chats', label: 'Chats' });

    // If the session is outside In work/done but still exists (for example
    // archived or untracked), the board card stays.
    const absentFromSidebar = applySessionSync(state, [], {
      now: 2000,
      newId: () => 'unused',
      existingSessionIds: new Set(['ses_board']),
    });
    expect(absentFromSidebar.changed).toBe(false);
    expect(state.cards.length).toBe(1);

    // If the session no longer exists at all, the linked board card is removed,
    // even though it was created on the board and is in Done.
    const deleted = applySessionSync(state, [], {
      now: 2500,
      newId: () => 'unused',
      existingSessionIds: new Set(),
    });
    expect(deleted.changed).toBe(true);
    expect(deleted.removedIds).toEqual(['card_board']);
    expect(state.cards.length).toBe(0);
  });

  test('removes cards only when their linked session is absent from a complete session list', () => {
    const state = emptyState();
    state.cards.push({
      id: 'card_deleted',
      title: 'Deleted session card',
      prompt: 'Delete with the session',
      column: 'done',
      project: { id: 'path_sidebar', label: 'Sidebar' },
      model: null,
      variant: null,
      agent: null,
      linkedSessionId: 'ses_deleted',
      linkedDirectory: 'C:/mock/sidebar',
      linkedAt: 100,
      reviewReason: null,
      startAttempt: null,
      createdAt: 100,
      updatedAt: 100,
      startedAt: 100,
      doneAt: 200,
      revision: 2,
    });

    // A start that linked after the session list fetch began is kept until the
    // next sync, so a race with session creation cannot delete a new card.
    const racing = applySessionSync(state, [], {
      now: 1000,
      newId: () => 'unused',
      existingSessionIds: new Set(),
      syncStartedAt: 100,
    });
    expect(racing.changed).toBe(false);
    expect(state.cards.length).toBe(1);

    // The same absence from a fetch that began after linking removes the card.
    const deleted = applySessionSync(state, [], {
      now: 2000,
      newId: () => 'unused',
      existingSessionIds: new Set(),
      syncStartedAt: 101,
    });
    expect(deleted.changed).toBe(true);
    expect(deleted.removedIds).toEqual(['card_deleted']);
    expect(state.cards.length).toBe(0);
  });

  test('does not import unnamed sessions as empty titles', () => {
    const state = emptyState();
    applySessionSync(
      state,
      [{ ...syncedOpen, title: '   ' }],
      { now: 1000, newId: () => 'id_1' },
    );
    expect(state.cards[0]!.title).toBe('Untitled session');
  });
});
