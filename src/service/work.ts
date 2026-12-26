import { openChamberSettingsPath, readOpenChamberLocalPort } from './defaults.ts';

export type SessionWorkDoneInput = {
  sessionId: string;
  directory: string | null;
  doneAt: number;
};

export type SessionWorkMarker = (input: SessionWorkDoneInput) => Promise<void>;

export type OpenChamberWorkMarkerOptions = {
  settingsPath?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

export function sessionWorkDoneBody(doneAt: number): Record<string, unknown> {
  return {
    patch: {
      openchamber: {
        work: {
          state: 'done',
          doneAt,
          suggestDoneAt: null,
        },
      },
    },
  };
}

/**
 * Marks a linked session as done in OpenChamber's built-in "In work" list by
 * writing the same `openchamber.work` metadata the sidebar's "Mark done"
 * action writes. OpenChamber 2.12 has no guest host call for this, so it uses
 * the local desktop server on `desktopLocalPort` from OpenChamber's settings.
 */
export function createOpenChamberWorkMarker(options: OpenChamberWorkMarkerOptions = {}): SessionWorkMarker {
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;

  return async ({ sessionId, directory, doneAt }) => {
    const port = await readOpenChamberLocalPort(options.settingsPath ?? openChamberSettingsPath());
    if (port === null) {
      throw new Error('OpenChamber desktop port is not available in settings.json.');
    }

    const body = sessionWorkDoneBody(doneAt);
    if (directory) body.directory = directory;

    const url = `http://127.0.0.1:${port}/api/openchamber/sessions/${encodeURIComponent(sessionId)}/metadata`;
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new Error(`OpenChamber's local API is unreachable: ${error instanceof Error ? error.message : String(error)}`);
    }

    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).trim().slice(0, 200);
      throw new Error(`OpenChamber answered HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
    }
    await response.text().catch(() => '');
  };
}
