import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';

import { SESSION_EVENTS_PATH, readSessionEventRequest, type GuestSessionEventResult } from '@openchamber/sdk';

import { ATTACHMENT_MAX_BYTES, KanbanError, isRecord } from '../shared/domain.ts';
import { KanbanService } from './app.ts';
import { createOpenChamberDictationTranscriber } from './dictation.ts';
import { addOpenChamberProject } from './projects.ts';
import { ProjectPickerManager } from './project-picker.ts';
import { StateWriteError } from './store.ts';

const MAX_BODY_BYTES = 256 * 1024;
const MAX_DICTATION_BYTES = 8 * 1024 * 1024;
const MAX_DICTATION_JSON_BYTES = 12 * 1024 * 1024;
const MAX_ATTACHMENT_JSON_BYTES = Math.ceil((ATTACHMENT_MAX_BYTES * 4) / 3) + 4096;
const MAX_ATTACHMENT_PREVIEW_JSON_BYTES = 5 * 1024 * 1024;

const transcribeDictationAudio = createOpenChamberDictationTranscriber();

class BodyTooLargeError extends Error {
  constructor() {
    super('Request body is too large.');
    this.name = 'BodyTooLargeError';
  }
}

type JsonBody = Record<string, unknown> | string | number | boolean | null | unknown[];

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(text);
}

function sendBytes(
  res: http.ServerResponse,
  status: number,
  bytes: Uint8Array,
  contentType: string,
): void {
  const body = Buffer.from(bytes);
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': body.byteLength,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function isAuthorized(req: http.IncomingMessage, token: string): boolean {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return false;
  const given = Buffer.from(header, 'utf8');
  const expected = Buffer.from(`Bearer ${token}`, 'utf8');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function readRawBody(req: http.IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > maxBytes) {
        chunks.length = 0;
        done = true;
        reject(new BodyTooLargeError());
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (error) => {
      if (done) return;
      done = true;
      reject(error);
    });
  });
}

async function readBody(req: http.IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<string> {
  return (await readRawBody(req, maxBytes)).toString('utf8');
}

async function readJson(req: http.IncomingMessage): Promise<JsonBody | undefined> {
  const text = await readBody(req);
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text) as JsonBody;
  } catch {
    throw new KanbanError('VALIDATION', 'Request body must be valid JSON.', 400);
  }
}

function methodNotAllowed(res: http.ServerResponse, allowed: readonly string[]): void {
  sendJson(
    res,
    405,
    { ok: false, code: 'METHOD_NOT_ALLOWED', error: `Method not allowed. Use ${allowed.join(' or ')}.` },
    { Allow: allowed.join(', ') },
  );
}

export type HttpServerOptions = {
  service: KanbanService;
  token: string;
  log?: (message: string) => void;
  picker?: ProjectPickerManager;
};

type ResolvedHttpServerOptions = HttpServerOptions & { picker: ProjectPickerManager };

