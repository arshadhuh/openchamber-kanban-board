import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export type OpenChamberDefaults = {
  model: string | null;
  variant: string | null;
  agent: string | null;
};

export type OpenChamberDictationProvider = 'local' | 'opencode' | 'openai-compatible';

export type OpenChamberDictationSettings = {
  enabled: boolean;
  provider: OpenChamberDictationProvider;
  language: string | null;
  localModel: string | null;
  vocabulary: string | null;
  opencodeModel: string | null;
  serverUrl: string | null;
  serverModel: string | null;
  endpointPath: string | null;
  keyProvider: string | null;
  prompt: string | null;
  correctTranscript: boolean;
};

const EMPTY_DEFAULTS: OpenChamberDefaults = { model: null, variant: null, agent: null };

function cleanDefault(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function dictationProvider(value: unknown): OpenChamberDictationProvider {
  if (value === 'opencode') return 'opencode';
  if (value === 'openai-compatible' || value === 'server') return 'openai-compatible';
  return 'local';
}

export function parseOpenChamberDictationSettings(text: string): OpenChamberDictationSettings {
  const defaults: OpenChamberDictationSettings = {
    enabled: true,
    provider: 'local',
    language: null,
    localModel: null,
    vocabulary: null,
    opencodeModel: null,
    serverUrl: null,
    serverModel: null,
    endpointPath: null,
    keyProvider: null,
    prompt: null,
    correctTranscript: false,
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return defaults;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
  const record = parsed as Record<string, unknown>;
  return {
    enabled: record.dictationEnabled !== false,
    provider: dictationProvider(record.sttProvider),
    language: cleanDefault(record.sttLanguage),
    localModel: cleanDefault(record.sttLocalModel),
    vocabulary: cleanDefault(record.sttLocalVocabulary),
    opencodeModel: cleanDefault(record.sttOpencodeModel),
    serverUrl: cleanDefault(record.sttServerUrl),
    serverModel: cleanDefault(record.sttModel),
    endpointPath: cleanDefault(record.sttEndpointPath),
    keyProvider: cleanDefault(record.sttKeyProvider),
    prompt: cleanDefault(record.sttPrompt),
    correctTranscript: record.sttCorrectTranscript === true,
  };
}

export async function readOpenChamberDictationSettings(
  settingsPath = openChamberSettingsPath(),
): Promise<OpenChamberDictationSettings> {
  try {
    return parseOpenChamberDictationSettings(await readFile(settingsPath, 'utf8'));
  } catch {
    return parseOpenChamberDictationSettings('');
  }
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
