import { describe, expect, test } from 'bun:test';

import { parseOpenChamberSettings } from '../src/service/defaults.ts';

describe('OpenChamber defaults parsing', () => {
  test('reads defaultModel, defaultVariant, and defaultAgent from settings', () => {
    const parsed = parseOpenChamberSettings(
      JSON.stringify({
        defaultModel: ' openrouter/deepseek/deepseek-v4.1-flash-1214 ',
        defaultVariant: '  max  ',
        defaultAgent: '  build  ',
      }),
    );
    expect(parsed).toEqual({
      model: 'openrouter/deepseek/deepseek-v4.1-flash-1214',
      variant: 'max',
      agent: 'build',
    });
  });

  test('missing, blank, non-string, or malformed settings fall back to nulls', () => {
    const empty = { model: null, variant: null, agent: null };
    expect(parseOpenChamberSettings('{}')).toEqual(empty);
    expect(parseOpenChamberSettings(JSON.stringify({ defaultModel: '   ', defaultVariant: 7, defaultAgent: 42 }))).toEqual(empty);
    expect(parseOpenChamberSettings('null')).toEqual(empty);
    expect(parseOpenChamberSettings('[]')).toEqual(empty);
    expect(parseOpenChamberSettings('{bad json')).toEqual(empty);
  });
});
