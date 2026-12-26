import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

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

export function openChamberSettingsPath(): string {
  return join(homedir(), '.config', 'openchamber', 'settings.json');
}

export async function readOpenChamberDefaults(settingsPath = openChamberSettingsPath()): Promise<OpenChamberDefaults> {
  try {
    return parseOpenChamberSettings(await readFile(settingsPath, 'utf8'));
  } catch {
    return { ...EMPTY_DEFAULTS };
  }
}
