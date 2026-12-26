import { randomUUID } from 'node:crypto';

import { KanbanError } from '../shared/domain.ts';
import {
  openChamberSettingsPath,
  readOpenChamberDictationSettings,
  readOpenChamberLocalPort,
  type OpenChamberDictationSettings,
} from './defaults.ts';

export const DICTATION_SAMPLE_RATE = 16000;
export const DICTATION_FORMAT = 'audio/pcm;rate=16000;bits=16';
export const DICTATION_CHUNK_BYTES = 6400;

export type DictationWebSocket = {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
};

export type OpenChamberDictationOptions = {
  settingsPath?: string;
  createWebSocket?: (url: string) => DictationWebSocket;
  startTimeoutMs?: number;
  finalTimeoutMs?: number;
};

export type DictationTranscriber = (pcm16: Uint8Array) => Promise<{ text: string }>;

/**
 * Builds the same `start` options OpenChamber's own dictation UI sends, read
 * from OpenChamber's settings file.
 */
export function dictationStartOptions(settings: OpenChamberDictationSettings): Record<string, unknown> {
  const common: Record<string, unknown> = {};
  if (settings.language) common.language = settings.language;
  if (settings.correctTranscript) common.correct = true;

  if (settings.provider === 'opencode') {
    const opencode: Record<string, unknown> = { model: settings.opencodeModel ?? '' };
    if (settings.prompt) opencode.prompt = settings.prompt;
    return { provider: 'opencode', ...common, opencode };
  }

  if (settings.provider === 'openai-compatible') {
    const openaiCompatible: Record<string, unknown> = {
      baseUrl: settings.serverUrl ?? '',
      model: settings.serverModel ?? '',
    };
    if (settings.endpointPath) openaiCompatible.endpointPath = settings.endpointPath;
    if (settings.keyProvider) openaiCompatible.keyProvider = settings.keyProvider;
    if (settings.prompt) openaiCompatible.prompt = settings.prompt;
    return { provider: 'openai-compatible', ...common, openaiCompatible };
  }

  const local: Record<string, unknown> = { provider: 'local', ...common };
  if (settings.localModel) local.localModel = settings.localModel;
  if (settings.vocabulary) local.localVocabulary = settings.vocabulary;
  return local;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function mapOpenChamberDictationError(message: Record<string, unknown>): KanbanError {
  const detail = typeof message.error === 'string' && message.error.trim()
    ? message.error.trim()
    : 'OpenChamber dictation failed.';
  const reason = typeof message.reasonCode === 'string' ? message.reasonCode : '';
  switch (reason) {
    case 'model_download_in_progress':
      return new KanbanError(
        'DICTATION_MODEL_DOWNLOADING',
        "OpenChamber's local dictation model is still downloading. Wait for it to finish in Settings → Voice, then try again.",
        503,
      );
    case 'stt_not_configured':
      return new KanbanError(
        'DICTATION_NOT_CONFIGURED',
        'Dictation is not configured in OpenChamber. Choose a dictation provider in Settings → Voice, then try again.',
        409,
      );
    case 'model_download_failed':
    case 'model_corrupt':
    case 'stt_unavailable':
      return new KanbanError('DICTATION_UNAVAILABLE', detail, 503);
    case 'stream_released':
      return new KanbanError('DICTATION_FAILED', 'The dictation session expired. Try again.', 502);
    default:
      return new KanbanError('DICTATION_FAILED', detail, 502);
  }
}

function defaultWebSocket(url: string): DictationWebSocket {
  const Ctor = (globalThis as { WebSocket?: new (target: string) => unknown }).WebSocket;
  if (typeof Ctor !== 'function') {
    throw new Error('WebSocket is not available in this runtime.');
  }
  return new Ctor(url) as DictationWebSocket;
}

function transcribeOverSocket(
  ws: DictationWebSocket,
  dictationId: string,
  pcm16: Uint8Array,
  settings: OpenChamberDictationSettings,
  options: OpenChamberDictationOptions,
): Promise<{ text: string }> {
  const startTimeoutMs = options.startTimeoutMs ?? 30_000;
  const finalTimeoutMs = options.finalTimeoutMs ?? 120_000;

  return new Promise((resolve, reject) => {
    let settled = false;
    let startRequested = false;
    let startTimer: ReturnType<typeof setTimeout> | null = null;
    let finalTimer: ReturnType<typeof setTimeout> | null = null;

    const bytes = Buffer.from(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength);
    const chunks: string[] = [];
    for (let offset = 0; offset < bytes.length; offset += DICTATION_CHUNK_BYTES) {
      chunks.push(bytes.subarray(offset, offset + DICTATION_CHUNK_BYTES).toString('base64'));
    }

    const clearTimers = (): void => {
      if (startTimer) {
        clearTimeout(startTimer);
        startTimer = null;
      }
      if (finalTimer) {
        clearTimeout(finalTimer);
        finalTimer = null;
      }
    };
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimers();
      callback();
    };
    const fail = (error: KanbanError): void => finish(() => reject(error));
    const succeed = (text: string): void => finish(() => resolve({ text: text.trim() }));

    const resetFinalTimer = (ms: number): void => {
      if (finalTimer) clearTimeout(finalTimer);
      finalTimer = setTimeout(() => {
        fail(new KanbanError('DICTATION_TIMEOUT', 'OpenChamber took too long to transcribe the dictation.', 504));
      }, Math.max(1000, ms));
    };

    const sendChunks = (): void => {
      if (settled) return;
      resetFinalTimer(finalTimeoutMs);
      try {
        for (let seq = 0; seq < chunks.length; seq += 1) {
          ws.send(JSON.stringify({ type: 'chunk', dictationId, seq, audio: chunks[seq] }));
        }
        ws.send(JSON.stringify({ type: 'finish', dictationId, finalSeq: chunks.length - 1 }));
      } catch (error) {
        fail(new KanbanError('DICTATION_FAILED', `Could not send audio to OpenChamber: ${messageOf(error)}`, 502));
      }
    };

    ws.addEventListener('message', (event) => {
      if (settled) return;
      let message: unknown;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (!message || typeof message !== 'object') return;
      const record = message as Record<string, unknown>;

      if (record.type === 'ready') {
        if (startRequested) return;
        startRequested = true;
        startTimer = setTimeout(() => {
          fail(new KanbanError(
            'DICTATION_TIMEOUT',
            "OpenChamber's dictation service did not respond. Check that dictation is set up in OpenChamber Settings → Voice.",
            504,
          ));
        }, startTimeoutMs);
        try {
          ws.send(JSON.stringify({
            type: 'start',
            dictationId,
            format: DICTATION_FORMAT,
            options: dictationStartOptions(settings),
          }));
        } catch (error) {
          fail(new KanbanError('DICTATION_FAILED', `Could not start dictation in OpenChamber: ${messageOf(error)}`, 502));
        }
        return;
      }

      if (record.dictationId !== dictationId) return;

      if (record.type === 'ack') {
        if (startTimer) {
          clearTimeout(startTimer);
          startTimer = null;
        }
        if (finalTimer === null) sendChunks();
        return;
      }
      if (record.type === 'finish_accepted') {
        if (typeof record.timeoutMs === 'number' && Number.isFinite(record.timeoutMs)) {
          resetFinalTimer(record.timeoutMs + 5000);
        }
        return;
      }
      if (record.type === 'final') {
        succeed(typeof record.text === 'string' ? record.text : '');
        return;
      }
      if (record.type === 'error') {
        fail(mapOpenChamberDictationError(record));
      }
    });

    ws.addEventListener('error', () => {
      fail(new KanbanError(
        'DICTATION_UNAVAILABLE',
        "Couldn't reach OpenChamber's dictation service. Make sure OpenChamber is running and dictation is enabled in Settings → Voice.",
        503,
      ));
    });
    ws.addEventListener('close', () => {
      fail(new KanbanError('DICTATION_FAILED', 'OpenChamber closed the dictation connection before returning text.', 502));
    });
  });
}