async function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  options: ResolvedHttpServerOptions,
): Promise<void> {
  const { service, token, picker } = options;
  if (!isAuthorized(req, token)) {
    sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', error: 'Unauthorized.' });
    return;
  }

  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const path = url.pathname;
  const method = req.method ?? 'GET';

  if (path === '/health') {
    if (method !== 'GET') return methodNotAllowed(res, ['GET']);
    sendJson(res, 200, { ok: true, storage: service.store.storageError ? 'error' : 'ok' });
    return;
  }

  if (path === '/state') {
    if (method !== 'GET') return methodNotAllowed(res, ['GET']);
    const snapshot = service.getState();
    const [defaults, agents, modelCatalog] = await Promise.all([
      service.getDefaults(),
      service.getAgents(),
      service.getModels(),
    ]);
    sendJson(res, 200, {
      ok: true,
      state: snapshot.state,
      storageError: snapshot.storageError,
      defaults,
      agents,
      modelCatalog,
    });
    return;
  }

  if (path === '/cards') {
    if (method !== 'POST') return methodNotAllowed(res, ['POST']);
    const body = await readJson(req);
    const { card } = await service.createCard(body ?? {});
    sendJson(res, 201, { ok: true, card });
    return;
  }

  if (path === '/projects/add') {
    if (method !== 'POST') return methodNotAllowed(res, ['POST']);
    const body = await readJson(req);
    if (!isRecord(body)) throw new KanbanError('VALIDATION', 'Request body must be a JSON object.', 400);
    const requestedPath = typeof body.path === 'string' ? body.path.trim() : '';
    if (!requestedPath) throw new KanbanError('VALIDATION', 'path is required.', 400);
    try {
      const result = await addOpenChamberProject(requestedPath);
      sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      const message = error instanceof Error ? error.message.trim() : '';
      const friendly = message.startsWith("OpenChamber's local API is unreachable")
        ? "Couldn't reach OpenChamber to add the project. Make sure the desktop app is running."
        : message.startsWith('OpenChamber desktop port')
          ? "Couldn't find OpenChamber's local server. Make sure the desktop app is running."
          : message || "Couldn't add the project.";
      throw new KanbanError('PROJECT_ADD_FAILED', friendly, 502);
    }
    return;
  }

  if (path === '/projects/pick') {
    if (method !== 'POST') return methodNotAllowed(res, ['POST']);
    await readBody(req);
    const started = picker.start();
    sendJson(res, 202, { ok: true, pickId: started.pickId });
    return;
  }

  const projectPickMatch = /^\/projects\/pick\/([^/]+)$/.exec(path);
  if (projectPickMatch) {
    if (method !== 'GET') return methodNotAllowed(res, ['GET']);
    let pickId: string;
    try {
      pickId = decodeURIComponent(projectPickMatch[1] ?? '');
    } catch {
      throw new KanbanError('VALIDATION', 'Folder picker ID is not valid URL encoding.', 400);
    }
    if (!pickId || pickId.length > 128) throw new KanbanError('VALIDATION', 'Folder picker ID is invalid.', 400);
    const result = await picker.poll(pickId);
    sendJson(res, 200, { ok: true, ...result });
    return;
  }

  if (path === '/reconcile') {
    if (method !== 'POST') return methodNotAllowed(res, ['POST']);
    await readBody(req);
    const report = await service.reconcile();
    sendJson(res, 200, report);
    return;
  }

  if (path === '/dictation/transcribe') {
    if (method !== 'POST') return methodNotAllowed(res, ['POST']);
    const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
    let audio: Uint8Array;
    if (contentType.startsWith('application/json')) {
      const text = await readBody(req, MAX_DICTATION_JSON_BYTES);
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new KanbanError('VALIDATION', 'Request body must be valid JSON.', 400);
      }
      const record = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : {};
      const encoded = typeof record.audioBase64 === 'string' ? record.audioBase64.trim() : '';
      if (!encoded) throw new KanbanError('VALIDATION', 'audioBase64 is required.', 400);
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
        throw new KanbanError('VALIDATION', 'audioBase64 is not valid base64.', 400);
      }
      const decoded = Buffer.from(encoded, 'base64');
      if (decoded.byteLength > MAX_DICTATION_BYTES) throw new BodyTooLargeError();
      audio = decoded;
    } else {
      const raw = await readRawBody(req, MAX_DICTATION_BYTES);
      if (raw.byteLength === 0) throw new KanbanError('VALIDATION', 'Dictation audio is empty.', 400);
      audio = raw;
    }
    const result = await transcribeDictationAudio(audio);
    sendJson(res, 200, { ok: true, text: result.text });
    return;
  }

  const cardAttachmentMatch = /^\/cards\/([^/]+)\/attachments(?:\/([^/]+))?$/.exec(path);
  if (cardAttachmentMatch) {
    let cardId: string;
    let attachmentId: string | undefined;
    try {
      cardId = decodeURIComponent(cardAttachmentMatch[1] ?? '');
      attachmentId = cardAttachmentMatch[2] === undefined ? undefined : decodeURIComponent(cardAttachmentMatch[2]);
    } catch {
      throw new KanbanError('VALIDATION', 'Card or attachment ID is not valid URL encoding.', 400);
    }
    if (!cardId || cardId.length > 256) throw new KanbanError('VALIDATION', 'Card ID is invalid.', 400);
    if (attachmentId !== undefined && (!attachmentId || attachmentId.length > 256)) {
      throw new KanbanError('VALIDATION', 'Attachment ID is invalid.', 400);
    }

    if (attachmentId === undefined) {
      if (method !== 'POST') {
        methodNotAllowed(res, ['POST']);
        return;
      }
      const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
      let filename: unknown = url.searchParams.get('filename') ?? undefined;
      let mimeType: unknown = url.searchParams.get('mimeType') ?? undefined;
      const revisionParam = url.searchParams.get('expectedRevision');
      let expectedRevision: unknown = revisionParam === null || revisionParam === '' ? undefined : Number(revisionParam);
      let bytes: Uint8Array;

      if (contentType.startsWith('application/json')) {
        const text = await readBody(req, MAX_ATTACHMENT_JSON_BYTES);
        let parsed: unknown;
        try {
          parsed = JSON.parse(text || 'null');
        } catch {
          throw new KanbanError('VALIDATION', 'Request body must be valid JSON.', 400);
        }
        if (!isRecord(parsed)) throw new KanbanError('VALIDATION', 'Attachment upload must be a JSON object.', 400);
        for (const key of Object.keys(parsed)) {
          if (!['filename', 'mimeType', 'dataBase64', 'expectedRevision'].includes(key)) {
            throw new KanbanError('VALIDATION', `Unknown field "${key}" on attachment upload.`, 400);
          }
        }
        if (parsed.filename !== undefined) filename = parsed.filename;
        if (parsed.mimeType !== undefined) mimeType = parsed.mimeType;
        if (parsed.expectedRevision !== undefined) expectedRevision = parsed.expectedRevision;
        const encoded = typeof parsed.dataBase64 === 'string' ? parsed.dataBase64.trim() : '';
        if (!encoded) throw new KanbanError('VALIDATION', 'dataBase64 is required.', 400);
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
          throw new KanbanError('VALIDATION', 'dataBase64 is not valid base64.', 400);
        }
        bytes = Buffer.from(encoded, 'base64');
      } else {
        bytes = await readRawBody(req, ATTACHMENT_MAX_BYTES);
        if (mimeType === undefined || mimeType === '') {
          const headerType = String(req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
          if (headerType && headerType !== 'application/octet-stream') mimeType = headerType;
        }
      }

      const result = await service.addAttachment(cardId, {
        filename,
        mimeType,
        bytes,
        expectedRevision,
      });
      sendJson(res, 201, { ok: true, ...result });
      return;
    }

    if (method !== 'DELETE') {
      methodNotAllowed(res, ['DELETE']);
      return;
    }
    const body = await readJson(req);
    const result = await service.removeAttachment(cardId, attachmentId, body);
    sendJson(res, 200, { ok: true, ...result });
    return;
  }

  const attachmentDataMatch = /^\/attachments\/([^/]+)(\/content)?$/.exec(path);
  if (attachmentDataMatch) {
    if (method !== 'GET') {
      methodNotAllowed(res, ['GET']);
      return;
    }
    let attachmentId: string;
    try {
      attachmentId = decodeURIComponent(attachmentDataMatch[1] ?? '');
    } catch {
      throw new KanbanError('VALIDATION', 'Attachment ID is not valid URL encoding.', 400);
    }
    if (!attachmentId || attachmentId.length > 256) throw new KanbanError('VALIDATION', 'Attachment ID is invalid.', 400);
    const { attachment, bytes } = await service.readAttachmentContent(attachmentId);
    if (attachmentDataMatch[2]) {
      sendBytes(res, 200, bytes, attachment.mimeType);
      return;
    }
    if (bytes.byteLength > MAX_ATTACHMENT_PREVIEW_JSON_BYTES) {
      throw new KanbanError('PAYLOAD_TOO_LARGE', 'Attachment is too large for inline preview.', 413);
    }
    sendJson(res, 200, {
      ok: true,
      attachment,
      dataUrl: `data:${attachment.mimeType};base64,${bytes.toString('base64')}`,
    });
    return;
  }

  if (path === SESSION_EVENTS_PATH) {
    if (method !== 'POST') return methodNotAllowed(res, ['POST']);
    const text = await readBody(req);
    const request = readSessionEventRequest(text);
    if (!request) {
      const result: GuestSessionEventResult = { ok: false, error: 'Not a session event this service understands.' };
      sendJson(res, 400, result);
      return;
    }
    try {
      await service.handleSessionEvent({ type: request.event.type, sessionId: request.event.session.id });
      const result: GuestSessionEventResult = { ok: true };
      sendJson(res, 200, result);
    } catch (error) {
      const result: GuestSessionEventResult = {
        ok: false,
        error: (error instanceof Error ? error.message : 'Could not process the session event.').slice(0, 2000),
      };
      sendJson(res, 200, result);
    }
    return;
  }

  const match = /^\/cards\/([^/]+)(?:\/(transition|start|retry-start|return-to-ready))?$/.exec(path);
  if (match) {
    let cardId: string;
    try {
      cardId = decodeURIComponent(match[1] ?? '');
    } catch {
      throw new KanbanError('VALIDATION', 'Card ID is not valid URL encoding.', 400);
    }
    if (!cardId || cardId.length > 256) throw new KanbanError('VALIDATION', 'Card ID is invalid.', 400);
    const action = match[2];

    if (!action && method === 'PATCH') {
      const body = await readJson(req);
      const { card } = await service.patchCard(cardId, body);
      sendJson(res, 200, { ok: true, card });
      return;
    }

    if (!action && method === 'DELETE') {
      const body = await readJson(req);
      const result = await service.deleteCard(cardId, body);
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    if (action && method === 'POST') {
      const body = await readJson(req);
      if (action === 'transition') {
        const { card } = await service.transition(cardId, body);
        sendJson(res, 200, { ok: true, card });
        return;
      }
      if (action === 'start' || action === 'retry-start') {
        const outcome = action === 'start'
          ? await service.startCard(cardId, body)
          : await service.retryStart(cardId, body);
        // The attempt is already persisted. Reply 202, then let the slow host call run.
        sendJson(res, 202, { ok: true, card: outcome.card, attemptId: outcome.attemptId });
        outcome.launch();
        return;
      }
      if (action === 'return-to-ready') {
        const { card } = await service.returnToReady(cardId, body);
        sendJson(res, 200, { ok: true, card });
        return;
      }
    }

    methodNotAllowed(res, action ? ['POST'] : ['PATCH', 'DELETE']);
    return;
  }

  sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: 'Route not found.' });
}

