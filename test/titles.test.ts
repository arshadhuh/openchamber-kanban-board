import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createOpenChamberSessionRenamer } from '../src/service/titles.ts';

type RecordedRequest = {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: unknown;
};

async function startApiServer(
  respond: (req: http.IncomingMessage, res: http.ServerResponse) => void = (_req, res) => {
    res.writeHead(204);
    res.end();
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
        headers: req.headers,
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

async function tempSettings(settings: Record<string, unknown>): Promise<{ dir: string; path: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'kanban-titles-test-'));
  const path = join(dir, 'settings.json');
  await writeFile(path, JSON.stringify(settings), 'utf8');
  return { dir, path };
}

describe('OpenChamber session title renamer', () => {
  test('patches the session title with the encoded directory header', async () => {
    const api = await startApiServer();
    const settings = await tempSettings({ desktopLocalPort: api.port });
    try {
      const rename = createOpenChamberSessionRenamer({ settingsPath: settings.path });
      await rename({
        sessionId: 'ses/a b',
        directory: 'C:\\Users\\Admin\\Desktop\\Projects\\demo',
        title: 'New session title',
      });
      await rename({ sessionId: 'ses_plain', directory: null, title: 'Plain title' });

      expect(api.requests).toHaveLength(2);
      expect(api.requests[0]).toEqual({
        method: 'PATCH',
        url: '/api/session/ses%2Fa%20b',
        headers: expect.objectContaining({
          'content-type': 'application/json',
          'x-opencode-directory': encodeURIComponent('C:\\Users\\Admin\\Desktop\\Projects\\demo'),
        }),
        body: { title: 'New session title' },
      });
      expect(api.requests[1]).toEqual({
        method: 'PATCH',
        url: '/api/session/ses_plain',
        headers: expect.not.objectContaining({ 'x-opencode-directory': expect.anything() }),
        body: { title: 'Plain title' },
      });
    } finally {
      await api.close();
      await rm(settings.dir, { recursive: true, force: true });
    }
  });

  test('fails clearly when settings have no desktop port or the API refuses the rename', async () => {
    const missing = await tempSettings({});
    try {
      const rename = createOpenChamberSessionRenamer({ settingsPath: missing.path });
      await expect(rename({ sessionId: 'ses_abc', directory: null, title: 'Title' })).rejects.toThrow(/desktop port/i);
    } finally {
      await rm(missing.dir, { recursive: true, force: true });
    }

    const api = await startApiServer((_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'UI authentication required' }));
    });
    const settings = await tempSettings({ desktopLocalPort: api.port });
    try {
      const rename = createOpenChamberSessionRenamer({ settingsPath: settings.path });
      await expect(rename({ sessionId: 'ses_abc', directory: null, title: 'Title' })).rejects.toThrow(/HTTP 401/);
    } finally {
      await api.close();
      await rm(settings.dir, { recursive: true, force: true });
    }
  });
});