/**
 * Transcribes 16 kHz mono PCM16 audio through OpenChamber's own local
 * dictation WebSocket (`/api/dictation/ws`), reusing the user's Voice settings
 * and speech model. OpenChamber 2.12 has no guest host transcription call, so
 * the service talks to the local desktop server on `desktopLocalPort`.
 */
export function createOpenChamberDictationTranscriber(
  options: OpenChamberDictationOptions = {},
): DictationTranscriber {
  return async (pcm16) => {
    if (pcm16.byteLength === 0) {
      throw new KanbanError('VALIDATION', 'Dictation audio is empty.', 400);
    }
    if (pcm16.byteLength % 2 !== 0) {
      throw new KanbanError('VALIDATION', 'Dictation audio must be 16-bit PCM.', 400);
    }

    const settingsPath = options.settingsPath ?? openChamberSettingsPath();
    const settings = await readOpenChamberDictationSettings(settingsPath);
    if (!settings.enabled) {
      throw new KanbanError('DICTATION_DISABLED', "Dictation is turned off in OpenChamber's Voice settings.", 409);
    }
    const port = await readOpenChamberLocalPort(settingsPath);
    if (port === null) {
      throw new KanbanError(
        'DICTATION_UNAVAILABLE',
        "OpenChamber's local desktop port is not available. Make sure OpenChamber is running.",
        503,
      );
    }

    const create = options.createWebSocket ?? defaultWebSocket;
    let ws: DictationWebSocket;
    try {
      ws = create(`ws://127.0.0.1:${port}/api/dictation/ws`);
    } catch (error) {
      throw new KanbanError(
        'DICTATION_UNAVAILABLE',
        `Couldn't connect to OpenChamber's dictation service: ${messageOf(error)}`,
        503,
      );
    }

    const dictationId = `dic_${randomUUID().replace(/-/g, '')}`;
    try {
      return await transcribeOverSocket(ws, dictationId, pcm16, settings, options);
    } finally {
      try {
        ws.close(1000, 'done');
      } catch {
        // already closed
      }
    }
  };
}
