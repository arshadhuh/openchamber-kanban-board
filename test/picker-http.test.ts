import { afterEach, describe, expect, test } from 'bun:test';
import http from 'node:http';

import type { KanbanService } from '../src/service/app.ts';
import { createHttpServer } from '../src/service/http.ts';
import { ProjectPickerManager, type FolderPickResult } from '../src/service/project-picker.ts';

const TOKEN = 'test-token';
const fakeService = { store: { storageError: null } } as unknown as KanbanService;
const servers: http.Server[] = [];

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function startServer(picker: ProjectPickerManager): Promise<string> {
  const server = createHttpServer({ service: fakeService, token: TOKEN, picker, log: () => undefined });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address.');
  return `http://127.0.0.1:${address.port}`;
}

async function call(
  base: string,
  method: string,
  path: string,
  authorized = true,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(authorized ? { Authorization: `Bearer ${TOKEN}` } : {}),
      ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(method !== 'GET' ? { body: '{}' } : {}),
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) as Record<string, unknown> : {} };
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe('folder picker HTTP routes', () => {
  test('starts one pick, long-polls the picked folder, and removes the finished job', async () => {
    const pending = deferred<FolderPickResult>();
    const picker = new ProjectPickerManager({ pickFolder: () => pending.promise, pollWaitMs: 1000 });
    const base = await startServer(picker);

    const denied = await call(base, 'POST', '/projects/pick', false);
    expect(denied.status).toBe(401);

    const method = await call(base, 'GET', '/projects/pick');
    expect(method.status).toBe(405);

    const started = await call(base, 'POST', '/projects/pick');
    expect(started.status).toBe(202);
    expect(started.json.ok).toBe(true);
    const pickId = String(started.json.pickId);
    expect(pickId.startsWith('pick_')).toBe(true);

    const busy = await call(base, 'POST', '/projects/pick');
    expect(busy.status).toBe(409);
    expect(busy.json.code).toBe('PICKER_IN_FLIGHT');

    const polling = call(base, 'GET', `/projects/pick/${encodeURIComponent(pickId)}`);
    setTimeout(() => pending.resolve({ status: 'picked', path: 'C:\\Projects\\New App' }), 25);
    const polled = await polling;
    expect(polled.status).toBe(200);
    expect(polled.json).toEqual({ ok: true, status: 'picked', path: 'C:\\Projects\\New App' });

    const missing = await call(base, 'GET', `/projects/pick/${encodeURIComponent(pickId)}`);
    expect(missing.status).toBe(404);
    expect(missing.json.code).toBe('NOT_FOUND');
  });

  test('reports cancelled picks and picker failures', async () => {
    const cancelled = new ProjectPickerManager({
      pickFolder: async () => ({ status: 'cancelled' }),
      pollWaitMs: 100,
    });
    const cancelledBase = await startServer(cancelled);
    const started = await call(cancelledBase, 'POST', '/projects/pick');
    expect(started.status).toBe(202);
    const polled = await call(cancelledBase, 'GET', `/projects/pick/${encodeURIComponent(String(started.json.pickId))}`);
    expect(polled.status).toBe(200);
    expect(polled.json).toEqual({ ok: true, status: 'cancelled' });

    const failing = new ProjectPickerManager({
      pickFolder: async () => {
        throw new Error('No display available');
      },
      pollWaitMs: 100,
    });
    const failingBase = await startServer(failing);
    const failedStart = await call(failingBase, 'POST', '/projects/pick');
    expect(failedStart.status).toBe(202);
    const failedPoll = await call(failingBase, 'GET', `/projects/pick/${encodeURIComponent(String(failedStart.json.pickId))}`);
    expect(failedPoll.status).toBe(502);
    expect(failedPoll.json).toEqual({
      ok: false,
      code: 'PROJECT_PICK_FAILED',
      error: 'No display available',
    });
  });
});
