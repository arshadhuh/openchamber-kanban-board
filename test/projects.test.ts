import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { addOpenChamberProject } from '../src/service/projects.ts';

async function withSettingsFile(
  contents: Record<string, unknown>,
  run: (settingsPath: string) => Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'kanban-projects-'));
  try {
    const settingsPath = join(dir, 'settings.json');
    await writeFile(settingsPath, JSON.stringify(contents), 'utf8');
    await run(settingsPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('OpenChamber add project', () => {
  test('posts the folder path to the local API and returns the registered project', async () => {
    const settingsPath = await mkdtemp(join(tmpdir(), 'kanban-projects-settings-'));
    try {
      const file = join(settingsPath, 'settings.json');
      await writeFile(file, JSON.stringify({ desktopLocalPort: 43125 }), 'utf8');
      const calls: Array<{ url: string; init?: RequestInit }> = [];
      const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init });
        return new Response(
          JSON.stringify({
            success: true,
            path: 'C:/Users/Admin/Desktop/Projects/new-app',
            settings: {
              projects: [
                { id: 'path_existing', path: 'C:/existing', label: 'Existing' },
                { id: 'path_new', path: 'c:/users/admin/desktop/projects/new-app/', label: 'New app' },
              ],
            },
          }),
          { status: 200 },
        );
      }) as typeof fetch;

      const result = await addOpenChamberProject('  C:\\Users\\Admin\\Desktop\\Projects\\new-app  ', {
        settingsPath: file,
        fetch: fetchImpl,
      });
      expect(result).toEqual({
        path: 'C:/Users/Admin/Desktop/Projects/new-app',
        project: {
          id: 'path_new',
          label: 'New app',
          directory: 'C:/Users/Admin/Desktop/Projects/new-app',
        },
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toBe('http://127.0.0.1:43125/api/openchamber/directory');
      expect(calls[0]?.init?.method).toBe('POST');
      expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
        path: 'C:\\Users\\Admin\\Desktop\\Projects\\new-app',
      });
    } finally {
      await rm(settingsPath, { recursive: true, force: true });
    }
  });

  test('falls back to deterministic path ids and folder names when settings omit the project', async () => {
    await withSettingsFile({ desktopLocalPort: 43126 }, async (settingsPath) => {
      const fetchImpl = (async () =>
        new Response(JSON.stringify({ success: true, settings: {} }), { status: 200 })) as unknown as typeof fetch;
      const result = await addOpenChamberProject('C:/Projects/plain-folder', { settingsPath, fetch: fetchImpl });
      expect(result.project.directory).toBe('C:/Projects/plain-folder');
      expect(result.project.label).toBe('plain-folder');
      expect(result.project.id).toBe(`path_${Buffer.from('C:/Projects/plain-folder', 'utf8').toString('base64url')}`);
    });
  });

  test('rejects empty paths, missing settings ports, local API errors, and unreachable APIs', async () => {
    await expect(addOpenChamberProject('   ')).rejects.toThrow('Enter a project folder path.');

    await withSettingsFile({}, async (settingsPath) => {
      await expect(
        addOpenChamberProject('C:/Projects/x', { settingsPath, fetch: (async () => new Response('')) as unknown as typeof fetch }),
      ).rejects.toThrow('desktop port');
    });

    await withSettingsFile({ desktopLocalPort: 43127 }, async (settingsPath) => {
      const errorFetch = (async () =>
        new Response(JSON.stringify({ error: 'Directory does not exist.' }), { status: 400 })) as unknown as typeof fetch;
      await expect(addOpenChamberProject('C:/missing', { settingsPath, fetch: errorFetch })).rejects.toThrow(
        'Directory does not exist.',
      );

      const downFetch = (async () => {
        throw new Error('connect ECONNREFUSED');
      }) as unknown as typeof fetch;
      await expect(addOpenChamberProject('C:/Projects/x', { settingsPath, fetch: downFetch })).rejects.toThrow(
        "OpenChamber's local API is unreachable",
      );

      const invalidJsonFetch = (async () => new Response('not json', { status: 200 })) as unknown as typeof fetch;
      const fallback = await addOpenChamberProject('C:\\Projects\\fallback', {
        settingsPath,
        fetch: invalidJsonFetch,
      });
      expect(fallback.path).toBe('C:\\Projects\\fallback');
      expect(fallback.project.label).toBe('fallback');
    });
  });
});
