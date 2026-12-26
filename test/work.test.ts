import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  openChamberDataDir,
  openChamberSettingsPath,
  parseOpenChamberDesktopPort,
} from '../src/service/defaults.ts';
import { createOpenChamberWorkMarker, sessionWorkDoneBody } from '../src/service/work.ts';

type RecordedRequest = {
  method: string;
  url: string;
  body: unknown;
};

async function startApiServer(
  respond: (req: http.IncomingMessage, res: http.ServerResponse) => void = (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ metadata: { openchamber: { work: { state: 'done' } } } }));
  },
): Promise<{ port: number; requests: RecordedRequest[]; close: () => Promise<void> }> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      requests.push({
        method: req.method ?? '',
        url: req.url ?? '',
        body: text ? JSON.parse(text) : null,
      });
      respond(req, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test API did not bind.');
  return {
    port: address.port,
    requests,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function tempSettings(settings: Record<string, unknown> | string): Promise<{ dir: string; path: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'kanban-work-test-'));
  const path = join(dir, 'settings.json');
  await writeFile(path, typeof settings === 'string' ? settings : JSON.stringify(settings), 'utf8');
  return { dir, path };
}

describe('OpenChamber desktop port parsing', () => {
  test('reads a valid desktopLocalPort and rejects invalid values', () => {
    expect(parseOpenChamberDesktopPort(JSON.stringify({ desktopLocalPort: 57123 }))).toBe(57123);
    for (const bad of [
      {},
      { desktopLocalPort: '57123' },
      { desktopLocalPort: 0 },
      { desktopLocalPort: 65536 },
      { desktopLocalPort: 1.5 },
      { desktopLocalPort: -1 },
      { desktopLocalPort: null },
      'null',
      '[]',
      '{bad json',
    ]) {
      const text = typeof bad === 'string' ? bad : JSON.stringify(bad);
      expect(parseOpenChamberDesktopPort(text)).toBeNull();
    }
  });

  test('OpenChamber data dir honors OPENCHAMBER_DATA_DIR', () => {
    expect(openChamberSettingsPath({ OPENCHAMBER_DATA_DIR: 'C:/custom/oc' })).toBe(join('C:/custom/oc', 'settings.json'));
    expect(openChamberDataDir({ OPENCHAMBER_DATA_DIR: '  ' }).endsWith(join('.config', 'openchamber'))).toBe(true);
  });
});

describe('OpenChamber work marker', () => {
  test('posts the Mark done metadata patch to the local session metadata route', async () => {
    const api = await startApiServer();
    const settings = await tempSettings({ desktopLocalPort: api.port });
    try {
      const marker = createOpenChamberWorkMarker({ settingsPath: settings.path });
      expect(sessionWorkDoneBody(1234)).toEqual({
        patch: { openchamber: { work: { state: 'done', doneAt: 1234, suggestDoneAt: null } } },
      });

      await marker({ sessionId: 'ses_abc', directory: 'C:/mock/project', doneAt: 1234 });
      expect(api.requests).toEqual([
        {
          method: 'POST',
          url: '/api/openchamber/sessions/ses_abc/metadata',
          body: {
            patch: { openchamber: { work: { state: 'done', doneAt: 1234, suggestDoneAt: null } } },
            directory: 'C:/mock/project',
          },
        },
      ]);

      await marker({ sessionId: 'ses/a b', directory: null, doneAt: 99 });
      expect(api.requests[1]).toEqual({
        method: 'POST',
        url: '/api/openchamber/sessions/ses%2Fa%20b/metadata',
        body: {
          patch: { openchamber: { work: { state: 'done', doneAt: 99, suggestDoneAt: null } } },
        },
      });
    } finally {
      await api.close();
      await rm(settings.dir, { recursive: true, force: true });
    }
  });

  test('fails clearly when settings have no desktop port or the API refuses the write', async () => {
    const missing = await tempSettings({});
    try {
      const marker = createOpenChamberWorkMarker({ settingsPath: missing.path });
      await expect(marker({ sessionId: 'ses_abc', directory: null, doneAt: 1 })).rejects.toThrow(/desktop port/i);
    } finally {
      await rm(missing.dir, { recursive: true, force: true });
    }

    const api = await startApiServer((_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'UI authentication required', locked: true }));
    });
    const settings = await tempSettings({ desktopLocalPort: api.port });
    try {
      const marker = createOpenChamberWorkMarker({ settingsPath: settings.path });
      await expect(marker({ sessionId: 'ses_abc', directory: null, doneAt: 1 })).rejects.toThrow(/HTTP 401/);
    } finally {
      await api.close();
      await rm(settings.dir, { recursive: true, force: true });
    }
  });
});
