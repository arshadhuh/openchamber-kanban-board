import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export type OpenChamberDefaults = {
  model: string | null;
  variant: string | null;
  agent: string | null;
};

const EMPTY_DEFAULTS: OpenChamberDefaults = { model: null, variant: null, agent: null };

function cleanDefault(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function parseOpenChamberSettings(text: string): OpenChamberDefaults {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ...EMPTY_DEFAULTS };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...EMPTY_DEFAULTS };
  const record = parsed as Record<string, unknown>;
  return {
    model: cleanDefault(record.defaultModel),
    variant: cleanDefault(record.defaultVariant),
    agent: cleanDefault(record.defaultAgent),
  };
}

export function parseOpenChamberDesktopPort(text: string): number | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const port = (parsed as Record<string, unknown>).desktopLocalPort;
  return typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}

export function openChamberDataDir(env: Record<string, string | undefined> = process.env): string {
  const configured = env.OPENCHAMBER_DATA_DIR?.trim();
  return configured ? resolve(configured) : join(homedir(), '.config', 'openchamber');
}

export function openChamberSettingsPath(env: Record<string, string | undefined> = process.env): string {
  return join(openChamberDataDir(env), 'settings.json');
}

export async function readOpenChamberDefaults(settingsPath = openChamberSettingsPath()): Promise<OpenChamberDefaults> {
  try {
    return parseOpenChamberSettings(await readFile(settingsPath, 'utf8'));
  } catch {
    return { ...EMPTY_DEFAULTS };
  }
}

export async function readOpenChamberLocalPort(settingsPath = openChamberSettingsPath()): Promise<number | null> {
  try {
    return parseOpenChamberDesktopPort(await readFile(settingsPath, 'utf8'));
  } catch {
    return null;
  }
}
