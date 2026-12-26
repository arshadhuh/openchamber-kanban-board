import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { StartPayload } from '../src/shared/domain.ts';
import {
  AttachmentStore,
  createOpenChamberAttachmentSessionStarter,
  localSessionCreateBody,
  promptFilesFromAttachments,
} from '../src/service/attachments.ts';

function startPayload(overrides: Partial<StartPayload> = {}): StartPayload {
  return {
    cardId: 'card_1',
    attemptId: 'att_1',
    title: 'Visual task',
    prompt: 'Look at [shot.png]',
    project: { id: 'path_demo', label: 'Demo' },
    model: null,
    variant: null,
    agent: null,
    attachments: [{ id: 'att_1', filename: 'shot.png', mimeType: 'image/png', size: 4 }],
    ...overrides,
  };
}

async function tempSettings(settings: Record<string, unknown>): Promise<{ dir: string; path: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'kanban-attachments-test-'));
  const path = join(dir, 'settings.json');
  await writeFile(path, JSON.stringify(settings), 'utf8');
  return { dir, path };
}

describe('AttachmentStore', () => {
  test('writes, reads, removes, and refuses unsafe IDs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kanban-attachment-store-'));
    try {
      const store = new AttachmentStore(dir);
      const bytes = new Uint8Array([1, 2, 3, 4, 250]);
      await store.write('att_one', bytes);
      expect(new Uint8Array(await store.read('att_one'))).toEqual(bytes);
      expect(await readFile(join(dir, 'attachments', 'att_one'))).toEqual(Buffer.from(bytes));
      expect(() => store.filePath('../state.json')).toThrow(/Invalid attachment ID/);
      await expect(store.read('att_missing')).rejects.toMatchObject({ code: 'ENOENT' });
      await store.remove('att_one');
      await expect(store.read('att_one')).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(store.remove('att_one')).resolves.toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('OpenChamber attachment session starter', () => {
  test('builds the local create body like the host start call', () => {
    expect(localSessionCreateBody(startPayload())).toEqual({
      projectId: 'path_demo',
      title: 'Visual task',
    });
    expect(localSessionCreateBody(startPayload({
      project: { id: 'openchamber:chats', label: 'Chats' },
      model: { providerID: 'openrouter', modelID: 'deepseek/deepseek-v4.1-flash-1214' },
      variant: 'max',
      agent: 'build',
    }))).toEqual({
      projectId: 'openchamber:chats',
      title: 'Visual task',
      model: 'openrouter/deepseek/deepseek-v4.1-flash-1214',
      variant: 'max',
      agent: 'build',
    });
  });

  test('builds file parts with data URLs and filenames', () => {
    expect(promptFilesFromAttachments([
      { filename: 'shot.png', mimeType: 'image/png', data: new Uint8Array([1, 2, 3, 4]) },
      { filename: 'notes.txt', mimeType: 'text/plain', data: Buffer.from('hello') },
    ])).toEqual([
      { uri: 'data:image/png;base64,AQIDBA==', name: 'shot.png' },
      { uri: 'data:text/plain;base64,aGVsbG8=', name: 'notes.txt' },
    ]);
  });

  test('creates a session without a prompt, then sends the prompt with files and directory', async () => {
    const settings = await tempSettings({ desktopLocalPort: 57123 });
    const calls: Array<{ url: string; body: any }> = [];
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: JSON.parse(String(init?.body ?? 'null')) });
      if (url.endsWith('/api/openchamber/sessions')) {
        return new Response(JSON.stringify({
          sessionId: 'ses_visual',
          directory: 'C:\\work\\demo',
          model: { providerID: 'p', modelID: 'm' },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ data: { id: 'msg_1' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const starter = createOpenChamberAttachmentSessionStarter({ settingsPath: settings.path, fetch: fakeFetch });
    try {
      const result = await starter(
        startPayload({ model: { providerID: 'openrouter', modelID: 'vendor/model' }, variant: 'max', agent: 'build' }),
        [{ filename: 'shot.png', mimeType: 'image/png', data: new Uint8Array([1, 2, 3, 4]) }],
      );
      expect(result).toEqual({ sessionId: 'ses_visual', directory: 'C:\\work\\demo' });
      expect(calls).toHaveLength(2);
      expect(calls[0]).toEqual({
        url: 'http://127.0.0.1:57123/api/openchamber/sessions',
        body: {
          projectId: 'path_demo',
          title: 'Visual task',
          model: 'openrouter/vendor/model',
          variant: 'max',
          agent: 'build',
        },
      });
      expect('prompt' in calls[0]!.body).toBe(false);
      expect(calls[1]).toEqual({
        url: `http://127.0.0.1:57123/api/session/ses_visual/prompt?directory=${encodeURIComponent('C:\\work\\demo')}`,
        body: {
          text: 'Look at [shot.png]',
          files: [{ uri: 'data:image/png;base64,AQIDBA==', name: 'shot.png' }],
        },
      });
    } finally {
      await rm(settings.dir, { recursive: true, force: true });
    }
  });

  test('reports local API failures and notes a session created before prompt failure', async () => {
    const settings = await tempSettings({ desktopLocalPort: 57123 });
    const starterWith = (respond: (url: string) => Response) => createOpenChamberAttachmentSessionStarter({
      settingsPath: settings.path,
      fetch: (async (input: RequestInfo | URL) => respond(String(input))) as typeof fetch,
    });
    try {
      const missing = createOpenChamberAttachmentSessionStarter({
        settingsPath: join(settings.dir, 'missing.json'),
        fetch: (async () => new Response('{}')) as unknown as typeof fetch,
      });
      await expect(missing(startPayload(), [])).rejects.toThrow(/desktop port/i);

      const createFailed = starterWith(() => new Response(JSON.stringify({ error: 'Project not found' }), { status: 404 }));
      await expect(createFailed(startPayload(), [])).rejects.toMatchObject({
        message: expect.stringMatching(/HTTP 404: Project not found/),
      });

      const promptFailed = starterWith((url) => {
        if (url.includes('/api/openchamber/sessions')) {
          return new Response(JSON.stringify({ sessionId: 'ses_partial', directory: 'C:/mock/partial' }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: 'payload too large' }), { status: 413 });
      });
      await expect(promptFailed(startPayload(), [])).rejects.toMatchObject({
        message: expect.stringMatching(/ses_partial.*prompt with attachments could not be sent.*HTTP 413: payload too large/),
      });
    } finally {
      await rm(settings.dir, { recursive: true, force: true });
    }
  });
});
