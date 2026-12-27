import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  AGENT_MAX,
  CHATS_SCOPE,
  DIRECTORY_MAX,
  MODEL_ID_MAX,
  MODEL_PROVIDER_MAX,
  PROJECT_ID_MAX,
  PROJECT_LABEL_MAX,
  SESSION_ID_MAX,
  VARIANT_MAX,
  isRecord,
  type ProjectScope,
  type SyncedSession,
  type SyncedSessionWorkState,
} from '../shared/domain.ts';
import { openChamberSettingsPath, parseOpenChamberDesktopPort } from './defaults.ts';

export type ConfiguredProject = {
  id: string;
  path: string;
  label: string;
};

export type OpenChamberSyncConfig = {
  projects: ConfiguredProject[];
  sessionWorkEnabled: boolean;
  sessionWorkIncludesPinned: boolean;
  chatRoot: string;
};

export type OpenCodeProjectRef = {
  id: string;
  canonical: string;
};

export type OpenChamberSessionsOptions = {
  settingsPath?: string;
  dataDir?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function normalizePath(value: string): string {
  let normalized = value.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^[a-zA-Z]:\//.test(normalized)) normalized = normalized.toLowerCase();
  return normalized;
}

function basenameFromPath(value: string): string {
  const normalized = value.trim().replace(/[\\/]+$/, '');
  if (!normalized) return '';
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] ?? '';
}

function parseSyncSettingsRecord(text: string | null, dataDir: string): OpenChamberSyncConfig {
  const chatRoot = join(dataDir, 'chats');
  if (!text) {
    return { projects: [], sessionWorkEnabled: true, sessionWorkIncludesPinned: false, chatRoot };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { projects: [], sessionWorkEnabled: true, sessionWorkIncludesPinned: false, chatRoot };
  }
  if (!isRecord(parsed)) {
    return { projects: [], sessionWorkEnabled: true, sessionWorkIncludesPinned: false, chatRoot };
  }
  const projects: ConfiguredProject[] = [];
  if (Array.isArray(parsed.projects)) {
    for (const entry of parsed.projects) {
      if (!isRecord(entry)) continue;
      const id = asTrimmedString(entry.id);
      const projectPath = asTrimmedString(entry.path);
      if (!id || !projectPath || id.length > PROJECT_ID_MAX || projectPath.length > DIRECTORY_MAX) continue;
      const configuredLabel = asTrimmedString(entry.label) || asTrimmedString(entry.name);
      const label = (configuredLabel || basenameFromPath(projectPath) || projectPath).slice(0, PROJECT_LABEL_MAX);
      projects.push({ id, path: projectPath, label });
    }
  }
  return {
    projects,
    sessionWorkEnabled: parsed.sessionWorkEnabled !== false,
    sessionWorkIncludesPinned: parsed.sessionWorkIncludesPinned === true,
    chatRoot,
  };
}

export function parseOpenChamberSyncConfig(text: string, dataDir: string): OpenChamberSyncConfig {
  const chatRoot = join(dataDir, 'chats');
  return parseSyncSettingsRecord(text, dirname(chatRoot));
}

function isInChatDirectory(directory: string, chatRoot: string): boolean {
  if (!directory) return false;
  const target = normalizePath(directory);
  const root = normalizePath(chatRoot);
  return Boolean(root) && (target === root || target.startsWith(`${root}/`));
}

function isChildSession(item: Record<string, unknown>): boolean {
  const parentID = asTrimmedString(item.parentID);
  if (parentID) return true;
  const metadata = isRecord(item.metadata) ? item.metadata : null;
  const openchamber = metadata && isRecord(metadata.openchamber) ? metadata.openchamber : null;
  if (!openchamber) return false;
  const kind = openchamber.kind;
  if (kind !== 'workflow-agent' && kind !== 'operator-child') return false;
  if (kind === 'operator-child' && isRecord(openchamber.remoteOwner)) return false;
  return Boolean(asTrimmedString(openchamber.parentID));
}

function isPinned(openchamber: Record<string, unknown> | null): boolean {
  if (!openchamber || !isRecord(openchamber.pinned)) return false;
  return typeof openchamber.pinned.at === 'number';
}

function safeModel(raw: unknown): SyncedSession['model'] {
  if (!isRecord(raw)) return null;
  const providerID = asTrimmedString(raw.providerID);
  const modelID = asTrimmedString(raw.id) || asTrimmedString(raw.modelID);
  if (!providerID || !modelID) return null;
  return {
    providerID: providerID.slice(0, MODEL_PROVIDER_MAX),
    modelID: modelID.slice(0, MODEL_ID_MAX),
  };
}

