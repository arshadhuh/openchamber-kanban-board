import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  modelCatalogKey,
  parseOpenChamberModelCatalog,
  readOpenChamberModelCatalog,
} from '../src/service/models.ts';

describe('OpenChamber model catalog parsing', () => {
  test('maps provider/model keys to variant IDs from arrays, records, and empty lists', () => {
    const parsed = parseOpenChamberModelCatalog(
      {
        data: [
          {
            providerID: 'openrouter',
            modelID: 'deepseek/deepseek-v4.1-flash-1214',
            variants: [{ id: 'none' }, { id: 'low' }, { id: 'low' }, { id: 'high' }, { id: 'max' }],
          },
          {
            providerID: 'opencode-go',
            id: 'deepseek-v4.1-flash',
            variants: { high: {}, max: {} },
          },
          { providerID: 'openrouter', id: 'plain-model', variants: [] },
          { providerID: 'openrouter', id: 'no-variants-field' },
          { providerID: 'openrouter', id: 'long-variant', variants: [{ id: 'x'.repeat(65) }, { id: 'low' }] },
          { id: 'missing-provider', variants: [{ id: 'low' }] },
          { providerID: 'missing-model' },
          { providerID: 'openrouter', id: 'mixed', variants: ['low', { name: 'high' }, 42, null] },
          null,
        ],
      },
      { data: { providerID: 'openrouter', id: 'deepseek/deepseek-v4.1-flash-1214' } },
    );

    expect(parsed.defaultModel).toBe('openrouter/deepseek/deepseek-v4.1-flash-1214');
    expect(parsed.variants[modelCatalogKey('openrouter', 'deepseek/deepseek-v4.1-flash-1214')]).toEqual([
      'none',
      'low',
      'high',
      'max',
    ]);
    expect(parsed.variants[modelCatalogKey('opencode-go', 'deepseek-v4.1-flash')]).toEqual(['high', 'max']);
    expect(parsed.variants[modelCatalogKey('openrouter', 'plain-model')]).toEqual([]);
    expect(parsed.variants[modelCatalogKey('openrouter', 'no-variants-field')]).toEqual([]);
    expect(parsed.variants[modelCatalogKey('openrouter', 'long-variant')]).toEqual(['low']);
    expect(parsed.variants[modelCatalogKey('openrouter', 'mixed')]).toEqual(['low', 'high']);
    expect(Object.keys(parsed.variants)).toHaveLength(6);
  });

  test('tolerates missing or malformed payloads', () => {
    expect(parseOpenChamberModelCatalog(null, null)).toEqual({ defaultModel: null, variants: {} });
    expect(parseOpenChamberModelCatalog({}, {})).toEqual({ defaultModel: null, variants: {} });
    expect(parseOpenChamberModelCatalog({ data: 'nope' }, { data: { id: 'x' } })).toEqual({
      defaultModel: null,
      variants: {},
    });
  });
});

describe('OpenChamber model catalog reader', () => {
  test('reads /api/model and /api/model/default from the OpenChamber desktop port', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kanban-models-'));
    try {
      const settingsPath = join(dir, 'settings.json');
      await writeFile(settingsPath, JSON.stringify({ desktopLocalPort: 43123 }), 'utf8');
      const calls: string[] = [];
      const fetchImpl = (async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.endsWith('/api/model')) {
          return new Response(
            JSON.stringify({
              data: [{ providerID: 'openrouter', id: 'deepseek/deepseek-v4.1-flash-1214', variants: [{ id: 'low' }] }],
            }),
            { status: 200 },
          );
        }
        if (url.endsWith('/api/model/default')) {
          return new Response(
            JSON.stringify({ data: { providerID: 'openrouter', id: 'deepseek/deepseek-v4.1-flash-1214' } }),
            { status: 200 },
          );
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch;

      const catalog = await readOpenChamberModelCatalog({ settingsPath, fetch: fetchImpl });
      expect(calls.sort()).toEqual([
        'http://127.0.0.1:43123/api/model',
        'http://127.0.0.1:43123/api/model/default',
      ]);
      expect(catalog).toEqual({
        defaultModel: 'openrouter/deepseek/deepseek-v4.1-flash-1214',
        variants: { 'openrouter/deepseek/deepseek-v4.1-flash-1214': ['low'] },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('keeps the model list when the default-model request fails, and rejects missing port or model errors', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kanban-models-'));
    try {
      const settingsPath = join(dir, 'settings.json');
      await writeFile(settingsPath, JSON.stringify({ desktopLocalPort: 43124 }), 'utf8');
      const fetchImpl = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/model')) {
          return new Response(JSON.stringify({ data: [{ providerID: 'p', id: 'm', variants: [] }] }), { status: 200 });
        }
        return new Response('no default', { status: 500 });
      }) as typeof fetch;

      expect(await readOpenChamberModelCatalog({ settingsPath, fetch: fetchImpl })).toEqual({
        defaultModel: null,
        variants: { 'p/m': [] },
      });

      const failingFetch = (async () => new Response('down', { status: 503 })) as unknown as typeof fetch;
      await expect(readOpenChamberModelCatalog({ settingsPath, fetch: failingFetch })).rejects.toThrow('HTTP 503');

      const missingPort = join(dir, 'missing.json');
      await expect(readOpenChamberModelCatalog({ settingsPath: missingPort, fetch: fetchImpl })).rejects.toThrow(
        'desktop port',
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
