import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const BUILT_IN_AGENTS = ['build', 'plan'];
const FALLBACK_AGENTS = ['ask', 'build', 'plan'];

function openCodeConfigDir(): string {
  return join(homedir(), '.config', 'opencode');
}

export function defaultAgentDirs(): string[] {
  const config = openCodeConfigDir();
  return [join(config, 'agents'), join(config, 'agent')];
}

export function defaultOpenCodeConfigPath(): string {
  return join(openCodeConfigDir(), 'opencode.json');
}

export function isSelectableAgentMarkdown(content: string): boolean {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!match) return true;
  const frontmatter = match[1] ?? '';
  if (/^\s*mode:\s*['"]?subagent['"]?\s*$/mi.test(frontmatter)) return false;
  if (/^\s*(hidden|disable|disabled):\s*true\s*$/mi.test(frontmatter)) return false;
  return true;
}

export function parseInlineAgentNames(text: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  const record = parsed as Record<string, unknown>;
  const names: string[] = [];
  for (const key of ['agent', 'agents']) {
    const section = record[key];
    if (!section || typeof section !== 'object' || Array.isArray(section)) continue;
    for (const [name, config] of Object.entries(section as Record<string, unknown>)) {
      const trimmed = name.trim();
      if (!trimmed) continue;
      if (config && typeof config === 'object' && !Array.isArray(config)) {
        const entry = config as Record<string, unknown>;
        const mode = typeof entry.mode === 'string' ? entry.mode.trim().toLowerCase() : '';
        if (mode === 'subagent') continue;
        if (entry.hidden === true || entry.disable === true || entry.disabled === true) continue;
      }
      names.push(trimmed);
    }
  }
  return names;
}

export async function readOpenChamberAgents(
  dirs = defaultAgentDirs(),
  configPath = defaultOpenCodeConfigPath(),
): Promise<string[]> {
  const names = new Set(BUILT_IN_AGENTS);
  let readAnyDir = false;

  for (const dir of dirs) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    readAnyDir = true;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const lower = entry.name.toLowerCase();
      if (!lower.endsWith('.md')) continue;
      const name = entry.name.slice(0, -3).trim();
      if (!name) continue;
      try {
        const content = await readFile(join(dir, entry.name), 'utf8');
        if (!isSelectableAgentMarkdown(content)) continue;
      } catch {
        continue;
      }
      names.add(name);
    }
  }

  try {
    const text = await readFile(configPath, 'utf8');
    for (const name of parseInlineAgentNames(text)) names.add(name);
  } catch {
    // Inline agent config is optional.
  }

  if (!readAnyDir && names.size === BUILT_IN_AGENTS.length) {
    return [...FALLBACK_AGENTS];
  }
  return [...names].sort((left, right) => left.localeCompare(right));
}