function resolveProjectScope(
  canonical: string,
  directory: string,
  projectId: string,
  config: OpenChamberSyncConfig,
): ProjectScope {
  const candidates = [canonical, directory].filter(Boolean);
  for (const candidate of candidates) {
    if (isInChatDirectory(candidate, config.chatRoot)) return { ...CHATS_SCOPE };
  }
  const normalizedCanonical = normalizePath(canonical);
  const normalizedDirectory = normalizePath(directory);
  let best: ConfiguredProject | null = null;
  let bestLength = -1;
  for (const project of config.projects) {
    const base = normalizePath(project.path);
    if (!base) continue;
    const matches = [normalizedCanonical, normalizedDirectory].some(
      (target) => target === base || (target.length > base.length && target.startsWith(`${base}/`)),
    );
    if (!matches) continue;
    const exact = normalizedCanonical === base || normalizedDirectory === base;
    const score = exact ? base.length + 1_000_000 : base.length;
    if (score > bestLength) {
      best = project;
      bestLength = score;
    }
  }
  if (best) return { id: best.id, label: best.label };

  const base = canonical || directory || projectId;
  if (!base) return { ...CHATS_SCOPE };
  const label = (basenameFromPath(base) || 'Project').slice(0, PROJECT_LABEL_MAX);
  const id = `path_${Buffer.from(base, 'utf8').toString('base64url')}`.slice(0, PROJECT_ID_MAX);
  return { id, label };
}

function parseOpenCodeProjects(data: unknown): OpenCodeProjectRef[] {
  const rows = Array.isArray(data) ? data : isRecord(data) && Array.isArray(data.data) ? data.data : null;
  if (!rows) return [];
  const projects: OpenCodeProjectRef[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const id = asTrimmedString(row.id);
    const canonical = asTrimmedString(row.canonical);
    if (!id || !canonical) continue;
    projects.push({ id, canonical });
  }
  return projects;
}

const SIDEBAR_SKIPPED_KINDS = new Set(['review', 'btw', 'scheduled']);

type SessionRow = {
  sessionId: string;
  title: string;
  directory: string;
  project: ProjectScope;
  workState: SyncedSessionWorkState | null;
  doneAt: number | null;
  createdAt: number | null;
  updatedAt: number | null;
  model: SyncedSession['model'];
  variant: string | null;
  agent: string | null;
  pinned: boolean;
  chatDirectory: boolean;
  /**
   * True for top-level user-facing sessions OpenChamber did not start on
   * behalf of an extension (review/btw/scheduled side threads are excluded).
   * These are the sessions a user starts from OpenChamber's own sidebar.
   */
  sidebarEligible: boolean;
};

function collectSessionRows(
  items: readonly unknown[],
  projects: readonly OpenCodeProjectRef[],
  config: OpenChamberSyncConfig,
): SessionRow[] {
  const canonicalByProjectId = new Map<string, string>();
  for (const project of projects) canonicalByProjectId.set(project.id, project.canonical);
  const seen = new Set<string>();
  const rows: SessionRow[] = [];

  for (const raw of items) {
    if (!isRecord(raw)) continue;
    const sessionId = asTrimmedString(raw.id);
    if (!sessionId || sessionId.length > SESSION_ID_MAX || seen.has(sessionId)) continue;
    if (isChildSession(raw)) continue;

    const location = isRecord(raw.location) ? raw.location : null;
    const directory = asTrimmedString(location?.directory) || asTrimmedString(raw.directory);
    if (directory.length > DIRECTORY_MAX) continue;

    const time = isRecord(raw.time) ? raw.time : null;
    if (typeof time?.archived === 'number' && time.archived > 0) continue;

    const metadata = isRecord(raw.metadata) ? raw.metadata : null;
    const openchamber = metadata && isRecord(metadata.openchamber) ? metadata.openchamber : null;
    const work = openchamber && isRecord(openchamber.work) ? openchamber.work : null;
    const state = work?.state;
    const workState: SyncedSessionWorkState | null = state === 'open' || state === 'done'
      ? (state as SyncedSessionWorkState)
      : null;

    const projectId = asTrimmedString(raw.projectID);
    const canonical = (projectId && canonicalByProjectId.get(projectId)) || directory;
    const project = resolveProjectScope(canonical, directory, projectId, config);
    const modelRaw = isRecord(raw.model) ? raw.model : null;
    const variant = asTrimmedString(modelRaw?.variant).slice(0, VARIANT_MAX) || null;
    const agent = asTrimmedString(raw.agent).slice(0, AGENT_MAX) || null;
    const kind = asTrimmedString(openchamber?.kind);
    const startedByExtension = asTrimmedString(openchamber?.startedByExtension);

    seen.add(sessionId);
    rows.push({
      sessionId,
      title: asTrimmedString(raw.title),
      directory,
      project,
      workState,
      doneAt: asTimestamp(work?.doneAt),
      createdAt: asTimestamp(time?.created),
      updatedAt: asTimestamp(time?.updated),
      model: safeModel(modelRaw),
      variant,
      agent,
      pinned: isPinned(openchamber),
      chatDirectory: isInChatDirectory(directory, config.chatRoot),
      sidebarEligible: startedByExtension.length === 0 && !SIDEBAR_SKIPPED_KINDS.has(kind),
    });
  }
  return rows;
}

