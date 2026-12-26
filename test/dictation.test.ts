import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  parseOpenChamberDictationSettings,
  type OpenChamberDictationSettings,
} from '../src/service/defaults.ts';
import {
  DICTATION_FORMAT,
  createOpenChamberDictationTranscriber,
  dictationStartOptions,
  type DictationWebSocket,
} from '../src/service/dictation.ts';

type SocketMessage = Record<string, unknown> & { type?: string };

class FakeWebSocket implements DictationWebSocket {
  readonly url: string;
  readonly sent: SocketMessage[] = [];
  closed = false;
  closeCode: number | null = null;
  private readonly listeners = new Map<string, Array<(event: { data?: unknown }) => void>>();
  private readonly onSend: (socket: FakeWebSocket, message: SocketMessage) => void;

  constructor(url: string, onSend: (socket: FakeWebSocket, message: SocketMessage) => void) {
    this.url = url;
    this.onSend = onSend;
    queueMicrotask(() => this.emit('message', { data: JSON.stringify({ type: 'ready', opencodeVoice: true }) }));
  }

  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  send(data: string): void {
    const message = JSON.parse(data) as SocketMessage;
    this.sent.push(message);
    this.onSend(this, message);
  }

  close(code?: number, reason?: string): void {
    this.closed = true;
    this.closeCode = code ?? null;
    this.emit('close', { data: reason });
  }

  emit(type: string, event: { data?: unknown }): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  push(message: Record<string, unknown>): void {
    this.emit('message', { data: JSON.stringify(message) });
  }
}

async function tempSettings(settings: Record<string, unknown> | string): Promise<{ dir: string; path: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'kanban-dictation-test-'));
  const path = join(dir, 'settings.json');
  await writeFile(path, typeof settings === 'string' ? settings : JSON.stringify(settings), 'utf8');
  return { dir, path };
}

function pcmBytes(byteLength: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(byteLength));
  for (let index = 0; index < byteLength; index += 1) bytes[index] = (index * 37) % 256;
  return bytes;
}

describe('OpenChamber dictation settings parsing', () => {
  test('reads provider, language, local model, and correction flags', () => {
    expect(parseOpenChamberDictationSettings(JSON.stringify({
      dictationEnabled: true,
      sttProvider: 'local',
      sttLanguage: ' en ',
      sttLocalModel: ' parakeet-tdt-0.6b-v2-int8 ',
      sttCorrectTranscript: true,
    }))).toEqual({
      enabled: true,
      provider: 'local',
      language: 'en',
      localModel: 'parakeet-tdt-0.6b-v2-int8',
      vocabulary: null,
      opencodeModel: null,
      serverUrl: null,
      serverModel: null,
      endpointPath: null,
      keyProvider: null,
      prompt: null,
      correctTranscript: true,
    });
  });

  test('normalizes provider aliases and falls back to local defaults', () => {
    expect(parseOpenChamberDictationSettings(JSON.stringify({ sttProvider: 'server', sttServerUrl: ' http://stt ', sttModel: 'whisper' }))).toMatchObject({
      enabled: true,
      provider: 'openai-compatible',
      serverUrl: 'http://stt',
      serverModel: 'whisper',
    });
    expect(parseOpenChamberDictationSettings(JSON.stringify({ sttProvider: 'browser' }))).toMatchObject({ provider: 'local' });
    expect(parseOpenChamberDictationSettings(JSON.stringify({ sttProvider: 'opencode', sttOpencodeModel: 'openrouter/whisper' }))).toMatchObject({
      provider: 'opencode',
      opencodeModel: 'openrouter/whisper',
    });
    expect(parseOpenChamberDictationSettings(JSON.stringify({ dictationEnabled: false }))).toMatchObject({ enabled: false });
    for (const bad of ['null', '[]', '{bad json', '']) {
      expect(parseOpenChamberDictationSettings(bad)).toEqual({
        enabled: true,
        provider: 'local',
        language: null,
        localModel: null,
        vocabulary: null,
        opencodeModel: null,
        serverUrl: null,
        serverModel: null,
        endpointPath: null,
        keyProvider: null,
        prompt: null,
        correctTranscript: false,
      });
    }
  });

  test('builds start options matching the OpenChamber dictation client', () => {
    const base: OpenChamberDictationSettings = parseOpenChamberDictationSettings(JSON.stringify({
      sttProvider: 'local',
      sttLanguage: 'en',
      sttLocalModel: 'parakeet-tdt-0.6b-v2-int8',
      sttCorrectTranscript: true,
    }));
    expect(dictationStartOptions(base)).toEqual({
      provider: 'local',
      language: 'en',
      correct: true,
      localModel: 'parakeet-tdt-0.6b-v2-int8',
    });
    expect(dictationStartOptions({
      ...base,
      provider: 'opencode',
      opencodeModel: 'openrouter/openai/whisper-large-v3-turbo',
      prompt: 'Kanban board terms',
      correctTranscript: false,
    })).toEqual({
      provider: 'opencode',
      language: 'en',
      opencode: { model: 'openrouter/openai/whisper-large-v3-turbo', prompt: 'Kanban board terms' },
    });
    expect(dictationStartOptions({
      ...base,
      provider: 'openai-compatible',
      serverUrl: 'http://127.0.0.1:9000',
      serverModel: 'whisper-1',
      endpointPath: '/v1/audio/transcriptions',
      keyProvider: 'openai',
      prompt: 'terms',
    })).toEqual({
      provider: 'openai-compatible',
      language: 'en',
      correct: true,
      openaiCompatible: {
        baseUrl: 'http://127.0.0.1:9000',
        model: 'whisper-1',
        endpointPath: '/v1/audio/transcriptions',
        keyProvider: 'openai',
        prompt: 'terms',
      },
    });
  });
});

