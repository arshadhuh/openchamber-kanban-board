// End-to-end smoke test against the built service/main.js on loopback.
// A mock OpenChamber host implements the callback calls the service makes:
// sessions.start, sessions.status, marks.set and panels.emit.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { join, resolve } from 'node:path';
import type { Duplex } from 'node:stream';

import { CHATS_SCOPE_ID } from '../src/shared/domain.ts';

const ROOT = resolve(import.meta.dir, '..');
const TEMP_ROOT = process.env.KANBAN_SMOKE_TMP || join(process.env.TEMP || process.env.TMP || '/tmp', 'opencode');
const VERBOSE = process.env.KANBAN_SMOKE_VERBOSE === '1';
const NODE_BIN = process.env.NODE_BIN || 'node';

const sleep = (ms: number): Promise<void> => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function hostError(message: string, code = 'HOST_ERROR', status = 500): Error & { code: string; status: number } {
  return Object.assign(new Error(message), { code, status });
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((res, rej) => {
    server.once('error', rej);
    server.listen(0, '127.0.0.1', () => res());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not get a loopback port.');
  const port = address.port;
  await new Promise<void>((res) => server.close(() => res()));
  return port;
}

async function readRequest(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolveRead, rejectRead) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolveRead(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rejectRead);
  });
}

function wsAcceptKey(key: string): string {
  return createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
}

function wsFrame(text: string, opcode = 0x1): Buffer {
  const payload = Buffer.from(text, 'utf8');
  let header: Buffer;
  if (payload.length < 126) {
    header = Buffer.from([0x80 | opcode, payload.length]);
  } else if (payload.length <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  return Buffer.concat([header, payload]);
}

function parseWsFrames(buffer: Buffer): { frames: Array<{ opcode: number; payload: Buffer }>; rest: Buffer } {
  const frames: Array<{ opcode: number; payload: Buffer }> = [];
  let offset = 0;
  while (buffer.length - offset >= 2) {
    const first = buffer[offset]!;
    const second = buffer[offset + 1]!;
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let cursor = offset + 2;
    if (length === 126) {
      if (buffer.length - cursor < 2) break;
      length = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (length === 127) {
      if (buffer.length - cursor < 8) break;
      const big = buffer.readBigUInt64BE(cursor);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Mock WebSocket frame too large.');
      length = Number(big);
      cursor += 8;
    }
    let mask: Buffer | null = null;
    if (masked) {
      if (buffer.length - cursor < 4) break;
      mask = buffer.subarray(cursor, cursor + 4);
      cursor += 4;
    }
    if (buffer.length - cursor < length) break;
    const payload = Buffer.from(buffer.subarray(cursor, cursor + length));
    if (mask) {
      for (let index = 0; index < payload.length; index += 1) {
        payload[index] = payload[index]! ^ mask[index % 4]!;
      }
    }
    frames.push({ opcode, payload });
    offset = cursor + length;
  }
  return { frames, rest: buffer.subarray(offset) };
}

type WireMark = { icon: string; tone: string; text: string } | null;
type WireTarget = { sessionId?: string };
type StartInput = { projectId?: string; title?: string; prompt?: string; model?: string; agent?: string };

function createMockHost(
  token: string,
  onSessionStarted?: (input: StartInput, result: { sessionId: string; directory?: string | null }) => void,
) {
  let onStart: (input: StartInput) => Promise<{ sessionId: string; directory?: string | null }> = async () => {
    throw new Error('Mock host: no start handler configured.');
  };
  let onStatus: (sessionId: string) => Promise<{ status: string }> = async () => ({ status: 'idle' });
  let onMark: (target: WireTarget, mark: WireMark) => Promise<void> = async () => undefined;

  const state = {
    starts: [] as StartInput[],
    statusCalls: [] as string[],
    markCalls: [] as Array<{ target: WireTarget; mark: WireMark }>,
    marks: new Map<string, WireMark>(),
    emits: [] as Array<{ topic: string; data: unknown }>,
  };

  const server = http.createServer((req, res) => {
    void (async () => {
      const reply = (status: number, body: unknown): void => {
        if (res.destroyed || res.writableEnded || res.headersSent) return;
        const text = JSON.stringify(body);
        res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
        res.end(text);
      };
      if (req.method !== 'POST' || req.url !== '/service/call') {
        reply(404, { error: { code: 'NOT_FOUND', message: 'Not a host callback.' } });
        return;
      }
      if (req.headers.authorization !== `Bearer ${token}`) {
        reply(401, { error: { code: 'UNAUTHORIZED', message: 'Bad callback token.' } });
        return;
      }
      const raw = await readRequest(req);
      let payload: { method: string; input: Record<string, unknown> };
      try {
        payload = JSON.parse(raw) as { method: string; input: Record<string, unknown> };
      } catch {
        reply(400, { error: { code: 'BAD_INPUT', message: 'Bad JSON.' } });
        return;
      }
      const { method, input } = payload;
      try {
        if (method === 'sessions.start') {
          const startInput = input as StartInput;
          state.starts.push(startInput);
          const result = await onStart(startInput);
          onSessionStarted?.(startInput, result);
          reply(200, { result: { sessionId: result.sessionId, directory: result.directory ?? null } });
          return;
        }
        if (method === 'sessions.status') {
          const sessionId = String(input.sessionId ?? '');
          state.statusCalls.push(sessionId);
          const result = await onStatus(sessionId);
          reply(200, { result: { status: result.status } });
          return;
        }
        if (method === 'marks.set') {
          const target = input.target as WireTarget;
          const mark = (input.mark ?? null) as WireMark;
          state.markCalls.push({ target, mark });
          await onMark(target, mark);
          const sessionId = String(target.sessionId ?? '');
          if (mark === null) state.marks.delete(sessionId);
          else state.marks.set(sessionId, mark);
          reply(200, { result: { saved: true } });
          return;
        }
        if (method === 'panels.emit') {
          state.emits.push({ topic: String(input.topic ?? ''), data: input.data });
          reply(200, { result: { delivered: true } });
          return;
        }
        reply(403, { error: { code: 'NOT_GRANTED', message: `Unexpected host call: ${method}` } });
      } catch (error) {
        const failure = error as { message?: string; code?: string; status?: number };
        reply(typeof failure.status === 'number' ? failure.status : 500, {
          error: {
            code: typeof failure.code === 'string' ? failure.code : 'HOST_ERROR',
            message: failure.message || String(error),
          },
        });
      }
    })().catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'MOCK_FAILURE', message: 'Mock host failed.' } }));
      }
    });
  });

  return {
    state,
    async listen(): Promise<string> {
      await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Mock host did not bind.');
      return `http://127.0.0.1:${address.port}`;
    },
    setStart(handler: (input: StartInput) => Promise<{ sessionId: string; directory?: string | null }>): void {
      onStart = handler;
    },
    setStatus(handler: (sessionId: string) => Promise<{ status: string }>): void {
      onStatus = handler;
    },
    setMark(handler: (target: WireTarget, mark: WireMark) => Promise<void>): void {
      onMark = handler;
    },
    async close(): Promise<void> {
      server.closeAllConnections?.();
      await new Promise<void>((res) => server.close(() => res()));
    },
  };
}