function syncedFromRow(
  row: SessionRow,
  workState: SyncedSessionWorkState,
  doneAt: number | null = row.doneAt,
): SyncedSession {
  return {
    sessionId: row.sessionId,
    title: row.title,
    directory: row.directory || null,
    project: row.project,
    workState,
    doneAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    model: row.model,
    variant: row.variant,
    agent: row.agent,
  };
}

/**
 * Mirrors OpenChamber's In work and Done lists. Chat directories are excluded
 * because OpenChamber never puts chat sessions in those lists.
 */
function mapWorkSessions(rows: readonly SessionRow[], config: OpenChamberSyncConfig): SyncedSession[] {
  const synced: SyncedSession[] = [];
  for (const row of rows) {
    if (row.chatDirectory) continue;
    if (row.workState === null) continue;
    if (row.workState === 'open') {
      if (!config.sessionWorkEnabled) continue;
      if (!config.sessionWorkIncludesPinned && row.pinned) continue;
    }
    synced.push(syncedFromRow(row, row.workState));
  }
  return synced;
}

/**
 * Sessions a user starts from OpenChamber's own sidebar that are not (yet) in
 * the In work / Done lists: new Chats sessions (chats are never auto-marked In
 * work), project sessions before OpenChamber writes their work metadata, and
 * chat sessions whose work metadata was written when a board card moved to
 * Done. The service limits these to sessions created at or after its persisted
 * sidebar baseline, so older session history is never imported.
 */
function mapSidebarTrackedSessions(
  rows: readonly SessionRow[],
  workSessions: readonly SyncedSession[],
): { sessions: SyncedSession[]; latestCreatedAt: number | null } {
  const workIds = new Set(workSessions.map((session) => session.sessionId));
  const sessions: SyncedSession[] = [];
  let latestCreatedAt: number | null = null;
  for (const row of rows) {
    if (!row.sidebarEligible) continue;
    if (row.createdAt !== null && (latestCreatedAt === null || row.createdAt > latestCreatedAt)) {
      latestCreatedAt = row.createdAt;
    }
    if (row.createdAt === null) continue;
    if (workIds.has(row.sessionId)) continue;
    const done = row.workState === 'done';
    sessions.push(
      syncedFromRow(
        row,
        done ? 'done' : 'open',
        done ? (row.doneAt ?? row.updatedAt ?? null) : null,
      ),
    );
  }
  return { sessions, latestCreatedAt };
}

export function mapOpenChamberSessions(
  items: readonly unknown[],
  projects: readonly OpenCodeProjectRef[],
  config: OpenChamberSyncConfig,
): SyncedSession[] {
  return mapWorkSessions(collectSessionRows(items, projects, config), config);
}

/**
 * Maps sidebar-started sessions that are outside OpenChamber's In work / Done
 * lists, plus the newest sidebar-eligible session creation time used as the
 * service's initial import baseline. Older sessions are filtered by the caller.
 */
export function mapOpenChamberSidebarSessions(
  items: readonly unknown[],
  projects: readonly OpenCodeProjectRef[],
  config: OpenChamberSyncConfig,
): { sessions: SyncedSession[]; latestCreatedAt: number | null } {
  const rows = collectSessionRows(items, projects, config);
  const workSessions = mapWorkSessions(rows, config);
  return mapSidebarTrackedSessions(rows, workSessions);
}