describe('OpenChamber dictation transcriber', () => {
  test('streams PCM chunks over the local dictation socket and returns final text', async () => {
    const settings = await tempSettings({
      desktopLocalPort: 57123,
      dictationEnabled: true,
      sttProvider: 'local',
      sttLanguage: 'en',
      sttLocalModel: 'parakeet-tdt-0.6b-v2-int8',
    });
    const audio = pcmBytes(13_000); // three chunks at 6400 bytes
    let socket: FakeWebSocket | null = null;
    const receivedChunks: string[] = [];
    const transcriber = createOpenChamberDictationTranscriber({
      settingsPath: settings.path,
      createWebSocket: (url) => {
        socket = new FakeWebSocket(url, (ws, message) => {
          if (message.type === 'start') {
            ws.push({ type: 'ack', dictationId: message.dictationId, ackSeq: -1 });
            return;
          }
          if (message.type === 'chunk') {
            const audioBase64 = String(message.audio ?? '');
            receivedChunks[Number(message.seq)] = audioBase64;
            return;
          }
          if (message.type === 'finish') {
            ws.push({ type: 'finish_accepted', dictationId: message.dictationId, timeoutMs: 5_000 });
            ws.push({ type: 'final', dictationId: message.dictationId, text: '  Add a voice button  ' });
          }
        });
        return socket;
      },
    });

    try {
      const result = await transcriber(audio);
      expect(result).toEqual({ text: 'Add a voice button' });
      expect(socket).not.toBeNull();
      expect(socket!.url).toBe('ws://127.0.0.1:57123/api/dictation/ws');
      const start = socket!.sent.find((message) => message.type === 'start');
      expect(start).toMatchObject({
        format: DICTATION_FORMAT,
        options: { provider: 'local', language: 'en', localModel: 'parakeet-tdt-0.6b-v2-int8' },
      });
      expect(receivedChunks).toHaveLength(3);
      const joined = Buffer.concat(receivedChunks.map((chunk) => Buffer.from(chunk, 'base64')));
      expect(new Uint8Array(joined)).toEqual(audio);
      const finish = socket!.sent.find((message) => message.type === 'finish');
      expect(finish?.finalSeq).toBe(2);
      expect(socket!.closed).toBe(true);
    } finally {
      await rm(settings.dir, { recursive: true, force: true });
    }
  });

  test('maps OpenChamber model download errors and refuses invalid audio', async () => {
    const settings = await tempSettings({
      desktopLocalPort: 57123,
      sttProvider: 'local',
      sttLocalModel: 'parakeet-tdt-0.6b-v2-int8',
    });
    const transcriber = createOpenChamberDictationTranscriber({
      settingsPath: settings.path,
      createWebSocket: (url) => new FakeWebSocket(url, (ws, message) => {
        if (message.type === 'start') {
          ws.push({
            type: 'error',
            dictationId: message.dictationId,
            error: 'Dictation model is downloading',
            retryable: true,
            reasonCode: 'model_download_in_progress',
          });
        }
      }),
    });
    try {
      await expect(transcriber(pcmBytes(100))).rejects.toMatchObject({
        code: 'DICTATION_MODEL_DOWNLOADING',
        status: 503,
        message: expect.stringMatching(/still downloading/i),
      });
      await expect(transcriber(new Uint8Array(0))).rejects.toMatchObject({ code: 'VALIDATION', status: 400 });
      await expect(transcriber(pcmBytes(3))).rejects.toMatchObject({ code: 'VALIDATION', status: 400 });
    } finally {
      await rm(settings.dir, { recursive: true, force: true });
    }
  });

  test('fails clearly when dictation is disabled or no desktop port exists', async () => {
    const disabled = await tempSettings({ desktopLocalPort: 57123, dictationEnabled: false });
    try {
      let called = false;
      const transcriber = createOpenChamberDictationTranscriber({
        settingsPath: disabled.path,
        createWebSocket: () => {
          called = true;
          throw new Error('should not connect');
        },
      });
      await expect(transcriber(pcmBytes(100))).rejects.toMatchObject({
        code: 'DICTATION_DISABLED',
        status: 409,
        message: expect.stringMatching(/turned off/i),
      });
      expect(called).toBe(false);
    } finally {
      await rm(disabled.dir, { recursive: true, force: true });
    }

    const missing = await tempSettings({});
    try {
      const transcriber = createOpenChamberDictationTranscriber({
        settingsPath: missing.path,
        createWebSocket: () => {
          throw new Error('should not connect');
        },
      });
      await expect(transcriber(pcmBytes(100))).rejects.toMatchObject({
        code: 'DICTATION_UNAVAILABLE',
        status: 503,
        message: expect.stringMatching(/desktop port/i),
      });
    } finally {
      await rm(missing.dir, { recursive: true, force: true });
    }
  });

  test('maps socket errors and missing WebSocket support', async () => {
    const settings = await tempSettings({ desktopLocalPort: 57123, sttProvider: 'local' });
    try {
      const failing = createOpenChamberDictationTranscriber({
        settingsPath: settings.path,
        createWebSocket: (url) => {
          const socket = new FakeWebSocket(url, () => undefined);
          queueMicrotask(() => socket.emit('error', {}));
          return socket;
        },
      });
      await expect(failing(pcmBytes(100))).rejects.toMatchObject({
        code: 'DICTATION_UNAVAILABLE',
        status: 503,
        message: expect.stringMatching(/dictation service/i),
      });

      const notConfigured = createOpenChamberDictationTranscriber({
        settingsPath: settings.path,
        createWebSocket: (url) => new FakeWebSocket(url, (ws, message) => {
          if (message.type === 'start') {
            ws.push({
              type: 'error',
              dictationId: message.dictationId,
              error: 'Dictation STT not configured',
              retryable: false,
              reasonCode: 'stt_not_configured',
            });
          }
        }),
      });
      await expect(notConfigured(pcmBytes(100))).rejects.toMatchObject({
        code: 'DICTATION_NOT_CONFIGURED',
        status: 409,
        message: expect.stringMatching(/not configured/i),
      });
    } finally {
      await rm(settings.dir, { recursive: true, force: true });
    }
  });
});
