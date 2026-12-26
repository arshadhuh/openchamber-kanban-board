import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  isSelectableAgentMarkdown,
  parseInlineAgentNames,
  readOpenChamberAgents,
} from '../src/service/agents.ts';

describe('OpenChamber agent discovery', () => {
  test('filters markdown agents by frontmatter mode and flags', () => {
    expect(isSelectableAgentMarkdown('---\ndescription: Research\nmode: primary\n---\nBody')).toBe(true);
    expect(isSelectableAgentMarkdown('---\nmode: all\n---\nBody')).toBe(true);
    expect(isSelectableAgentMarkdown('---\nmode: subagent\n---\nBody')).toBe(false);
    expect(isSelectableAgentMarkdown('---\nhidden: true\n---\nBody')).toBe(false);
    expect(isSelectableAgentMarkdown('---\ndisable: true\n---\nBody')).toBe(false);
    expect(isSelectableAgentMarkdown('Just a prompt with no frontmatter')).toBe(true);
  });

  test('reads inline agent names and skips subagent/disabled entries', () => {
    const names = parseInlineAgentNames(
      JSON.stringify({
        agent: {
          reviewer: { mode: 'primary' },
          helper: { mode: 'subagent' },
          hidden: { hidden: true },
          off: { disable: true },
        },
        agents: { writer: {} },
      }),
    );
    expect(names.sort()).toEqual(['reviewer', 'writer']);
    expect(parseInlineAgentNames('{bad json')).toEqual([]);
    expect(parseInlineAgentNames('null')).toEqual([]);
  });

  test('lists built-in agents plus configured markdown files sorted by name', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kanban-agents-'));
    try {
      await writeFile(join(dir, 'ask.md'), '---\nmode: primary\n---\nAsk body');
      await writeFile(join(dir, 'reviewer.md'), '---\ndescription: Reviewer\n---\nReview body');
      await writeFile(join(dir, 'helper.md'), '---\nmode: subagent\n---\nHelper body');
      await writeFile(join(dir, 'hidden.md'), '---\nhidden: true\n---\nHidden body');
      await writeFile(join(dir, 'notes.txt'), 'not an agent');

      const agents = await readOpenChamberAgents([dir], join(dir, 'missing-opencode.json'));
      expect(agents).toEqual(['ask', 'build', 'plan', 'reviewer']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('falls back to ask/build/plan when no agent directory exists', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kanban-agents-'));
    try {
      const agents = await readOpenChamberAgents([join(dir, 'missing')], join(dir, 'missing.json'));
      expect(agents).toEqual(['ask', 'build', 'plan']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
