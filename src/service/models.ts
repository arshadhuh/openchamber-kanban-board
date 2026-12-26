import { readFile } from 'node:fs/promises';

import { VARIANT_MAX, isRecord } from '../shared/domain.ts';
import { openChamberSettingsPath, parseOpenChamberDesktopPort } from './defaults.ts';

/**
 * Compact subset of OpenChamber's `/api/model` catalog: each full model key
 * (`providerID/modelID`) mapped to the thinking variant IDs that model accepts.
 * The panel uses this to show model-aware thinking menus and clear unsupported
 * overrides. Models with no thinking levels map to an empty array; models
 * missing from the catalog are unknown (the panel falls back to its legacy list).
 */
export type OpenChamberModelCatalog = {
  defaultModel: string | null;
  variants: Record<string, string[]>;
};

export const EMPTY_MODEL_CATALOG: OpenChamberModelCatalog = { defaultModel: null, variants: {} };

export type ReadModelCatalogOptions = {
  settingsPath?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function modelCatalogKey(providerID: string, modelID: string): string {
  return `${providerID}/${modelID}`;
}

function catalogRowKey(row: Record<string, unknown>): string | null {
  const providerID = trimmed(row.providerID);
  const modelID = trimmed(row.modelID) || trimmed(row.id);
  if (!providerID || !modelID) return null;
  return modelCatalogKey(providerID, modelID);
}

function catalogVariantIDs(raw: unknown): string[] {
  let entries: unknown[];
  if (Array.isArray(raw)) {
    entries = raw;
  } else if (isRecord(raw)) {
    // OpenCode may return variants as a record keyed by variant id.
    entries = Object.keys(raw);
  } else {
    return [];
  }
  const variants: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const id = typeof entry === 'string'
      ? entry.trim()
      : isRecord(entry)
        ? trimmed(entry.id) || trimmed(entry.name)
        : '';
    if (!id || id.length > VARIANT_MAX || seen.has(id)) continue;
    seen.add(id);
    variants.push(id);
  }
  return variants;
}

export function parseOpenChamberModelCatalog(modelsPayload: unknown, defaultModelPayload?: unknown): OpenChamberModelCatalog {
  const rows = Array.isArray(modelsPayload)
    ? modelsPayload
    : isRecord(modelsPayload) && Array.isArray(modelsPayload.data)
      ? modelsPayload.data
      : [];
  const variants: Record<string, string[]> = {};
  for (const raw of rows) {
    if (!isRecord(raw)) continue;
    const key = catalogRowKey(raw);
    if (!key) continue;
    const ids = catalogVariantIDs(raw.variants);
    const existing = variants[key];
    if (!existing) {
      variants[key] = ids;
      continue;
    }
    for (const id of ids) {
      if (!existing.includes(id)) existing.push(id);
    }
  }

  const defaultRow = isRecord(defaultModelPayload) && isRecord(defaultModelPayload.data)
    ? defaultModelPayload.data
    : isRecord(defaultModelPayload)
      ? defaultModelPayload
      : null;
  return {
    defaultModel: defaultRow ? catalogRowKey(defaultRow) : null,
    variants,
  };
}

async function fetchJson(fetchImpl: typeof fetch, url: string, timeoutMs: number): Promise<unknown> {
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

export async function readOpenChamberModelCatalog(options: ReadModelCatalogOptions = {}): Promise<OpenChamberModelCatalog> {
  const settingsPath = options.settingsPath ?? openChamberSettingsPath();
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 4000;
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
  const base = `http://127.0.0.1:${port}`;
  const [models, defaultModel] = await Promise.all([
    fetchJson(fetchImpl, `${base}/api/model`, timeoutMs),
    fetchJson(fetchImpl, `${base}/api/model/default`, timeoutMs).catch(() => null),
  ]);
  return parseOpenChamberModelCatalog(models, defaultModel);
}