async function fetchJson(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`OpenChamber's local API is unreachable: ${error instanceof Error ? error.message : String(error)}`);
  }
  const text = await response.text().catch(() => '');
  if (!response.ok) {
    const detail = text.trim().slice(0, 200);
    throw new Error(`OpenChamber answered HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
  }
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    throw new Error('OpenChamber returned invalid JSON from its local API.');
  }
}

async function fetchAllSessionItems(
  port: number,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ items: unknown[]; complete: boolean }> {
  const items: unknown[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 100; page += 1) {
    const url = `http://127.0.0.1:${port}/api/session?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const data = await fetchJson(fetchImpl, url, timeoutMs);
    let rows: unknown[];
    let nextCursor: string | null = null;
    if (Array.isArray(data)) {
      rows = data;
    } else if (isRecord(data) && Array.isArray(data.data)) {
      rows = data.data;
      const responseCursor = isRecord(data.cursor) ? data.cursor : null;
      nextCursor = typeof responseCursor?.next === 'string' && responseCursor.next ? responseCursor.next : null;
    } else {
      throw new Error('OpenChamber session list has an unknown shape.');
    }
    items.push(...rows);
    if (rows.length === 0 || !nextCursor) return { items, complete: true };
    if (seenCursors.has(nextCursor)) return { items, complete: false };
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }
  return { items, complete: false };
}

export type OpenChamberSessionSync = {
  /** Sessions in OpenChamber's In work / Done lists (busy/idle is checked later). */
  sessions: SyncedSession[];
  /**
   * Top-level sidebar-started sessions outside In work / Done (new Chats
   * sessions, project sessions before work metadata, chat sessions marked done
   * from the board). Mapped with workState 'open' unless marked done. The
   * service imports only those created at or after its persisted baseline.
   */
  sidebarSessions?: SyncedSession[];
  /** Newest sidebar-eligible session creation time, for the initial baseline. */
  latestSidebarCreatedAt?: number | null;
  titles: Map<string, string>;
  /**
   * Every valid session id the local API returned, including chats, archived,
   * untracked, and child sessions. Used to tell a deleted linked session apart
   * from one that is simply outside In work / Done.
   */
  existingSessionIds: Set<string>;
  /** False when pagination stopped before the local API's last page. */
  complete: boolean;
};

/**
 * Collects every valid session id OpenChamber returns so sync can tell a
 * deleted linked session apart from one that is outside In work/done.
 */
export function mapOpenChamberSessionIds(items: readonly unknown[]): Set<string> {
  const ids = new Set<string>();
  for (const raw of items) {
    if (!isRecord(raw)) continue;
    const sessionId = asTrimmedString(raw.id);
    if (!sessionId || sessionId.length > SESSION_ID_MAX) continue;
    ids.add(sessionId);
  }
  return ids;
}

/**
 * Collects every top-level session title OpenChamber returns, including chats,
 * archived sessions, and sessions outside In work/done. Linked board cards keep
 * their titles in sync even when their session is not part of sidebar state.
 */
export function mapOpenChamberSessionTitles(items: readonly unknown[]): Map<string, string> {
  const titles = new Map<string, string>();
  for (const raw of items) {
    if (!isRecord(raw)) continue;
    const sessionId = asTrimmedString(raw.id);
    if (!sessionId) continue;
    const title = asTrimmedString(raw.title);
    if (!title) continue;
    if (!titles.has(sessionId)) titles.set(sessionId, title);
  }
  return titles;
}

export async function readOpenChamberSessionSync(
  options: OpenChamberSessionsOptions = {},
): Promise<OpenChamberSessionSync> {
  const settingsPath = options.settingsPath ?? openChamberSettingsPath();
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  let settingsText: string | null = null;
  try {
    settingsText = await readFile(settingsPath, 'utf8');
  } catch {
    settingsText = null;
  }
  const port = settingsText ? parseOpenChamberDesktopPort(settingsText) : null;
  if (port === null) {
    throw new Error('OpenChamber desktop port is not available in settings.json.');
  }
  const dataDir = options.dataDir ?? dirname(settingsPath);
  const config = parseSyncSettingsRecord(settingsText, dataDir);
  const [{ items, complete }, projectRows] = await Promise.all([
    fetchAllSessionItems(port, fetchImpl, timeoutMs),
    fetchJson(fetchImpl, `http://127.0.0.1:${port}/api/project`, timeoutMs).catch(() => null),
  ]);
  const projects = parseOpenCodeProjects(projectRows);
  const rows = collectSessionRows(items, projects, config);
  const workSessions = mapWorkSessions(rows, config);
  const sidebar = mapSidebarTrackedSessions(rows, workSessions);
  return {
    sessions: workSessions,
    sidebarSessions: sidebar.sessions,
    latestSidebarCreatedAt: sidebar.latestCreatedAt,
    titles: mapOpenChamberSessionTitles(items),
    existingSessionIds: mapOpenChamberSessionIds(items),
    complete,
  };
}

export async function readOpenChamberSyncedSessions(options: OpenChamberSessionsOptions = {}): Promise<SyncedSession[]> {
  return (await readOpenChamberSessionSync(options)).sessions;
}