function createMockOpenChamberApi() {
  const state = {
    metadataCalls: [] as Array<{ sessionId: string; body: any }>,
    sessions: [] as any[],
    projects: [] as any[],
    dictationStreams: [] as Array<{
      dictationId: string;
      format: string;
      options: any;
      chunks: string[];
      finalSeq: number | null;
    }>,
    dictationError: null as Record<string, unknown> | null,
    dictationText: 'Add a dictated sentence',
    createdSessions: [] as Array<{ sessionId: string; body: any }>,
    promptCalls: [] as Array<{ sessionId: string; directory: string | null; body: any }>,
    renameCalls: [] as Array<{ sessionId: string; directory: string | null; body: any }>,
    renameError: null as string | null,
    renameStatus: 200,
    projectAddCalls: [] as Array<{ path: string }>,
    projectAddError: null as string | null,
    sessionCounter: 0,
    createError: null as string | null,
    createStatus: 200,
    promptError: null as string | null,
    promptStatus: 200,
  };
  const upgradeSockets = new Set<Duplex>();
  const server = http.createServer((req, res) => {
    void (async () => {
      const reply = (status: number, body: unknown): void => {
        if (res.destroyed || res.writableEnded || res.headersSent) return;
        const text = JSON.stringify(body);
        res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
        res.end(text);
      };
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/api/session') {
        reply(200, { data: state.sessions, cursor: {} });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/project') {
        reply(200, state.projects);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/model') {
        reply(200, {
          data: [
            {
              providerID: 'openrouter',
              modelID: 'deepseek/deepseek-v4.1-flash-1214',
              variants: [{ id: 'none' }, { id: 'low' }, { id: 'high' }, { id: 'max' }],
            },
            {
              providerID: 'opencode-go',
              id: 'deepseek-v4.1-flash',
              variants: { high: {}, max: {} },
            },
            {
              providerID: 'openrouter',
              id: 'plain-model',
              variants: [],
            },
          ],
        });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/model/default') {
        reply(200, {
          data: { providerID: 'openrouter', id: 'deepseek/deepseek-v4.1-flash-1214' },
        });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/openchamber/sessions') {
        let body: any;
        try {
          body = JSON.parse(await readRequest(req));
        } catch {
          reply(400, { error: 'Bad JSON.' });
          return;
        }
        if (state.createError) {
          reply(state.createStatus, { error: state.createError });
          return;
        }
        state.sessionCounter += 1;
        const sessionId = `ses_attach_${state.sessionCounter}`;
        const directory = `C:/mock/ses_attach_${state.sessionCounter}`;
        state.createdSessions.push({ sessionId, body });
        if (!state.sessions.some((session: any) => session.id === sessionId)) {
          state.sessions.push({
            id: sessionId,
            projectID: 'proj_mock',
            location: { directory },
            title: typeof body?.title === 'string' ? body.title : '',
            time: { created: Date.now(), updated: Date.now() },
            metadata: { openchamber: {} },
          });
        }
        reply(200, { sessionId, directory, model: { providerID: 'p', modelID: 'm' } });
        return;
      }
      const promptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(url.pathname);
      if (req.method === 'POST' && promptMatch) {
        let body: any;
        try {
          body = JSON.parse(await readRequest(req));
        } catch {
          reply(400, { error: 'Bad JSON.' });
          return;
        }
        const sessionId = decodeURIComponent(promptMatch[1] ?? '');
        state.promptCalls.push({ sessionId, directory: url.searchParams.get('directory'), body });
        if (state.promptError) {
          reply(state.promptStatus, { error: state.promptError });
          return;
        }
        reply(200, { data: { id: `msg_attach_${state.promptCalls.length}` } });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/openchamber/directory') {
        let body: any;
        try {
          body = JSON.parse(await readRequest(req));
        } catch {
          reply(400, { error: 'Bad JSON.' });
          return;
        }
        const requestedPath = typeof body?.path === 'string' ? body.path.trim() : '';
        state.projectAddCalls.push({ path: requestedPath });
        if (state.projectAddError) {
          reply(400, { error: state.projectAddError });
          return;
        }
        if (!requestedPath) {
          reply(400, { error: 'Path is required' });
          return;
        }
        const resolvedPath = requestedPath.replace(/\\/g, '/').replace(/\/+$/, '');
        const label = resolvedPath.split('/').filter(Boolean).pop() || resolvedPath;
        const id = `path_${Buffer.from(resolvedPath, 'utf8').toString('base64url')}`;
        reply(200, {
          success: true,
          restarted: false,
          path: resolvedPath,
          settings: {
            projects: [{ id, path: resolvedPath, label, addedAt: Date.now(), lastOpenedAt: Date.now() }],
          },
        });
        return;
      }
      const renameMatch = /^\/api\/session\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'PATCH' && renameMatch) {
        let body: any;
        try {
          body = JSON.parse(await readRequest(req));
        } catch {
          reply(400, { error: 'Bad JSON.' });
          return;
        }
        const sessionId = decodeURIComponent(renameMatch[1] ?? '');
        const rawDirectory = req.headers['x-opencode-directory'];
        let directory: string | null = null;
        if (typeof rawDirectory === 'string' && rawDirectory) {
          try {
            directory = decodeURIComponent(rawDirectory);
          } catch {
            directory = rawDirectory;
          }
        }
        state.renameCalls.push({ sessionId, directory, body });
        if (state.renameError) {
          reply(state.renameStatus, { error: state.renameError });
          return;
        }
        const session = state.sessions.find((entry: any) => entry.id === sessionId);
        if (session && typeof body?.title === 'string') session.title = body.title;
        res.writeHead(204);
        res.end();
        return;
      }
      const match = /^\/api\/openchamber\/sessions\/([^/]+)\/metadata$/.exec(url.pathname);
      if (req.method !== 'POST' || !match) {
        reply(404, { error: 'Route not found.' });
        return;
      }
      let body: any;
      try {
        body = JSON.parse(await readRequest(req));
      } catch {
        reply(400, { error: 'Bad JSON.' });
        return;
      }
      const sessionId = decodeURIComponent(match[1] ?? '');
      state.metadataCalls.push({ sessionId, body });
      reply(200, { metadata: body?.patch ?? {} });
    })().catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Mock OpenChamber failed.' }));
      }
    });
  });

  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/api/dictation/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    if (typeof key !== 'string') {
      socket.destroy();
      return;
    }
    upgradeSockets.add(socket);
    socket.on('close', () => upgradeSockets.delete(socket));
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${wsAcceptKey(key)}`,
      '',
      '',
    ].join('\r\n'));
    const send = (payload: unknown): void => {
      if (!socket.destroyed) socket.write(wsFrame(JSON.stringify(payload)));
    };
    send({ type: 'ready', opencodeVoice: true });
    let pending: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      let parsed: ReturnType<typeof parseWsFrames>;
      try {
        parsed = parseWsFrames(pending);
      } catch {
        socket.destroy();
        return;
      }
      pending = parsed.rest;
      for (const frame of parsed.frames) {
        if (frame.opcode === 0x8) {
          socket.end();
          return;
        }
        if (frame.opcode === 0x9) {
          socket.write(wsFrame(frame.payload.toString('utf8'), 0xa));
          continue;
        }
        if (frame.opcode !== 0x1) continue;
        let message: any;
        try {
          message = JSON.parse(frame.payload.toString('utf8'));
        } catch {
          continue;
        }
        if (!message || typeof message !== 'object') continue;
        if (message.type === 'start') {
          state.dictationStreams.push({
            dictationId: message.dictationId,
            format: message.format,
            options: message.options,
            chunks: [],
            finalSeq: null,
          });
          if (state.dictationError) {
            send({ type: 'error', dictationId: message.dictationId, ...state.dictationError });
          } else {
            send({ type: 'ack', dictationId: message.dictationId, ackSeq: -1 });
          }
          continue;
        }
        const stream = state.dictationStreams.find((entry) => entry.dictationId === message.dictationId);
        if (!stream) continue;
        if (message.type === 'chunk') {
          stream.chunks[Number(message.seq)] = String(message.audio ?? '');
          send({ type: 'ack', dictationId: message.dictationId, ackSeq: Number(message.seq) });
        } else if (message.type === 'finish') {
          stream.finalSeq = Number(message.finalSeq);
          send({ type: 'finish_accepted', dictationId: message.dictationId, timeoutMs: 5000 });
          send({ type: 'final', dictationId: message.dictationId, text: state.dictationText });
        }
      }
    });
    socket.on('error', () => socket.destroy());
  });

  return {
    state,
    async listen(): Promise<number> {
      await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Mock OpenChamber API did not bind.');
      return address.port;
    },
    async close(): Promise<void> {
      for (const socket of upgradeSockets) socket.destroy();
      upgradeSockets.clear();
      server.closeAllConnections?.();
      await new Promise<void>((res) => server.close(() => res()));
    },
  };
}

type ServiceProcess = {
  port: number;
  base: string;
  child: ChildProcess;
  stop: () => Promise<void>;
  logs: () => string;
};

async function startService(options: { dataDir: string; token: string; callbackUrl: string; openChamberDataDir: string }): Promise<ServiceProcess> {
  const port = await freePort();
  let stdout = '';
  let stderr = '';
  const child = spawn(NODE_BIN, [resolve(ROOT, 'service', 'main.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      OPENCHAMBER_SERVICE_PORT: String(port),
      OPENCHAMBER_SERVICE_TOKEN: options.token,
      OPENCHAMBER_SERVICE_DATA_DIR: options.dataDir,
      OPENCHAMBER_HOST_CALLBACK_URL: options.callbackUrl,
      OPENCHAMBER_DATA_DIR: options.openChamberDataDir,
      OPENCHAMBER_LOCALE: 'en',
      ELECTRON_RUN_AS_NODE: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout?.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    stdout += text;
    if (VERBOSE) process.stdout.write(`[service] ${text}`);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    stderr += text;
    if (VERBOSE) process.stderr.write(`[service:err] ${text}`);
  });
  const exited = new Promise<void>((res) => child.once('exit', () => res()));
  const base = `http://127.0.0.1:${port}`;

  let ready = false;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(`${base}/health`, { headers: { Authorization: `Bearer ${options.token}` } });
      if (response.status === 200) {
        ready = true;
        break;
      }
    } catch {
      // not listening yet
    }
    await sleep(50);
  }
  if (!ready) {
    child.kill();
    throw new Error(`Service did not become healthy. stdout=${stdout} stderr=${stderr}`);
  }

  return {
    port,
    base,
    child,
    logs: () => `stdout:\n${stdout}\nstderr:\n${stderr}`,
    async stop(): Promise<void> {
      if (child.exitCode !== null) return;
      child.kill();
      await Promise.race([exited, sleep(3000)]);
      if (child.exitCode === null) {
        child.kill('SIGKILL');
        await Promise.race([exited, sleep(1000)]);
      }
    },
  };
}

type JsonReply = { status: number; json: any; text: string };

async function request(
  service: ServiceProcess,
  token: string,
  method: string,
  path: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
  rawBody?: string,
): Promise<JsonReply> {
  const headers: Record<string, string> = { ...extraHeaders };
  if (!('Authorization' in headers)) headers.Authorization = `Bearer ${token}`;
  let payload: string | undefined;
  if (rawBody !== undefined) {
    payload = rawBody;
    headers['Content-Type'] = 'application/json';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(`${service.base}${path}`, { method, headers, body: payload });
  const text = await response.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, json, text };
}

