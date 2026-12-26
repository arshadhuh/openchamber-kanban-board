import { readFile } from 'node:fs/promises';

import { isRecord } from '../shared/domain.ts';
import { openChamberSettingsPath, parseOpenChamberDesktopPort } from './defaults.ts';

export type AddedProject = {
  id: string;
  label: string;
  directory: string;
};

export type AddProjectResult = {
  path: string;
  project: AddedProject;
};

export type AddProjectOptions = {
  settingsPath?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

const PROJECT_PATH_MAX = 4096;

function normalizeProjectPath(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function fallbackProjectId(directory: string): string {
  const normalized = directory.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  return `path_${Buffer.from(normalized, 'utf8').toString('base64url')}`;
}

function fallbackProjectLabel(directory: string): string {
  const parts = directory.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] ?? directory;
}

export async function addOpenChamberProject(
  requestedPath: string,
  options: AddProjectOptions = {},
): Promise<AddProjectResult> {
  const path = requestedPath.trim();
  if (!path) throw new Error('Enter a project folder path.');
  if (path.length > PROJECT_PATH_MAX) throw new Error('The project folder path is too long.');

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

  let response: Response;
  try {
    response = await fetchImpl(`http://127.0.0.1:${port}/api/openchamber/directory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ path }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`OpenChamber's local API is unreachable: ${error instanceof Error ? error.message : String(error)}`);
  }

  const text = await response.text().catch(() => '');
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const detail = isRecord(payload) && typeof payload.error === 'string' ? payload.error.trim() : '';
    throw new Error(detail || `OpenChamber answered HTTP ${response.status}${text.trim() ? `: ${text.trim().slice(0, 200)}` : ''}`);
  }

  const resolvedPath = isRecord(payload) && typeof payload.path === 'string' && payload.path.trim()
    ? payload.path.trim()
    : path;
  const settings = isRecord(payload) && isRecord(payload.settings) ? payload.settings : null;
  const projectRows = settings && Array.isArray(settings.projects) ? settings.projects : [];
  const wantedPath = normalizeProjectPath(resolvedPath);
  const row = projectRows.find(
    (entry) => isRecord(entry)
      && typeof entry.path === 'string'
      && normalizeProjectPath(entry.path) === wantedPath,
  );
  const rowId = isRecord(row) && typeof row.id === 'string' ? row.id.trim() : '';
  const rowLabel = isRecord(row) && typeof row.label === 'string' ? row.label.trim() : '';
  const project: AddedProject = {
    id: rowId || fallbackProjectId(resolvedPath),
    label: rowLabel || fallbackProjectLabel(resolvedPath),
    directory: resolvedPath,
  };
  return { path: resolvedPath, project };
}
