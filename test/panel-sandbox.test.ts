import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('panel sandbox constraints', () => {
  test('the card editor never relies on native form submission', () => {
    const source = readFileSync(resolve(import.meta.dir, '..', 'src', 'panel', 'main.ts'), 'utf8');
    // OpenChamber hosts panels in a sandboxed iframe (`sandbox allow-scripts`)
    // without allow-forms, so native form submission and its submit event are
    // blocked before a handler can run. The editor must stay click/Enter driven.
    expect(source).not.toMatch(/h\(\s*['"]form['"]/);
    expect(source).not.toMatch(/type:\s*['"]submit['"]/);
    expect(source).not.toMatch(/addEventListener\(\s*['"]submit['"]/);
    expect(source).toContain("role: 'dialog'");
  });
});