function errorResponse(error: unknown): { status: number; body: Record<string, unknown> } {
  if (error instanceof KanbanError) {
    return { status: error.status, body: { ok: false, code: error.code, error: error.message } };
  }
  if (error instanceof BodyTooLargeError) {
    return { status: 413, body: { ok: false, code: 'PAYLOAD_TOO_LARGE', error: error.message } };
  }
  if (error instanceof StateWriteError) {
    return { status: 500, body: { ok: false, code: 'STORAGE_WRITE_FAILED', error: error.message } };
  }
  return { status: 500, body: { ok: false, code: 'INTERNAL', error: 'Something went wrong in the Kanban service.' } };
}

export function createHttpServer(options: HttpServerOptions): http.Server {
  const log = options.log ?? ((message) => console.error(`[kanban-board] ${message}`));
  const picker = options.picker ?? new ProjectPickerManager();
  const resolved: ResolvedHttpServerOptions = { ...options, picker };
  const server = http.createServer((req, res) => {
    void handleRequest(req, res, resolved).catch((error) => {
      if (!(error instanceof KanbanError) && !(error instanceof BodyTooLargeError)) {
        log(`Request ${req.method ?? '?'} ${req.url ?? '?'} failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      }
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const mapped = errorResponse(error);
      sendJson(res, mapped.status, mapped.body);
    });
  });
  server.on('close', () => picker.shutdown());
  return server;
}