async function waitFor<T>(label: string, check: () => T | undefined | false | null | Promise<T | undefined | false | null>, timeoutMs = 6000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${label}.`);
    await sleep(25);
  }
}

function eventBody(type: string, sessionId: string, extras: Record<string, unknown> = {}): Record<string, unknown> {
  const event: Record<string, unknown> = {
    id: `evt_${randomUUID()}`,
    type,
    at: Date.now(),
    session: { id: sessionId, parentId: null },
    project: { directory: 'C:/mock/project' },
    linked: [],
    ...extras,
  };
  if (type === 'question-asked' && !('question' in event)) event.question = { kind: 'form', id: 'frm_smoke' };
  if (type === 'permission-asked' && !('permission' in event)) event.permission = { requestId: 'perm_smoke' };
  return { v: 1, requestId: `req_${randomUUID()}`, event };
}

async function main(): Promise<void> {
  assert.ok(existsSync(resolve(ROOT, 'service', 'main.js')), 'Build first: service/main.js is missing.');
  const runId = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const baseTemp = join(TEMP_ROOT, `kanban-smoke-${runId}`);
  const dataDir = join(baseTemp, 'data');
  const badDataDir = join(baseTemp, 'bad-data');
  await mkdir(dataDir, { recursive: true });
  await mkdir(badDataDir, { recursive: true });

  const token = `smoke_${randomUUID()}`;
  const openChamberApi = createMockOpenChamberApi();
  const host = createMockHost(token, (input, result) => {
    if (!result.sessionId || openChamberApi.state.sessions.some((session: any) => session.id === result.sessionId)) return;
    const directory = typeof result.directory === 'string' && result.directory
      ? result.directory
      : `C:/mock/${result.sessionId}`;
    openChamberApi.state.sessions.push({
      id: result.sessionId,
      projectID: 'proj_mock',
      location: { directory },
      title: typeof input.title === 'string' ? input.title : '',
      agent: typeof input.agent === 'string' ? input.agent : 'build',
      time: { created: Date.now(), updated: Date.now() },
      // Like OpenChamber's guest sessions.start, mark board-started sessions
      // so sidebar auto-import does not treat them as untracked sidebar work.
      metadata: { openchamber: { startedByExtension: 'kanban-board' } },
    });
  });
  const callbackUrl = await host.listen();
  const openChamberPort = await openChamberApi.listen();
  const openChamberDataDir = join(baseTemp, 'openchamber');
  await mkdir(openChamberDataDir, { recursive: true });
  await writeFile(
    join(openChamberDataDir, 'settings.json'),
    JSON.stringify({
      desktopLocalPort: openChamberPort,
      dictationEnabled: true,
      sttProvider: 'local',
      sttLanguage: 'en',
      sttLocalModel: 'parakeet-tdt-0.6b-v2-int8',
      projects: [{ id: 'path_sidebar', path: 'C:/mock/sidebar', label: 'Sidebar' }],
    }),
    'utf8',
  );
  let service: ServiceProcess | null = null;
  const opened: ServiceProcess[] = [];

  const getState = async (): Promise<any> => {
    const reply = await request(service!, token, 'GET', '/state');
    assert.equal(reply.status, 200, `GET /state failed: ${reply.text}`);
    return reply.json.state;
  };
  const cardById = (state: any, id: string): any => state.cards.find((card: any) => card.id === id);
  const freshCard = async (id: string): Promise<any> => cardById(await getState(), id);
  const markCallsFor = (sessionId: string) => host.state.markCalls.filter((call) => call.target.sessionId === sessionId);
  const transition = (id: string, to: string, expectedRevision: number) =>
    request(service!, token, 'POST', `/cards/${id}/transition`, { to, expectedRevision });
  const patch = (id: string, expectedRevision: number, changes: Record<string, unknown>) =>
    request(service!, token, 'PATCH', `/cards/${id}`, { expectedRevision, ...changes });
  const create = (body: Record<string, unknown>) => request(service!, token, 'POST', '/cards', body);
  const event = (type: string, sessionId: string, extras: Record<string, unknown> = {}) =>
    request(service!, token, 'POST', '/session-events', eventBody(type, sessionId, extras));

  try {
    console.log('1. Auth, health, initial state, and route errors');
    service = await startService({ dataDir, token, callbackUrl, openChamberDataDir });
    opened.push(service);
    const noAuth = await request(service, token, 'GET', '/health', undefined, { Authorization: '' });
    assert.equal(noAuth.status, 401);
    const badToken = await request(service, token, 'GET', '/state', undefined, { Authorization: 'Bearer wrong' });
    assert.equal(badToken.status, 401);
    const health = await request(service, token, 'GET', '/health');
    assert.equal(health.status, 200);
    assert.deepEqual(health.json, { ok: true, storage: 'ok' });
    const initial = await request(service, token, 'GET', '/state');
    assert.equal(initial.status, 200);
    assert.equal(initial.json.state.schemaVersion, 1);
    assert.equal(initial.json.state.lastUsedProject, null);
    assert.deepEqual(initial.json.state.cards, []);
    assert.ok(
      initial.json.state.sidebarSyncSince === undefined || typeof initial.json.state.sidebarSyncSince === 'number',
      'sidebarSyncSince is either unset before the first sync or a timestamp',
    );
    assert.equal(initial.json.storageError, null);
    assert.equal(initial.json.modelCatalog.defaultModel, 'openrouter/deepseek/deepseek-v4.1-flash-1214');
    assert.deepEqual(initial.json.modelCatalog.variants['openrouter/deepseek/deepseek-v4.1-flash-1214'], [
      'none',
      'low',
      'high',
      'max',
    ]);
    assert.deepEqual(initial.json.modelCatalog.variants['opencode-go/deepseek-v4.1-flash'], ['high', 'max']);
    assert.deepEqual(initial.json.modelCatalog.variants['openrouter/plain-model'], []);
    assert.equal((await request(service, token, 'GET', '/cards')).status, 405);
    assert.equal((await request(service, token, 'GET', '/nope')).status, 404);
    assert.equal((await request(service, token, 'POST', '/cards', undefined, {}, '{bad json')).status, 400);
    assert.equal((await request(service, token, 'POST', '/cards', { title: 'x', project: { id: '', label: 'x' } })).status, 400);
    assert.equal((await request(service, token, 'POST', '/cards', { title: 'x', sneaky: true })).status, 400);

    console.log('2. Create, edit, project chips, prompt lock, and Ready <-> Draft');
    let reply = await create({ title: '', prompt: '', project: { id: CHATS_SCOPE_ID, label: 'Chats' } });
    assert.equal(reply.status, 201, reply.text);
    const cardA = reply.json.card;
    assert.equal(cardA.column, 'draft');
    assert.equal(cardA.title, '');
    assert.equal(cardA.prompt, '');
    assert.equal(cardA.project.id, CHATS_SCOPE_ID);
    assert.equal(cardA.model, null);
    assert.equal(cardA.agent, null);
    assert.equal(cardA.revision, 1);
    const persistedAfterCreate = JSON.parse(await readFile(join(dataDir, 'state.json'), 'utf8'));
    assert.equal(persistedAfterCreate.schemaVersion, 1);
    assert.equal(persistedAfterCreate.cards.length, 1);
    assert.equal(persistedAfterCreate.lastUsedProject.id, CHATS_SCOPE_ID);
    assert.deepEqual((await readdir(dataDir)).filter((name) => name.endsWith('.tmp')), []);

    // Incomplete Draft cannot move to Ready.
    assert.equal((await transition(cardA.id, 'ready', 1)).status, 400);
    assert.equal((await freshCard(cardA.id)).column, 'draft');
    reply = await patch(cardA.id, 1, { title: '  Card A  ' });
    assert.equal(reply.status, 200);
    assert.equal(reply.json.card.title, 'Card A');
    assert.equal(reply.json.card.revision, 2);
    assert.equal((await patch(cardA.id, 1, { title: 'Stale' })).status, 409);
    reply = await patch(cardA.id, 2, { prompt: 'Prompt A' });
    assert.equal(reply.json.card.revision, 3);

    // Last-used project persistence and newest-first ordering.
    reply = await create({ title: 'Card B', prompt: 'Prompt B', project: { id: 'path_demo', label: 'Demo' } });
    assert.equal(reply.status, 201);
    const cardB = reply.json.card;
    reply = await create({ title: 'Card Uses Last Project', prompt: 'Prompt C' });
    const cardC = reply.json.card;
    assert.equal(cardC.project.id, 'path_demo');
    let state = await getState();
    assert.deepEqual(state.cards.slice(0, 3).map((card: any) => card.id), [cardC.id, cardB.id, cardA.id]);
    assert.equal(state.lastUsedProject.id, 'path_demo');
    // Delete the extra card (no revision required).
    assert.equal((await request(service, token, 'DELETE', `/cards/${cardC.id}`)).status, 200);
    assert.equal(await freshCard(cardC.id), undefined);
    // Mismatched optional revision is rejected.
    assert.equal((await request(service, token, 'DELETE', `/cards/${cardA.id}`, { expectedRevision: 99 })).status, 409);
    assert.ok(await freshCard(cardA.id));

    // Draft -> Ready locks prompt; Ready -> Draft unlocks it.
    reply = await transition(cardA.id, 'ready', 3);
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.card.column, 'ready');
    assert.equal(reply.json.card.revision, 4);
    assert.equal((await patch(cardA.id, 4, { prompt: 'Locked?' })).json.code, 'CARD_LOCKED');
    reply = await patch(cardA.id, 4, { title: 'Card A ready' });
    assert.equal(reply.status, 200);
    assert.equal(reply.json.card.revision, 5);
    assert.equal(reply.json.card.title, 'Card A ready');
    reply = await transition(cardA.id, 'draft', 5);
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.card.column, 'draft');
    reply = await patch(cardA.id, 6, { prompt: 'Prompt A v2' });
    assert.equal(reply.status, 200);
    reply = await transition(cardA.id, 'ready', 7);
    assert.equal(reply.status, 200, reply.text);
    reply = await patch(cardA.id, 8, {
      model: { providerID: 'opencode-go', modelID: 'deepseek-v4.1-flash' },
      agent: 'build',
    });
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.card.revision, 9);
    assert.equal(reply.json.card.model.providerID, 'opencode-go');
    assert.equal(reply.json.card.agent, 'build');

    // Card B's Ready revision is 2.
    reply = await transition(cardB.id, 'ready', 1);
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.card.revision, 2);

    console.log('3. Start in flight: 202 reply, persisted attempt, duplicate guards, then link');
    let releaseB = deferred<{ sessionId: string; directory: string }>();
    host.setStart((input) => {
      if (input.title === 'Card B') return releaseB.promise;
      throw hostError(`Unexpected start for ${input.title}`);
    });
    const startsBeforeB = host.state.starts.length;
    const startBAt = Date.now();
    reply = await request(service, token, 'POST', `/cards/${cardB.id}/start`, { expectedRevision: 2 });
    assert.equal(reply.status, 202, reply.text);
    assert.ok(Date.now() - startBAt < 5000, '202 reply should not wait for the held host start');
    assert.equal(reply.json.card.column, 'in-progress');
    assert.equal(reply.json.card.startAttempt.state, 'starting');
    assert.equal(reply.json.attemptId, reply.json.card.startAttempt.id);
    assert.equal(reply.json.card.model, null);
    const startingB = reply.json.card;
    await waitFor('host received Card B start', () => host.state.starts.length === startsBeforeB + 1);
    const callB = host.state.starts[host.state.starts.length - 1]!;
    assert.deepEqual(callB, { projectId: 'path_demo', title: 'Card B', prompt: 'Prompt B' });
    assert.equal('model' in callB, false);
    assert.equal('agent' in callB, false);
    assert.equal((await freshCard(cardB.id)).startAttempt.state, 'starting');

    // Duplicate start / retry / return and locked edits while the attempt is in flight.
    assert.equal((await request(service, token, 'POST', `/cards/${cardB.id}/start`, { expectedRevision: startingB.revision })).json.code, 'START_IN_FLIGHT');
    assert.equal((await request(service, token, 'POST', `/cards/${cardB.id}/start`, { expectedRevision: 1 })).json.code, 'START_IN_FLIGHT');
    assert.equal((await request(service, token, 'POST', `/cards/${cardB.id}/retry-start`, { expectedRevision: startingB.revision })).json.code, 'START_IN_FLIGHT');
    assert.equal((await request(service, token, 'POST', `/cards/${cardB.id}/return-to-ready`, { expectedRevision: startingB.revision })).json.code, 'START_IN_FLIGHT');
    assert.equal((await transition(cardB.id, 'draft', startingB.revision)).json.code, 'INVALID_TRANSITION');
    assert.equal((await transition(cardB.id, 'done', startingB.revision)).json.code, 'INVALID_TRANSITION');
    for (const changes of [
      { prompt: 'change prompt' },
      { project: { id: 'path_other', label: 'Other' } },
      { model: { providerID: 'p', modelID: 'm' } },
      { agent: 'build' },
    ]) {
      assert.equal((await patch(cardB.id, startingB.revision, changes)).json.code, 'CARD_LOCKED');
    }
    reply = await patch(cardB.id, startingB.revision, { title: 'Card B renamed' });
    assert.equal(reply.status, 200, reply.text);
    await sleep(120);
    assert.equal(host.state.starts.length, startsBeforeB + 1, 'No second start call may be sent');

    releaseB.resolve({ sessionId: 'ses_B', directory: 'C:/mock/ses_B' });
    await waitFor('Card B linked', async () => {
      const card = await freshCard(cardB.id);
      return card?.linkedSessionId === 'ses_B' && card.startAttempt === null && card.column === 'in-progress';
    });
    const linkedB = await freshCard(cardB.id);
    assert.equal(linkedB.linkedDirectory, 'C:/mock/ses_B');
    assert.equal(linkedB.title, 'Card B renamed');
    assert.ok(linkedB.linkedAt);
    assert.equal(host.state.starts.length, startsBeforeB + 1);
    await waitFor('start-time title edit pushed to OpenChamber', () =>
      openChamberApi.state.renameCalls.some((call) => call.sessionId === 'ses_B' && call.body.title === 'Card B renamed'));
    assert.equal(
      openChamberApi.state.renameCalls.find((call) => call.sessionId === 'ses_B' && call.body.title === 'Card B renamed')?.directory,
      'C:/mock/ses_B',
    );
    assert.equal((await request(service, token, 'POST', `/cards/${cardB.id}/start`, { expectedRevision: linkedB.revision })).json.code, 'ALREADY_STARTED');
    assert.equal((await request(service, token, 'POST', `/cards/${cardB.id}/retry-start`, { expectedRevision: linkedB.revision })).json.code, 'ALREADY_STARTED');
    assert.equal((await request(service, token, 'POST', `/cards/${cardB.id}/return-to-ready`, { expectedRevision: linkedB.revision })).json.code, 'ALREADY_STARTED');
    assert.equal((await transition(cardB.id, 'draft', linkedB.revision)).json.code, 'INVALID_TRANSITION');
    assert.equal((await patch(cardB.id, linkedB.revision, { agent: 'build' })).json.code, 'CARD_LOCKED');
    assert.equal((await patch(cardB.id, linkedB.revision, { title: 'Card B' })).status, 200);
    await waitFor('linked card title edit pushed to OpenChamber', () =>
      openChamberApi.state.renameCalls.some((call) => call.sessionId === 'ses_B' && call.body.title === 'Card B'));

    console.log('4. Session events: review reasons, turn-started, sidebar marks, idempotence');
    assert.equal((await request(service, token, 'POST', '/session-events', undefined, {}, '{}')).status, 400);
    reply = await event('question-asked', 'ses_B');
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.json, { ok: true });
    await waitFor('Card B in Review · Needs input', async () => {
      const card = await freshCard(cardB.id);
      return card?.column === 'review' && card.reviewReason === 'needs-input';
    });
    await waitFor('Needs input mark set for ses_B', () => host.state.marks.get('ses_B')?.text === 'Needs input');
    assert.deepEqual(host.state.marks.get('ses_B'), { icon: 'question-line', tone: 'warning', text: 'Needs input' });
    assert.equal(markCallsFor('ses_B').length, 1);
    const reviewRevision = (await freshCard(cardB.id)).revision;
    reply = await event('permission-asked', 'ses_B');
    assert.deepEqual(reply.json, { ok: true });
    assert.equal((await freshCard(cardB.id)).revision, reviewRevision, 'Duplicate reason event must be idempotent');
    assert.equal(markCallsFor('ses_B').length, 1, 'Setting the same mark again must not happen');
    assert.deepEqual((await event('question-asked', 'ses_unknown')).json, { ok: true });
    assert.equal((await freshCard(cardB.id)).revision, reviewRevision);

    reply = await event('turn-finished', 'ses_B');
    assert.deepEqual(reply.json, { ok: true });
    await waitFor('Card B Review · Finished', async () => {
      const card = await freshCard(cardB.id);
      return card?.column === 'review' && card.reviewReason === 'finished';
    });
    await waitFor('mark cleared for ses_B', () => !host.state.marks.has('ses_B'));
    assert.equal(host.state.marks.has('ses_B'), false);

    await event('question-asked', 'ses_B');
    await waitFor('Card B needs input again', async () => (await freshCard(cardB.id)).reviewReason === 'needs-input' && host.state.marks.has('ses_B'));
    await event('turn-started', 'ses_B');
    await waitFor('turn-started returns Card B to In Progress', async () => {
      const card = await freshCard(cardB.id);
      return card?.column === 'in-progress' && card.reviewReason === null;
    });
    await waitFor('mark cleared after turn-started', () => !host.state.marks.has('ses_B'));
    const inProgressRevision = (await freshCard(cardB.id)).revision;
    await event('turn-started', 'ses_B');
    assert.equal((await freshCard(cardB.id)).revision, inProgressRevision, 'turn-started while In Progress is a no-op');

    await event('turn-failed', 'ses_B');
    await waitFor('Card B Review · Failed', async () => {
      const card = await freshCard(cardB.id);
      return card?.column === 'review' && card.reviewReason === 'failed';
    });
    assert.equal(host.state.marks.has('ses_B'), false);
    await event('permission-asked', 'ses_B');
    await waitFor('permission-asked updates Review reason to Needs input', async () => (await freshCard(cardB.id)).reviewReason === 'needs-input' && host.state.marks.has('ses_B'));
    await event('turn-started', 'ses_B');
    await waitFor('Card B In Progress before reconcile', async () => (await freshCard(cardB.id)).column === 'in-progress' && !host.state.marks.has('ses_B'));

    console.log('5. Reconcile: waiting, idle, busy, check failure notice');
    const statusMap = new Map<string, string>();
    let statusFailure: string | null = null;
    host.setStatus(async (sessionId) => {
      if (statusFailure === sessionId) throw hostError('Session service unavailable', 'HOST_UNAVAILABLE', 503);
      return { status: statusMap.get(sessionId) ?? 'idle' };
    });
    statusMap.set('ses_B', 'waiting');
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.ok, true);
    assert.equal(reply.json.checked, 1);
    assert.deepEqual(reply.json.errors, []);
    assert.equal(reply.json.notice, null);
    await waitFor('reconcile waiting -> Review · Needs input', async () => {
      const card = await freshCard(cardB.id);
      return card?.column === 'review' && card.reviewReason === 'needs-input';
    });
    await waitFor('reconcile waiting sets mark', () => host.state.marks.get('ses_B')?.text === 'Needs input');

    statusMap.set('ses_B', 'idle');
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    await waitFor('reconcile idle -> Review · Finished', async () => {
      const card = await freshCard(cardB.id);
      return card?.column === 'review' && card.reviewReason === 'finished';
    });
    await waitFor('reconcile idle clears mark', () => !host.state.marks.has('ses_B'));
    const finishedRevision = (await freshCard(cardB.id)).revision;
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal((await freshCard(cardB.id)).revision, finishedRevision, 'Review · Finished + idle stays put');

    statusMap.set('ses_B', 'busy');
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    await waitFor('reconcile busy -> In Progress', async () => {
      const card = await freshCard(cardB.id);
      return card?.column === 'in-progress' && card.reviewReason === null;
    });

    // A failed status check leaves the card untouched and returns a notice.
    statusFailure = 'ses_B';
    const beforeFailure = await freshCard(cardB.id);
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.errors.length, 1);
    assert.equal(reply.json.errors[0].cardId, cardB.id);
    assert.equal(reply.json.errors[0].sessionId, 'ses_B');
    assert.match(reply.json.errors[0].error, /Session service unavailable/);
    assert.match(reply.json.notice, /left unchanged/);
    const afterFailure = await freshCard(cardB.id);
    assert.equal(afterFailure.column, beforeFailure.column);
    assert.equal(afterFailure.reviewReason, beforeFailure.reviewReason);
    assert.equal(afterFailure.revision, beforeFailure.revision);
    statusFailure = null;
    statusMap.set('ses_B', 'idle');
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    await waitFor('clean reconcile after failure', async () => (await freshCard(cardB.id)).reviewReason === 'finished');

    console.log('6. Done finality, event ignoring, and Delete');
    let cardBState = await freshCard(cardB.id);
    reply = await transition(cardB.id, 'done', cardBState.revision);
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.card.column, 'done');
    assert.ok(reply.json.card.doneAt);
    assert.equal(reply.json.card.reviewReason, null);
    await waitFor('ses_B marked done in OpenChamber In work', () =>
      openChamberApi.state.metadataCalls.some((call) => call.sessionId === 'ses_B'));
    const doneWorkCall = openChamberApi.state.metadataCalls.find((call) => call.sessionId === 'ses_B')!;
    assert.equal(doneWorkCall.body.directory, 'C:/mock/ses_B');
    assert.equal(doneWorkCall.body.patch.openchamber.work.state, 'done');
    assert.equal(typeof doneWorkCall.body.patch.openchamber.work.doneAt, 'number');
    assert.equal(doneWorkCall.body.patch.openchamber.work.suggestDoneAt, null);
    cardBState = await freshCard(cardB.id);
    const doneRevision = cardBState.revision;
    for (const type of ['question-asked', 'permission-asked', 'turn-finished', 'turn-failed', 'turn-started']) {
      assert.deepEqual((await event(type, 'ses_B')).json, { ok: true });
    }
    assert.equal((await freshCard(cardB.id)).column, 'done');
    assert.equal((await freshCard(cardB.id)).revision, doneRevision);
    assert.equal(host.state.marks.has('ses_B'), false);
    for (const to of ['draft', 'ready', 'done']) {
      assert.equal((await transition(cardB.id, to, doneRevision)).json.code, 'INVALID_TRANSITION');
    }
    assert.equal((await patch(cardB.id, doneRevision, { title: 'Nope' })).json.code, 'CARD_LOCKED');
    const statusCallsBeforeDoneReconcile = host.state.statusCalls.length;
    const workCallsBeforeDoneReconcile = openChamberApi.state.metadataCalls.length;
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    assert.equal(host.state.statusCalls.length, statusCallsBeforeDoneReconcile, 'Done cards are never checked');
    assert.equal(reply.json.checked, 0);
    await sleep(100);
    assert.equal(
      openChamberApi.state.metadataCalls.length,
      workCallsBeforeDoneReconcile,
      'A Done card already marked in OpenChamber is not written again',
    );
    // Delete a Done card with a linked session; the session is not touched by the service.
    const startsBeforeDoneDelete = host.state.starts.length;
    reply = await request(service, token, 'DELETE', `/cards/${cardB.id}`);
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.deletedId, cardB.id);
    assert.equal(await freshCard(cardB.id), undefined);
    assert.equal(host.state.starts.length, startsBeforeDoneDelete);
    assert.equal((await request(service, token, 'DELETE', `/cards/${cardB.id}`)).status, 404);

    console.log('7. Start failure, Retry start warning flow, Return to Ready, and prompt unlock restriction');
    reply = await create({ title: 'Failing card', prompt: 'Prompt D', project: { id: 'path_demo', label: 'Demo' } });
    const cardD = reply.json.card;
    await transition(cardD.id, 'ready', 1);
    let startDCalls = 0;
    host.setStart(async (input) => {
      if (input.title === 'Failing card') {
        startDCalls += 1;
        throw hostError('Project not found: path_demo', 'PROJECT_NOT_FOUND', 404);
      }
      throw hostError(`Unexpected start for ${input.title}`);
    });
    const startsBeforeD = host.state.starts.length;
    reply = await request(service, token, 'POST', `/cards/${cardD.id}/start`, { expectedRevision: 2 });
    assert.equal(reply.status, 202, reply.text);
    await waitFor('Card D Start failed', async () => {
      const card = await freshCard(cardD.id);
      return card?.startAttempt?.state === 'failed';
    });
    let cardDState = await freshCard(cardD.id);
    assert.equal(cardDState.column, 'in-progress');
    assert.equal(cardDState.linkedSessionId, null);
    assert.equal(cardDState.startAttempt.error, 'Project not found: path_demo');
    assert.equal(host.state.starts.length, startsBeforeD + 1);
    assert.equal(host.state.starts.filter((input) => input.title === 'Failing card').length, 1);
    await sleep(200);
    assert.equal(host.state.starts.filter((input) => input.title === 'Failing card').length, 1, 'No automatic retry may run');
    assert.equal(host.state.marks.size, 0);
    // Failed card: start route is not a retry route.
    assert.equal((await request(service, token, 'POST', `/cards/${cardD.id}/start`, { expectedRevision: cardDState.revision })).json.code, 'INVALID_TRANSITION');
    assert.equal((await transition(cardD.id, 'draft', cardDState.revision)).json.code, 'INVALID_TRANSITION');
    assert.equal((await transition(cardD.id, 'done', cardDState.revision)).json.code, 'INVALID_TRANSITION');
    assert.equal((await patch(cardD.id, cardDState.revision, { prompt: 'Change' })).json.code, 'CARD_LOCKED');
    assert.equal((await patch(cardD.id, cardDState.revision, { agent: 'build' })).json.code, 'CARD_LOCKED');
    assert.equal((await request(service, token, 'POST', `/cards/${cardD.id}/return-to-ready`, { expectedRevision: cardDState.revision + 1 })).json.code, 'REVISION_CONFLICT');

    // Explicit Retry start creates one new attempt, which can fail again without auto-retrying.
    const releaseRetry = deferred<{ sessionId: string; directory: string }>();
    host.setStart((input) => {
      if (input.title === 'Failing card') {
        startDCalls += 1;
        if (startDCalls === 2) return releaseRetry.promise;
      }
      throw hostError(`Unexpected start for ${input.title}`);
    });
    reply = await request(service, token, 'POST', `/cards/${cardD.id}/retry-start`, { expectedRevision: cardDState.revision });
    assert.equal(reply.status, 202, reply.text);
    assert.equal(reply.json.card.startAttempt.state, 'starting');
    await waitFor('host received retry start', () => startDCalls === 2 && host.state.starts.filter((input) => input.title === 'Failing card').length === 2);
    const retryStarting = await freshCard(cardD.id);
    assert.equal((await request(service, token, 'POST', `/cards/${cardD.id}/retry-start`, { expectedRevision: retryStarting.revision })).json.code, 'START_IN_FLIGHT');
    releaseRetry.reject(hostError('Retry failed again', 'START_FAILED', 500));
    await waitFor('Card D retry failed', async () => {
      const card = await freshCard(cardD.id);
      return card?.startAttempt?.state === 'failed' && card.startAttempt.error === 'Retry failed again';
    });
    await sleep(150);
    assert.equal(host.state.starts.filter((input) => input.title === 'Failing card').length, 2, 'No automatic retry after the explicit retry fails');

    // Return to Ready clears the attempt; prompt stays locked until Draft.
    cardDState = await freshCard(cardD.id);
    reply = await request(service, token, 'POST', `/cards/${cardD.id}/return-to-ready`, { expectedRevision: cardDState.revision });
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.card.column, 'ready');
    assert.equal(reply.json.card.startAttempt, null);
    assert.equal(reply.json.card.startedAt, null);
    cardDState = await freshCard(cardD.id);
    assert.equal((await patch(cardD.id, cardDState.revision, { prompt: 'Still locked' })).json.code, 'CARD_LOCKED');
    reply = await patch(cardD.id, cardDState.revision, {
      model: { providerID: 'p', modelID: 'm' },
      agent: 'build',
      project: { id: 'path_fixed', label: 'Fixed' },
      title: 'Failing card updated',
    });
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.card.project.id, 'path_fixed');
    cardDState = await freshCard(cardD.id);
    reply = await transition(cardD.id, 'draft', cardDState.revision);
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.card.column, 'draft');
    cardDState = await freshCard(cardD.id);
    reply = await patch(cardD.id, cardDState.revision, { prompt: 'Prompt D unlocked' });
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.card.prompt, 'Prompt D unlocked');

    console.log('8. Delete clears the mark; overrides preserved on Ready; start override formatting');
    reply = await create({ title: 'Marked card', prompt: 'Prompt E', project: { id: 'path_demo', label: 'Demo' } });
    const cardE = reply.json.card;
    await transition(cardE.id, 'ready', 1);
    host.setStart(async (input) => {
      if (input.title === 'Marked card') return { sessionId: 'ses_E', directory: 'C:/mock/ses_E' };
      throw hostError(`Unexpected start for ${input.title}`);
    });
    reply = await request(service, token, 'POST', `/cards/${cardE.id}/start`, { expectedRevision: 2 });
    assert.equal(reply.status, 202, reply.text);
    await waitFor('Card E linked', async () => (await freshCard(cardE.id))?.linkedSessionId === 'ses_E');
    await event('question-asked', 'ses_E');
    await waitFor('Card E marked', async () => (await freshCard(cardE.id)).reviewReason === 'needs-input' && host.state.marks.get('ses_E')?.text === 'Needs input');
    const startsBeforeDeleteE = host.state.starts.length;
    reply = await request(service, token, 'DELETE', `/cards/${cardE.id}`);
    assert.equal(reply.status, 200, reply.text);
    await waitFor('mark cleared after deleting Card E', () => !host.state.marks.has('ses_E'));
    assert.equal(await freshCard(cardE.id), undefined);
    assert.equal(host.state.starts.length, startsBeforeDeleteE, 'Delete never touches the session');

    // Start Card A with overrides; host receives only the override fields plus project/title/prompt.
    reply = await request(service, token, 'POST', `/cards/${cardA.id}/start`, { expectedRevision: 9 });
    assert.equal(reply.status, 202, reply.text);
    await waitFor('Card A start call sent', () => host.state.starts.some((input) => input.title === 'Card A ready'));
    const callA = host.state.starts.find((input) => input.title === 'Card A ready')!;
    assert.deepEqual(callA, {
      projectId: CHATS_SCOPE_ID,
      title: 'Card A ready',
      prompt: 'Prompt A v2',
      model: 'opencode-go/deepseek-v4.1-flash',
      agent: 'build',
    });
    // The mock host's start handler rejects Card A; return it to Ready and keep it as a persisted Ready card.
    await waitFor('Card A failed start', async () => (await freshCard(cardA.id))?.startAttempt?.state === 'failed');
    let cardAState = await freshCard(cardA.id);
    reply = await request(service, token, 'POST', `/cards/${cardA.id}/return-to-ready`, { expectedRevision: cardAState.revision });
    assert.equal(reply.status, 200, reply.text);
    cardAState = await freshCard(cardA.id);
    assert.equal(cardAState.column, 'ready');
    assert.equal(cardAState.model.providerID, 'opencode-go');
    assert.equal(cardAState.agent, 'build');
    assert.equal(cardAState.prompt, 'Prompt A v2');

    // Clean up Card D.
    assert.equal((await request(service, token, 'DELETE', `/cards/${cardD.id}`)).status, 200);

    console.log('9. Restart persistence, interrupted starts, mark restore, and startup reconcile');
    const heldStart = deferred<{ sessionId: string; directory: string }>();
    // F: Review · Needs input, status waiting -> mark must be restored and stay.
    reply = await create({ title: 'Restart needs input', prompt: 'Prompt F', project: { id: 'path_demo', label: 'Demo' } });
    const cardF = reply.json.card;
    await transition(cardF.id, 'ready', 1);
    host.setStart(async (input) => {
      if (input.title === 'Restart needs input') return { sessionId: 'ses_F', directory: 'C:/mock/ses_F' };
      if (input.title === 'Restart in progress') return { sessionId: 'ses_I', directory: 'C:/mock/ses_I' };
      if (input.title === 'Restart interrupted') return heldStart.promise;
      throw hostError(`Unexpected start for ${input.title}`);
    });
    reply = await request(service, token, 'POST', `/cards/${cardF.id}/start`, { expectedRevision: 2 });
    assert.equal(reply.status, 202, reply.text);
    await waitFor('Card F linked', async () => (await freshCard(cardF.id))?.linkedSessionId === 'ses_F');
    await event('question-asked', 'ses_F');
    await waitFor('Card F marked', async () => (await freshCard(cardF.id)).reviewReason === 'needs-input' && host.state.marks.get('ses_F')?.text === 'Needs input');

    // I: plain In Progress, idle on startup reconcile -> Review · Finished.
    reply = await create({ title: 'Restart in progress', prompt: 'Prompt I', project: { id: 'path_demo', label: 'Demo' } });
    const cardI = reply.json.card;
    await transition(cardI.id, 'ready', 1);
    reply = await request(service, token, 'POST', `/cards/${cardI.id}/start`, { expectedRevision: 2 });
    assert.equal(reply.status, 202, reply.text);
    await waitFor('Card I linked', async () => (await freshCard(cardI.id))?.linkedSessionId === 'ses_I');

    // H: start stays in flight when the service stops -> interrupted after restart.
    reply = await create({ title: 'Restart interrupted', prompt: 'Prompt H', project: { id: 'path_demo', label: 'Demo' } });
    const cardH = reply.json.card;
    await transition(cardH.id, 'ready', 1);
    reply = await request(service, token, 'POST', `/cards/${cardH.id}/start`, { expectedRevision: 2 });
    assert.equal(reply.status, 202, reply.text);
    await waitFor('Card H start held by host', async () => (await freshCard(cardH.id))?.startAttempt?.state === 'starting' && host.state.starts.some((input) => input.title === 'Restart interrupted'));
    const startsForH = host.state.starts.filter((input) => input.title === 'Restart interrupted').length;
    assert.equal(startsForH, 1);

    const snapshotBeforeRestart = await getState();
    assert.equal(snapshotBeforeRestart.cards.length, 4);
    assert.equal(host.state.marks.get('ses_F')?.text, 'Needs input');

    statusMap.set('ses_F', 'waiting');
    statusMap.set('ses_I', 'idle');
    host.setStatus(async (sessionId) => {
      if (statusFailure === sessionId) throw hostError('Session service unavailable', 'HOST_UNAVAILABLE', 503);
      return { status: statusMap.get(sessionId) ?? 'idle' };
    });

    await service.stop();
    heldStart.reject(hostError('Service stopped', 'HOST_UNAVAILABLE', 503));
    await sleep(100);
    // Simulate the host dropping marks when the old service process died.
    host.state.marks.clear();
    const markCallsBeforeRestart = host.state.markCalls.length;
    service = await startService({ dataDir, token, callbackUrl, openChamberDataDir });
    opened.push(service);

    await waitFor('marks restored for ses_F after restart', () => host.state.marks.get('ses_F')?.text === 'Needs input' && host.state.markCalls.length > markCallsBeforeRestart);
    assert.deepEqual(host.state.marks.get('ses_F'), { icon: 'question-line', tone: 'warning', text: 'Needs input' });
    await waitFor('Card H shown as Start interrupted', async () => (await freshCard(cardH.id))?.startAttempt?.state === 'interrupted');
    await waitFor('startup reconcile moved Card I to Review · Finished', async () => {
      const card = await freshCard(cardI.id);
      return card?.column === 'review' && card.reviewReason === 'finished';
    });
    const stateAfterRestart = await getState();
    const restoredA = cardById(stateAfterRestart, cardA.id);
    const originalA = cardById(snapshotBeforeRestart, cardA.id);
    assert.deepEqual(restoredA, originalA, 'Ready card overrides survive restart unchanged');
    const interruptedH = cardById(stateAfterRestart, cardH.id);
    assert.equal(interruptedH.column, 'in-progress');
    assert.equal(interruptedH.linkedSessionId, null);
    assert.match(interruptedH.startAttempt.error, /stopped while this start was in progress/i);
    assert.equal(host.state.starts.filter((input) => input.title === 'Restart interrupted').length, startsForH, 'Interrupted start is never resumed automatically');
    const restoredF = cardById(stateAfterRestart, cardF.id);
    assert.equal(restoredF.column, 'review');
    assert.equal(restoredF.reviewReason, 'needs-input');
    await sleep(150);
    assert.equal(host.state.starts.filter((input) => input.title === 'Restart interrupted').length, startsForH);
    assert.equal(host.state.marks.get('ses_I'), undefined, 'Finished review cards do not keep a mark');

    // An interrupted card waits for the user: it can return to Ready explicitly.
    reply = await request(service, token, 'POST', `/cards/${cardH.id}/return-to-ready`, { expectedRevision: interruptedH.revision });
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.card.column, 'ready');
    assert.equal(reply.json.card.startAttempt, null);
    // Restored marks still clear on a new turn after restart.
    await event('turn-started', 'ses_F');
    await waitFor('Card F back In Progress after restart', async () => (await freshCard(cardF.id))?.column === 'in-progress');
    await waitFor('restored mark cleared on new turn', () => !host.state.marks.has('ses_F'));

    // Data directory holds one JSON file and no temp leftovers.
    const files = await readdir(dataDir);
    assert.deepEqual(files.filter((name) => name.endsWith('.tmp')), []);
    assert.ok(files.includes('state.json'));
    const stored = JSON.parse(await readFile(join(dataDir, 'state.json'), 'utf8'));
    assert.equal(stored.schemaVersion, 1);
    assert.equal(cardById(stored, cardA.id).title, 'Card A ready');

    console.log('10. Unreadable state file refuses writes and is never overwritten');
    const badFile = join(badDataDir, 'state.json');
    const badContents = '{ this is not valid json';
    await writeFile(badFile, badContents, 'utf8');
    const startsBeforeBad = host.state.starts.length;
    const badService = await startService({ dataDir: badDataDir, token, callbackUrl, openChamberDataDir });
    opened.push(badService);
    const badHealth = await request(badService, token, 'GET', '/health');
    assert.equal(badHealth.status, 200);
    assert.equal(badHealth.json.storage, 'error');
    const badState = await request(badService, token, 'GET', '/state');
    assert.equal(badState.status, 200);
    assert.match(badState.json.storageError, /could not be read/i);
    assert.deepEqual(badState.json.state.cards, []);
    const badCreate = await request(badService, token, 'POST', '/cards', { title: 'Should not save' });
    assert.equal(badCreate.status, 409);
    assert.equal(badCreate.json.code, 'STATE_UNREADABLE');
    const badReconcile = await request(badService, token, 'POST', '/reconcile');
    assert.equal(badReconcile.status, 409);
    assert.equal(badReconcile.json.code, 'STATE_UNREADABLE');
    const badEvent = await request(badService, token, 'POST', '/session-events', eventBody('turn-finished', 'ses_F'));
    assert.equal(badEvent.status, 200);
    assert.equal(badEvent.json.ok, false);
    assert.equal(await readFile(badFile, 'utf8'), badContents, 'The unreadable state file must not be overwritten');
    assert.equal(host.state.starts.length, startsBeforeBad);
    await badService.stop();

    // Unsupported schema version is also treated as unreadable.
    const badVersionDir = join(baseTemp, 'bad-version');
    await mkdir(badVersionDir, { recursive: true });
    const versionContents = JSON.stringify({ schemaVersion: 99, lastUsedProject: null, cards: [] });
    await writeFile(join(badVersionDir, 'state.json'), versionContents, 'utf8');
    const badVersionService = await startService({ dataDir: badVersionDir, token, callbackUrl, openChamberDataDir });
    opened.push(badVersionService);
    const badVersionState = await request(badVersionService, token, 'GET', '/state');
    assert.match(badVersionState.json.storageError, /version/i);
    assert.equal((await request(badVersionService, token, 'POST', '/cards', {})).status, 409);
    assert.equal(await readFile(join(badVersionDir, 'state.json'), 'utf8'), versionContents);
    await badVersionService.stop();

    console.log('11. Sidebar In work / done sync into board cards');
    const syncNow = Date.now();
    const sidebarSession = (id: string, overrides: Record<string, unknown> = {}) => ({
      id,
      projectID: 'proj_sidebar',
      location: { directory: 'C:/mock/sidebar' },
      title: `Session ${id}`,
      agent: 'build',
      time: { created: syncNow - 60_000, updated: syncNow },
      metadata: { openchamber: { work: { state: 'open', openedAt: syncNow - 5000, openedBy: 'auto' } } },
      ...overrides,
    });
    const upsertSidebarSession = (session: Record<string, any>) => {
      const index = openChamberApi.state.sessions.findIndex((entry: any) => entry.id === session.id);
      if (index >= 0) openChamberApi.state.sessions[index] = session;
      else openChamberApi.state.sessions.push(session);
    };
    openChamberApi.state.projects = [{ id: 'proj_sidebar', canonical: 'C:/mock/sidebar' }];
    openChamberApi.state.sessions = [
      sidebarSession('ses_F', {
        location: { directory: 'C:/mock/ses_F' },
        title: 'Restart needs input',
      }),
      sidebarSession('ses_I', {
        location: { directory: 'C:/mock/ses_I' },
        title: 'Restart in progress',
      }),
      sidebarSession('ses_sync_busy', {
        title: 'Sidebar busy',
        model: { providerID: 'p', id: 'model-x', variant: 'max' },
      }),
      sidebarSession('ses_sync_idle', { title: 'Sidebar idle', agent: 'plan' }),
      sidebarSession('ses_sync_done', {
        title: 'Sidebar done',
        metadata: { openchamber: { work: { state: 'done', doneAt: syncNow - 1000 } } },
      }),
      sidebarSession('ses_sync_archived', {
        title: 'Archived open',
        time: { created: syncNow - 5000, updated: syncNow, archived: syncNow - 500 },
      }),
      sidebarSession('ses_sync_chat', {
        title: 'Chat open',
        projectID: 'proj_chat',
        location: { directory: join(openChamberDataDir, 'chats', '2026-12-26', 'session-x') },
      }),
      sidebarSession('ses_sync_child', {
        title: 'Child open',
        metadata: { openchamber: { kind: 'operator-child', parentID: 'ses_sync_busy', work: { state: 'open' } } },
      }),
      sidebarSession('ses_sync_pinned', {
        title: 'Pinned open',
        metadata: { openchamber: { pinned: { at: syncNow }, work: { state: 'open' } } },
      }),
      sidebarSession('ses_sync_none', {
        title: 'No work',
        metadata: { openchamber: {} },
      }),
    ];
    statusMap.set('ses_sync_busy', 'busy');
    statusMap.set('ses_sync_idle', 'idle');
    statusMap.set('ses_sync_done', 'idle');
    const metadataCallsBeforeSync = openChamberApi.state.metadataCalls.length;
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    const cardBySession = (current: any, sessionId: string) =>
      current.cards.find((card: any) => card.linkedSessionId === sessionId);
    await waitFor('sidebar sessions imported as cards', async () => {
      const current = await getState();
      return Boolean(cardBySession(current, 'ses_sync_busy') && cardBySession(current, 'ses_sync_done'));
    });
    let syncedState = await getState();
    const busyCard = cardBySession(syncedState, 'ses_sync_busy');
    assert.equal(busyCard.column, 'in-progress');
    assert.equal(busyCard.imported, true);
    assert.equal(busyCard.prompt, '');
    assert.equal(busyCard.title, 'Sidebar busy');
    assert.deepEqual(busyCard.project, { id: 'path_sidebar', label: 'Sidebar' });
    assert.deepEqual(busyCard.model, { providerID: 'p', modelID: 'model-x' });
    assert.equal(busyCard.variant, 'max');
    assert.equal(busyCard.agent, 'build');
    assert.equal(busyCard.linkedDirectory, 'C:/mock/sidebar');
    const idleCard = cardBySession(syncedState, 'ses_sync_idle');
    assert.equal(idleCard.column, 'review');
    assert.equal(idleCard.reviewReason, 'finished');
    assert.equal(idleCard.agent, 'plan');
    const sidebarDoneCard = cardBySession(syncedState, 'ses_sync_done');
    assert.equal(sidebarDoneCard.column, 'done');
    assert.equal(sidebarDoneCard.imported, true);
    assert.equal(sidebarDoneCard.doneAt, syncNow - 1000);
    for (const excluded of ['ses_sync_archived', 'ses_sync_chat', 'ses_sync_child', 'ses_sync_pinned', 'ses_sync_none']) {
      assert.equal(cardBySession(syncedState, excluded), undefined, `${excluded} must not be imported`);
    }
    assert.equal(
      openChamberApi.state.metadataCalls.length,
      metadataCallsBeforeSync,
      'Sessions already marked done in the sidebar are not written again',
    );

    // A new sidebar session (for example a new Chats session) appears on the
    // board automatically, including live from its first turn event, before
    // OpenChamber marks anything In work.
    const liveSidebarSession = sidebarSession('ses_sidebar_live', {
      title: 'Sidebar live chat',
      projectID: 'proj_chat_live',
      location: { directory: join(openChamberDataDir, 'chats', '2026-12-27', 'session-live') },
      time: { created: Date.now(), updated: Date.now() },
      metadata: { openchamber: {} },
    });
    upsertSidebarSession(liveSidebarSession);
    statusMap.set('ses_sidebar_live', 'busy');
    reply = await event('turn-started', 'ses_sidebar_live');
    assert.deepEqual(reply.json, { ok: true });
    await waitFor('new sidebar session imported live from turn-started', async () =>
      Boolean(cardBySession(await getState(), 'ses_sidebar_live')));
    const liveSidebarCard = cardBySession(await getState(), 'ses_sidebar_live');
    assert.equal(liveSidebarCard.column, 'in-progress');
    assert.equal(liveSidebarCard.reviewReason, null);
    assert.equal(liveSidebarCard.imported, true);
    assert.equal(liveSidebarCard.prompt, '');
    assert.equal(liveSidebarCard.title, 'Sidebar live chat');
    assert.deepEqual(liveSidebarCard.project, { id: CHATS_SCOPE_ID, label: 'Chats' });

    // Once the prompt has been answered (idle), the card moves to Review · Finished.
    statusMap.set('ses_sidebar_live', 'idle');
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    await waitFor('new sidebar session idle lands in Review · Finished', async () => {
      const card = cardBySession(await getState(), 'ses_sidebar_live');
      return card?.column === 'review' && card.reviewReason === 'finished';
    });

    // Archiving the sidebar session removes its auto-imported card.
    upsertSidebarSession({
      ...liveSidebarSession,
      time: { ...liveSidebarSession.time, archived: Date.now() + 1 },
    });
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    await waitFor('archived new sidebar session card removed', async () =>
      cardBySession(await getState(), 'ses_sidebar_live') === undefined);

    // A session title changed in OpenChamber (including Rename with AI) updates the linked card.
    openChamberApi.state.sessions.find((session) => session.id === 'ses_sync_idle')!.title = 'AI renamed idle';
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    await waitFor('session title update flows to imported card', async () =>
      cardBySession(await getState(), 'ses_sync_idle')?.title === 'AI renamed idle');
    const idleRenamedCard = cardBySession(await getState(), 'ses_sync_idle');
    assert.equal(idleRenamedCard.column, 'review');
    assert.equal(idleRenamedCard.imported, true);
    assert.ok(idleRenamedCard.revision > idleCard.revision);

    // Marking the idle sidebar session done moves its card to Done without a metadata write.
    const idleSession = openChamberApi.state.sessions.find((session) => session.id === 'ses_sync_idle')!;
    idleSession.metadata.openchamber.work = { state: 'done', doneAt: syncNow + 1000 };
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    await waitFor('sidebar Mark done moves the card to Done', async () =>
      cardBySession(await getState(), 'ses_sync_idle')?.column === 'done');
    assert.equal(openChamberApi.state.metadataCalls.length, metadataCallsBeforeSync);
    const movedIdle = cardBySession(await getState(), 'ses_sync_idle');
    assert.equal(movedIdle.doneAt, syncNow + 1000);

    // Reopening a marked-done session returns its card to Review (waiting -> Needs input).
    const sidebarDoneSession = openChamberApi.state.sessions.find((session) => session.id === 'ses_sync_done')!;
    sidebarDoneSession.metadata.openchamber.work = { state: 'open', openedAt: syncNow + 2000, openedBy: 'auto' };
    statusMap.set('ses_sync_done', 'waiting');
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    await waitFor('reopened sidebar session moves off Done', async () => {
      const card = cardBySession(await getState(), 'ses_sync_done');
      return card?.column === 'review' && card.reviewReason === 'needs-input' && card.doneAt === null;
    });

    // Archiving a sidebar session removes its auto-imported card.
    const busySession = openChamberApi.state.sessions.find((session) => session.id === 'ses_sync_busy')!;
    busySession.time.archived = syncNow + 3000;
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    await waitFor('archived sidebar session card removed', async () =>
      cardBySession(await getState(), 'ses_sync_busy') === undefined);

    // Marking a board-created Review card's session done in the sidebar moves that card to Done.
    const cardFBeforeSidebarDone = await freshCard(cardF.id);
    assert.equal(cardFBeforeSidebarDone.column, 'review');
    upsertSidebarSession(sidebarSession('ses_F', {
      location: { directory: 'C:/mock/ses_F' },
      title: 'AI renamed F',
      metadata: { openchamber: { work: { state: 'done', doneAt: syncNow + 4000 } } },
    }));
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    await waitFor('board-created card follows sidebar Mark done', async () =>
      (await freshCard(cardF.id))?.column === 'done');
    const renamedF = await freshCard(cardF.id);
    assert.equal(renamedF.title, 'AI renamed F');
    assert.equal(renamedF.prompt, 'Prompt F');
    assert.equal(openChamberApi.state.metadataCalls.length, metadataCallsBeforeSync);

    // Card title edits rename the linked OpenChamber session and survive sync.
    upsertSidebarSession(sidebarSession('ses_I', {
      location: { directory: 'C:/mock/ses_I' },
      title: 'Restart in progress',
      metadata: { openchamber: { work: { state: 'open', openedAt: syncNow, openedBy: 'auto' } } },
    }));
    let cardITitleState = await freshCard(cardI.id);
    const renamesBeforeI = openChamberApi.state.renameCalls.length;
    reply = await patch(cardI.id, cardITitleState.revision, { title: 'Board renamed I' });
    assert.equal(reply.status, 200, reply.text);
    await waitFor('linked card title push reaches OpenChamber', () =>
      openChamberApi.state.renameCalls.slice(renamesBeforeI).some((call) => call.sessionId === 'ses_I' && call.body.title === 'Board renamed I'));
    const cardIRenameCall = openChamberApi.state.renameCalls
      .slice(renamesBeforeI)
      .find((call) => call.sessionId === 'ses_I' && call.body.title === 'Board renamed I')!;
    assert.equal(cardIRenameCall.directory, 'C:/mock/ses_I');
    await waitFor('mock session title follows card rename', () =>
      openChamberApi.state.sessions.find((session) => session.id === 'ses_I')?.title === 'Board renamed I');
    assert.equal((await freshCard(cardI.id)).title, 'Board renamed I');

    // If OpenChamber refuses the rename, reconciliation keeps the pending card title and retries.
    openChamberApi.state.renameError = 'UI authentication required';
    openChamberApi.state.renameStatus = 401;
    cardITitleState = await freshCard(cardI.id);
    const failedRenamesBefore = openChamberApi.state.renameCalls.length;
    reply = await patch(cardI.id, cardITitleState.revision, { title: 'Pending title I' });
    assert.equal(reply.status, 200, reply.text);
    await waitFor('pending rename attempt reaches OpenChamber', () =>
      openChamberApi.state.renameCalls.slice(failedRenamesBefore).some((call) => call.sessionId === 'ses_I' && call.body.title === 'Pending title I'));
    const retriesBefore = openChamberApi.state.renameCalls.length;
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    assert.equal((await freshCard(cardI.id)).title, 'Pending title I');
    await waitFor('reconcile retries the pending rename', () =>
      openChamberApi.state.renameCalls.slice(retriesBefore).some((call) => call.sessionId === 'ses_I' && call.body.title === 'Pending title I'));

    openChamberApi.state.renameError = null;
    openChamberApi.state.renameStatus = 200;
    const successRenamesBefore = openChamberApi.state.renameCalls.length;
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    await waitFor('pending rename is pushed successfully', () =>
      openChamberApi.state.sessions.find((session) => session.id === 'ses_I')?.title === 'Pending title I');
    assert.ok(
      openChamberApi.state.renameCalls
        .slice(successRenamesBefore)
        .some((call) => call.sessionId === 'ses_I' && call.body.title === 'Pending title I'),
    );
    assert.equal((await freshCard(cardI.id)).title, 'Pending title I');
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    const settledRevisionI = (await freshCard(cardI.id)).revision;
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    assert.equal((await freshCard(cardI.id)).revision, settledRevisionI, 'Matching remote and card titles are stable');

    // Deleting a session in OpenChamber removes its linked card from the board.
    host.setStart(async (input) => {
      if (input.title === 'Deletion event card') return { sessionId: 'ses_delete_event', directory: 'C:/mock/ses_delete_event' };
      if (input.title === 'Deletion sync card') return { sessionId: 'ses_delete_sync', directory: 'C:/mock/ses_delete_sync' };
      throw hostError(`Unexpected start for ${input.title}`);
    });
    reply = await create({ title: 'Deletion event card', prompt: 'Delete with event', project: { id: 'path_demo', label: 'Demo' } });
    const cardDeleteEvent = reply.json.card;
    await transition(cardDeleteEvent.id, 'ready', 1);
    reply = await request(service, token, 'POST', `/cards/${cardDeleteEvent.id}/start`, { expectedRevision: 2 });
    assert.equal(reply.status, 202, reply.text);
    await waitFor('deletion event card linked', async () =>
      (await freshCard(cardDeleteEvent.id))?.linkedSessionId === 'ses_delete_event');
    await event('question-asked', 'ses_delete_event');
    await waitFor('deletion event card marked', () => host.state.marks.get('ses_delete_event')?.text === 'Needs input');
    openChamberApi.state.sessions = openChamberApi.state.sessions.filter((session: any) => session.id !== 'ses_delete_event');
    reply = await event('session-deleted', 'ses_delete_event');
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.ok, true);
    await waitFor('session-deleted event removes the linked card', async () =>
      (await freshCard(cardDeleteEvent.id)) === undefined);
    await waitFor('session-deleted event clears the sidebar mark', () => !host.state.marks.has('ses_delete_event'));

    // A deleted session missing from the local API list also removes its card
    // on the next reconcile, even after the card was moved to Done.
    reply = await create({ title: 'Deletion sync card', prompt: 'Delete on reconcile', project: { id: 'path_demo', label: 'Demo' } });
    const cardDeleteSync = reply.json.card;
    await transition(cardDeleteSync.id, 'ready', 1);
    reply = await request(service, token, 'POST', `/cards/${cardDeleteSync.id}/start`, { expectedRevision: 2 });
    assert.equal(reply.status, 202, reply.text);
    await waitFor('deletion sync card linked', async () =>
      (await freshCard(cardDeleteSync.id))?.linkedSessionId === 'ses_delete_sync');
    upsertSidebarSession(sidebarSession('ses_delete_sync', {
      location: { directory: 'C:/mock/ses_delete_sync' },
      title: 'Deletion sync session',
      metadata: { openchamber: { work: { state: 'open', openedAt: syncNow, openedBy: 'auto' } } },
    }));
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    await waitFor('deletion sync card moved to Review Finished', async () => {
      const card = await freshCard(cardDeleteSync.id);
      return card?.column === 'review' && card.reviewReason === 'finished';
    });
    const deleteSyncReview = await freshCard(cardDeleteSync.id);
    reply = await transition(cardDeleteSync.id, 'done', deleteSyncReview.revision);
    assert.equal(reply.status, 200, reply.text);
    assert.equal((await freshCard(cardDeleteSync.id)).column, 'done');
    openChamberApi.state.sessions = openChamberApi.state.sessions.filter((session) => session.id !== 'ses_delete_sync');
    reply = await request(service, token, 'POST', '/reconcile');
    assert.equal(reply.status, 200, reply.text);
    await waitFor('reconcile removes the card whose session no longer exists', async () =>
      (await freshCard(cardDeleteSync.id)) === undefined);

    console.log('12. Dictation transcription through OpenChamber local WebSocket');
    const dictationAudio = new Uint8Array(16_000);
    for (let index = 0; index < dictationAudio.length; index += 1) {
      dictationAudio[index] = (index * 29 + 7) % 256;
    }
    const dictationPost = (body: BodyInit, contentType = 'audio/pcm;rate=16000;bits=16', auth = `Bearer ${token}`) =>
      fetch(`${service!.base}/dictation/transcribe`, {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': contentType },
        body,
      });
    let dictationResponse = await dictationPost(dictationAudio);
    let dictationReply: any = await dictationResponse.json();
    assert.equal(dictationResponse.status, 200, JSON.stringify(dictationReply));
    assert.deepEqual(dictationReply, { ok: true, text: 'Add a dictated sentence' });
    assert.equal(openChamberApi.state.dictationStreams.length, 1);
    const dictationStream = openChamberApi.state.dictationStreams[0]!;
    assert.equal(dictationStream.format, 'audio/pcm;rate=16000;bits=16');
    assert.deepEqual(dictationStream.options, { provider: 'local', language: 'en', localModel: 'parakeet-tdt-0.6b-v2-int8' });
    assert.equal(dictationStream.finalSeq, 2, '16000 bytes split into three 6400-byte chunks');
    const streamedAudio = Buffer.concat(dictationStream.chunks.map((chunk) => Buffer.from(chunk, 'base64')));
    assert.deepEqual(new Uint8Array(streamedAudio), dictationAudio);

    // JSON base64 fallback for hosts without service bytes.
    reply = await request(service, token, 'POST', '/dictation/transcribe', {
      audioBase64: Buffer.from(dictationAudio).toString('base64'),
    });
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.text, 'Add a dictated sentence');
    assert.equal(openChamberApi.state.dictationStreams.length, 2);

    // Auth and request validation.
    assert.equal((await dictationPost(dictationAudio, 'audio/pcm;rate=16000;bits=16', 'Bearer wrong')).status, 401);
    assert.equal((await request(service, token, 'POST', '/dictation/transcribe', { audioBase64: '' })).status, 400);
    assert.equal((await request(service, token, 'POST', '/dictation/transcribe', { audioBase64: '***' })).status, 400);
    dictationResponse = await dictationPost(new Uint8Array([1, 2, 3]));
    assert.equal(dictationResponse.status, 400);
    dictationResponse = await dictationPost(new Uint8Array(0));
    assert.equal(dictationResponse.status, 400);

    // OpenChamber WS errors map to clear service errors.
    openChamberApi.state.dictationError = {
      error: 'Dictation model is downloading',
      retryable: true,
      reasonCode: 'model_download_in_progress',
    };
    dictationResponse = await dictationPost(dictationAudio);
    dictationReply = await dictationResponse.json();
    assert.equal(dictationResponse.status, 503, JSON.stringify(dictationReply));
    assert.equal(dictationReply.code, 'DICTATION_MODEL_DOWNLOADING');
    assert.match(dictationReply.error, /still downloading/i);
    openChamberApi.state.dictationError = null;

    // Dictation turned off in OpenChamber settings is refused before any socket call.
    const settingsPath = join(openChamberDataDir, 'settings.json');
    const originalSettings = await readFile(settingsPath, 'utf8');
    const disabledSettings = JSON.parse(originalSettings);
    disabledSettings.dictationEnabled = false;
    await writeFile(settingsPath, JSON.stringify(disabledSettings), 'utf8');
    const streamsBeforeDisabled = openChamberApi.state.dictationStreams.length;
    dictationResponse = await dictationPost(dictationAudio);
    dictationReply = await dictationResponse.json();
    assert.equal(dictationResponse.status, 409, JSON.stringify(dictationReply));
    assert.equal(dictationReply.code, 'DICTATION_DISABLED');
    assert.equal(openChamberApi.state.dictationStreams.length, streamsBeforeDisabled);
    await writeFile(settingsPath, originalSettings, 'utf8');

    console.log('13. Prompt attachments: upload, preview, lock, start with files, failure, cleanup');
    host.setStart(async (input) => {
      throw hostError(`Unexpected host start for ${input.title}; attachment cards must use the local API.`);
    });
    reply = await create({ title: 'Attachment card', prompt: 'Check these', project: { id: 'path_demo', label: 'Demo' } });
    assert.equal(reply.status, 201, reply.text);
    const attachCard = reply.json.card;
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4, 5]);
    const uploadRaw = (
      cardId: string,
      filename: string,
      mimeType: string,
      bytes: Uint8Array,
      expectedRevision?: number,
    ) => {
      const query = new URLSearchParams({ filename, mimeType });
      if (expectedRevision !== undefined) query.set('expectedRevision', String(expectedRevision));
      return fetch(`${service!.base}/cards/${cardId}/attachments?${query.toString()}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': mimeType || 'application/octet-stream' },
        body: new Uint8Array(bytes),
      });
    };
    let attachmentResponse = await uploadRaw(attachCard.id, 'shot.png', 'image/png', pngBytes, attachCard.revision);
    let attachmentReply: any = await attachmentResponse.json();
    assert.equal(attachmentResponse.status, 201, JSON.stringify(attachmentReply));
    const imageAttachment = attachmentReply.attachment;
    assert.equal(imageAttachment.filename, 'shot.png');
    assert.equal(imageAttachment.mimeType, 'image/png');
    assert.equal(imageAttachment.size, pngBytes.byteLength);
    assert.equal(attachmentReply.card.attachments.length, 1);
    assert.equal(attachmentReply.card.revision, attachCard.revision + 1);
    let attachRevision = attachmentReply.card.revision;

    // Bytes stay in the attachments folder, not inside state.json.
    const stateTextWithAttachment = await readFile(join(dataDir, 'state.json'), 'utf8');
    assert.ok(stateTextWithAttachment.includes('"filename": "shot.png"'));
    assert.equal(stateTextWithAttachment.includes(Buffer.from(pngBytes).toString('base64')), false);
    assert.ok((await readdir(join(dataDir, 'attachments'))).includes(imageAttachment.id));

    // Raw content route and JSON data URL preview route.
    const contentResponse = await fetch(`${service.base}/attachments/${imageAttachment.id}/content`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(contentResponse.status, 200);
    assert.equal(contentResponse.headers.get('content-type'), 'image/png');
    assert.deepEqual(new Uint8Array(await contentResponse.arrayBuffer()), pngBytes);
    reply = await request(service, token, 'GET', `/attachments/${imageAttachment.id}`);
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.dataUrl, `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}`);

    // JSON base64 round-trip (hosts without service bytes, and direct API users).
    reply = await request(service, token, 'POST', `/cards/${attachCard.id}/attachments`, {
      filename: 'notes.txt',
      mimeType: 'text/plain',
      dataBase64: Buffer.from('hello attachments').toString('base64'),
      expectedRevision: attachRevision,
    });
    assert.equal(reply.status, 201, reply.text);
    const noteAttachment = reply.json.attachment;
    assert.equal(reply.json.card.attachments.length, 2);
    attachRevision = reply.json.card.revision;

    // Validation and conflict guards must not leave orphan files behind.
    attachmentResponse = await fetch(
      `${service.base}/cards/${attachCard.id}/attachments?filename=empty.png&mimeType=image%2Fpng&expectedRevision=${attachRevision}`,
      { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/png' }, body: new Uint8Array(0) },
    );
    assert.equal(attachmentResponse.status, 400);
    reply = await request(service, token, 'POST', `/cards/${attachCard.id}/attachments`, {
      filename: 'bad.bin',
      mimeType: 'not a type',
      dataBase64: Buffer.from('x').toString('base64'),
      expectedRevision: attachRevision,
    });
    assert.equal(reply.status, 400);
    assert.equal(reply.json.code, 'VALIDATION');
    attachmentResponse = await uploadRaw(attachCard.id, 'stale.png', 'image/png', pngBytes, attachRevision - 1);
    assert.equal(attachmentResponse.status, 409);
    assert.equal((await attachmentResponse.json()).code, 'REVISION_CONFLICT');
    assert.deepEqual((await readdir(join(dataDir, 'attachments'))).sort(), [imageAttachment.id, noteAttachment.id].sort());
    assert.equal((await request(service, token, 'GET', '/attachments/att_missing/content')).status, 404);

    // Remove the note while Draft: file disappears and the card revision bumps.
    reply = await request(service, token, 'DELETE', `/cards/${attachCard.id}/attachments/${noteAttachment.id}`, {
      expectedRevision: attachRevision,
    });
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.removedId, noteAttachment.id);
    assert.equal(reply.json.card.attachments.length, 1);
    attachRevision = reply.json.card.revision;
    assert.equal((await request(service, token, 'GET', `/attachments/${noteAttachment.id}/content`)).status, 404);

    // Ready locks attachments just like the prompt.
    reply = await transition(attachCard.id, 'ready', attachRevision);
    assert.equal(reply.status, 200, reply.text);
    attachRevision = reply.json.card.revision;
    attachmentResponse = await uploadRaw(attachCard.id, 'late.png', 'image/png', pngBytes, attachRevision);
    assert.equal(attachmentResponse.status, 409);
    assert.equal((await attachmentResponse.json()).code, 'CARD_LOCKED');
    reply = await request(service, token, 'DELETE', `/cards/${attachCard.id}/attachments/${imageAttachment.id}`, {
      expectedRevision: attachRevision,
    });
    assert.equal(reply.status, 409);
    assert.equal(reply.json.code, 'CARD_LOCKED');

    // Starting the card creates the session locally and sends the prompt with
    // OpenCode file parts, without calling the text-only guest start.
    const hostStartsBeforeAttachmentStart = host.state.starts.length;
    const createdBeforeAttachmentStart = openChamberApi.state.createdSessions.length;
    const promptsBeforeAttachmentStart = openChamberApi.state.promptCalls.length;
    reply = await request(service, token, 'POST', `/cards/${attachCard.id}/start`, { expectedRevision: attachRevision });
    assert.equal(reply.status, 202, reply.text);
    await waitFor('attachment card linked', async () => (await freshCard(attachCard.id))?.linkedSessionId === 'ses_attach_1');
    assert.equal(host.state.starts.length, hostStartsBeforeAttachmentStart, 'Text-only host start must not be called');
    assert.equal(openChamberApi.state.createdSessions.length, createdBeforeAttachmentStart + 1);
    const createdAttachSession = openChamberApi.state.createdSessions[createdBeforeAttachmentStart]!;
    assert.deepEqual(createdAttachSession.body, { projectId: 'path_demo', title: 'Attachment card' });
    assert.equal(openChamberApi.state.promptCalls.length, promptsBeforeAttachmentStart + 1);
    const attachPromptCall = openChamberApi.state.promptCalls[promptsBeforeAttachmentStart]!;
    assert.equal(attachPromptCall.sessionId, createdAttachSession.sessionId);
    assert.equal(attachPromptCall.directory, 'C:/mock/ses_attach_1');
    assert.deepEqual(attachPromptCall.body, {
      text: 'Check these',
      files: [{ uri: `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}`, name: 'shot.png' }],
    });
    const linkedAttachCard = await freshCard(attachCard.id);
    assert.equal(linkedAttachCard.linkedDirectory, 'C:/mock/ses_attach_1');
    assert.equal(linkedAttachCard.attachments.length, 1);

    // A prompt failure after session creation leaves the card failed, naming the session.
    reply = await create({ title: 'Broken attachment card', prompt: 'Still broken', project: { id: 'path_demo', label: 'Demo' } });
    const brokenAttachCard = reply.json.card;
    attachmentResponse = await uploadRaw(brokenAttachCard.id, 'broken.png', 'image/png', pngBytes, brokenAttachCard.revision);
    attachmentReply = await attachmentResponse.json();
    assert.equal(attachmentResponse.status, 201, JSON.stringify(attachmentReply));
    reply = await transition(brokenAttachCard.id, 'ready', attachmentReply.card.revision);
    assert.equal(reply.status, 200, reply.text);
    openChamberApi.state.promptError = 'payload too large';
    openChamberApi.state.promptStatus = 413;
    reply = await request(service, token, 'POST', `/cards/${brokenAttachCard.id}/start`, {
      expectedRevision: reply.json.card.revision,
    });
    assert.equal(reply.status, 202, reply.text);
    await waitFor('attachment prompt failure recorded', async () => {
      const card = await freshCard(brokenAttachCard.id);
      return card?.startAttempt?.state === 'failed';
    });
    let brokenAttachState = await freshCard(brokenAttachCard.id);
    assert.equal(brokenAttachState.linkedSessionId, null);
    assert.match(brokenAttachState.startAttempt.error, /ses_attach_2 was created/);
    assert.match(brokenAttachState.startAttempt.error, /HTTP 413: payload too large/);
    openChamberApi.state.promptError = null;

    // Retry sends the attachment prompt again and links the new session.
    reply = await request(service, token, 'POST', `/cards/${brokenAttachCard.id}/retry-start`, {
      expectedRevision: brokenAttachState.revision,
    });
    assert.equal(reply.status, 202, reply.text);
    await waitFor('retried attachment card linked', async () => (await freshCard(brokenAttachCard.id))?.linkedSessionId === 'ses_attach_3');
    assert.equal(openChamberApi.state.createdSessions.length, createdBeforeAttachmentStart + 3);

    // Deleting cards removes their attachment files and never deletes sessions.
    const attachmentIds = [
      linkedAttachCard.attachments[0].id,
      (await freshCard(brokenAttachCard.id)).attachments[0].id,
    ];
    assert.equal((await request(service, token, 'DELETE', `/cards/${attachCard.id}`)).status, 200);
    assert.equal((await request(service, token, 'DELETE', `/cards/${brokenAttachCard.id}`)).status, 200);
    for (const id of attachmentIds) {
      assert.equal((await request(service, token, 'GET', `/attachments/${id}/content`)).status, 404);
    }
    assert.deepEqual(await readdir(join(dataDir, 'attachments')), []);

    // Deleting the linked session removes the card and its attachment files.
    reply = await create({ title: 'Deleted session attachment card', prompt: 'Attached to a deleted session', project: { id: 'path_demo', label: 'Demo' } });
    assert.equal(reply.status, 201, reply.text);
    const deletedSessionCard = reply.json.card;
    attachmentResponse = await uploadRaw(deletedSessionCard.id, 'deleted.png', 'image/png', pngBytes, deletedSessionCard.revision);
    attachmentReply = await attachmentResponse.json();
    assert.equal(attachmentResponse.status, 201, JSON.stringify(attachmentReply));
    const deletedSessionAttachmentId = attachmentReply.attachment.id;
    reply = await transition(deletedSessionCard.id, 'ready', attachmentReply.card.revision);
    assert.equal(reply.status, 200, reply.text);
    const createdBeforeDeletedSession = openChamberApi.state.createdSessions.length;
    reply = await request(service, token, 'POST', `/cards/${deletedSessionCard.id}/start`, { expectedRevision: reply.json.card.revision });
    assert.equal(reply.status, 202, reply.text);
    await waitFor('attachment card for deleted session linked', async () =>
      (await freshCard(deletedSessionCard.id))?.linkedSessionId !== null);
    const deletedSessionId = (await freshCard(deletedSessionCard.id)).linkedSessionId;
    assert.equal(openChamberApi.state.createdSessions.length, createdBeforeDeletedSession + 1);
    reply = await event('session-deleted', deletedSessionId);
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.ok, true);
    await waitFor('session deletion removes the attachment card', async () =>
      (await freshCard(deletedSessionCard.id)) === undefined);
    assert.equal((await request(service, token, 'GET', `/attachments/${deletedSessionAttachmentId}/content`)).status, 404);
    assert.deepEqual(await readdir(join(dataDir, 'attachments')), []);

    console.log('14. Add project through OpenChamber local API');
    const projectAddsBefore = openChamberApi.state.projectAddCalls.length;
    const newProjectPath = 'C:\\Users\\Admin\\Desktop\\Projects\\new-app';
    reply = await request(service, token, 'POST', '/projects/add', { path: newProjectPath });
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.ok, true);
    assert.equal(reply.json.path, 'C:/Users/Admin/Desktop/Projects/new-app');
    assert.equal(reply.json.project.directory, 'C:/Users/Admin/Desktop/Projects/new-app');
    assert.equal(reply.json.project.label, 'new-app');
    assert.match(reply.json.project.id, /^path_/);
    assert.equal(openChamberApi.state.projectAddCalls.length, projectAddsBefore + 1);
    assert.deepEqual(openChamberApi.state.projectAddCalls.at(-1), { path: newProjectPath });

    reply = await request(service, token, 'POST', '/projects/add', { path: '   ' });
    assert.equal(reply.status, 400);
    assert.equal(reply.json.code, 'VALIDATION');
    reply = await request(service, token, 'GET', '/projects/add');
    assert.equal(reply.status, 405);

    openChamberApi.state.projectAddError = 'Directory does not exist.';
    reply = await request(service, token, 'POST', '/projects/add', { path: 'C:/missing/folder' });
    assert.equal(reply.status, 502);
    assert.equal(reply.json.code, 'PROJECT_ADD_FAILED');
    assert.equal(reply.json.error, 'Directory does not exist.');
    openChamberApi.state.projectAddError = null;

    reply = await request(service, token, 'GET', '/projects/pick');
    assert.equal(reply.status, 405);
    reply = await request(service, token, 'GET', '/projects/pick/unknown');
    assert.equal(reply.status, 404);
    assert.equal(reply.json.code, 'NOT_FOUND');

    console.log('Smoke test passed: every route, failure path, mark transition, sidebar sync, dictation, attachments, project add, restart, and corruption guard is healthy.');
  } catch (error) {
    for (const proc of opened) {
      try {
        await proc.stop();
      } catch {
        // ignore cleanup errors
      }
    }
    if (service) console.error(service.logs());
    throw error;
  } finally {
    for (const proc of opened) {
      try {
        await proc.stop();
      } catch {
        // ignore cleanup errors
      }
    }
    await host.close();
    await openChamberApi.close();
    await rm(baseTemp, { recursive: true, force: true }).catch(() => undefined);
  }
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
