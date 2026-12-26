import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';

import { isRecord, type StartPayload } from '../shared/domain.ts';
import { openChamberSettingsPath, readOpenChamberLocalPort } from './defaults.ts';

const SAFE_ATTACHMENT_ID = /^[A-Za-z0-9_-]{1,200}$/;

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';
}

function describeError(error: unknown): string {
  return error instanceof Error && error.message.trim() ? error.message.trim() : String(error);
}

/**
 * Attachment bytes live in `attachments/<id>` beside state.json, while only
 * small metadata records live in state.json. Writes use a temp file + rename so
 * a crash cannot leave a half-written attachment under a live ID.
 */
export class AttachmentStore {
  readonly dir: string;
  private tempCounter = 0;

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'attachments');
  }

  filePath(id: string): string {
    if (!SAFE_ATTACHMENT_ID.test(id)) throw new Error('Invalid attachment ID.');
    return join(this.dir, id);
  }

  async write(id: string, bytes: Uint8Array): Promise<void> {
    const target = this.filePath(id);
    await mkdir(this.dir, { recursive: true });
    this.tempCounter += 1;
    const temp = join(this.dir, `.${id}.${process.pid}.${this.tempCounter}.tmp`);
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      handle = await open(temp, 'wx', 0o600);
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      handle = null;
      await rename(temp, target);
    } catch (error) {
      if (handle) await handle.close().catch(() => undefined);
      await unlink(temp).catch(() => undefined);
      throw error;
    }
  }

  async read(id: string): Promise<Buffer> {
    return readFile(this.filePath(id));
  }

  async remove(id: string): Promise<void> {
    try {
      await unlink(this.filePath(id));
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }
}

export type AttachmentStartFile = {
  filename: string;
  mimeType: string;
  data: Uint8Array;
};

export type AttachmentSessionStartResult = {
  sessionId: string;
  directory: string | null;
};

export type AttachmentSessionStarter = (
  start: StartPayload,
  files: readonly AttachmentStartFile[],
) => Promise<AttachmentSessionStartResult>;

export type OpenChamberAttachmentStartOptions = {
  settingsPath?: string;
  fetch?: typeof fetch;
  createTimeoutMs?: number;
  promptTimeoutMs?: number;
};

/**
 * Builds the body OpenChamber's `POST /api/openchamber/sessions` accepts when
 * creating a session without an initial prompt.
 */
export function localSessionCreateBody(start: StartPayload): Record<string, unknown> {
  const body: Record<string, unknown> = {
    projectId: start.project.id,
    title: start.title,
  };
  if (start.model) body.model = `${start.model.providerID}/${start.model.modelID}`;
  if (start.variant) body.variant = start.variant;
  if (start.agent) body.agent = start.agent;
  return body;
}

/**
 * Builds the `files` array for OpenCode's prompt endpoint. This is the same
 * `{ uri, name }` shape OpenChamber's own composer/message queue sends.
 */
export function promptFilesFromAttachments(
  files: readonly AttachmentStartFile[],
): Array<{ uri: string; name: string }> {
  return files.map((file) => ({
    uri: `data:${file.mimeType};base64,${Buffer.from(file.data).toString('base64')}`,
    name: file.filename,
  }));
}

function localApiErrorDetail(parsed: unknown, text: string): string {
  if (isRecord(parsed)) {
    const error = parsed.error;
    if (typeof error === 'string' && error.trim()) return error.trim();
    if (isRecord(error) && typeof error.message === 'string' && error.message.trim()) return error.message.trim();
    if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim();
  }
  return text.trim().slice(0, 300);
}

async function postLocalJson(
  fetchImpl: typeof fetch,
  url: string,
  body: unknown,
  timeoutMs: number,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new Error('OpenChamber\'s local API timed out.');
    }
    throw new Error(`OpenChamber's local API is unreachable: ${describeError(error)}`);
  }
  const text = await response.text().catch(() => '');
  let parsed: unknown = null;
  if (text.trim()) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    const detail = localApiErrorDetail(parsed, text);
    throw new Error(`OpenChamber answered HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
  }
  if (text.trim() && parsed === null) {
    throw new Error('OpenChamber returned invalid JSON from its local API.');
  }
  return parsed;
}

/**
 * Starts a card's session when the prompt carries attachments. OpenChamber
 * 2.12's guest `sessions.start` call only accepts text, so this uses the local
 * desktop API the same way OpenChamber's composer does: create the session,
 * then post the prompt with `files` to OpenCode's session prompt route.
 */
export function createOpenChamberAttachmentSessionStarter(
  options: OpenChamberAttachmentStartOptions = {},
): AttachmentSessionStarter {
  const fetchImpl = options.fetch ?? fetch;
  const settingsPath = options.settingsPath ?? openChamberSettingsPath();
  const createTimeoutMs = options.createTimeoutMs ?? 60_000;
  const promptTimeoutMs = options.promptTimeoutMs ?? 120_000;

  return async (start, files) => {
    const port = await readOpenChamberLocalPort(settingsPath);
    if (port === null) {
      throw new Error('OpenChamber desktop port is not available in settings.json.');
    }
    const base = `http://127.0.0.1:${port}`;

    const created = await postLocalJson(
      fetchImpl,
      `${base}/api/openchamber/sessions`,
      localSessionCreateBody(start),
      createTimeoutMs,
    );
    if (!isRecord(created)) throw new Error('OpenChamber returned an invalid session response.');
    const sessionId = typeof created.sessionId === 'string' ? created.sessionId.trim() : '';
    if (!sessionId) throw new Error('OpenChamber returned no session ID.');
    const directory = typeof created.directory === 'string' && created.directory.length > 0
      ? created.directory
      : null;

    const promptBody = {
      text: start.prompt,
      files: promptFilesFromAttachments(files),
    };
    const query = directory ? `?directory=${encodeURIComponent(directory)}` : '';
    try {
      await postLocalJson(
        fetchImpl,
        `${base}/api/session/${encodeURIComponent(sessionId)}/prompt${query}`,
        promptBody,
        promptTimeoutMs,
      );
    } catch (error) {
      throw new Error(
        `Session ${sessionId} was created, but its prompt with attachments could not be sent: ${describeError(error)}`,
      );
    }
    return { sessionId, directory };
  };
}
