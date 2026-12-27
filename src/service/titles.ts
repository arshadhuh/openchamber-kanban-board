import { openChamberSettingsPath, readOpenChamberLocalPort } from './defaults.ts';

export type SessionTitleRenameInput = {
  sessionId: string;
  directory: string | null;
  title: string;
};

export type SessionTitleRenamer = (input: SessionTitleRenameInput) => Promise<void>;

export type OpenChamberTitleRenamerOptions = {
  settingsPath?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

/**
 * Renames a linked OpenChamber session through OpenCode's session update route
 * (proxied by OpenChamber's local desktop API). Sends the same encoded
 * `x-opencode-directory` header OpenChamber's own client uses so the session is
 * routed to the right project instance.
 */
export function createOpenChamberSessionRenamer(
  options: OpenChamberTitleRenamerOptions = {},
): SessionTitleRenamer {
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;

  return async ({ sessionId, directory, title }) => {
    const port = await readOpenChamberLocalPort(options.settingsPath ?? openChamberSettingsPath());
    if (port === null) {
      throw new Error('OpenChamber desktop port is not available in settings.json.');
    }

    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (directory) headers['x-opencode-directory'] = encodeURIComponent(directory);

    const url = `http://127.0.0.1:${port}/api/session/${encodeURIComponent(sessionId)}`;
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ title }),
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
