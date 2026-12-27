import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { KanbanError } from '../shared/domain.ts';

export type FolderPickResult =
  | { status: 'picked'; path: string }
  | { status: 'cancelled' };

export type FolderPicker = (options: { signal?: AbortSignal }) => Promise<FolderPickResult>;

export type PickPollResult =
  | { status: 'pending' }
  | { status: 'picked'; path: string }
  | { status: 'cancelled' };

type PickJobStatus = 'pending' | 'picked' | 'cancelled' | 'failed';

type PickJob = {
  id: string;
  status: PickJobStatus;
  path?: string;
  error?: string;
  createdAt: number;
  finishedAt?: number;
  controller: AbortController;
  waiters: Set<() => void>;
};

export type ProjectPickerManagerOptions = {
  pickFolder?: FolderPicker;
  /** How long a poll request waits for the dialog before answering pending. */
  pollWaitMs?: number;
};

export type ProcessResult = {
  code: number | null;
  stdout: string;
  stderr: string;
  notFound: boolean;
  aborted: boolean;
  failure: string | null;
};

export type ProcessRunner = (
  command: string,
  args: string[],
  options?: { signal?: AbortSignal },
) => Promise<ProcessResult>;

export type NativeFolderPickerOptions = {
  platform?: NodeJS.Platform;
  signal?: AbortSignal;
  run?: ProcessRunner;
};

const DEFAULT_POLL_WAIT_MS = 10_000;
const FINISHED_JOB_TTL_MS = 10 * 60 * 1000;
const PICKER_TITLE = 'Select project folder';

const WINDOWS_PICKER_CSHARP = String.raw`
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class KanbanFolderPicker {
  private const uint FOS_PICKFOLDERS = 0x00000020;
  private const uint FOS_FORCEFILESYSTEM = 0x00000040;
  private const uint FOS_PATHMUSTEXIST = 0x00000800;
  private const uint FOS_NOCHANGEDIR = 0x00000008;
  private const uint SIGDN_FILESYSPATH = 0x80058000;
  private const int ERROR_CANCELLED = unchecked((int)0x800704C7);

  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IFileDialog {
    [PreserveSig] int Show(IntPtr parent);
    void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
    void SetFileTypeIndex(uint iFileType);
    void GetFileTypeIndex(out uint piFileType);
    void Advise(IntPtr pfde, out uint pdwCookie);
    void Unadvise(uint dwCookie);
    void SetOptions(uint fos);
    void GetOptions(out uint pfos);
    void SetDefaultFolder(IShellItem psi);
    void SetFolder(IShellItem psi);
    void GetFolder(out IShellItem ppsi);
    void GetCurrentSelection(out IShellItem ppsi);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
    void GetResult(out IShellItem ppsi);
    void AddPlace(IShellItem psi, int fdap);
    void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);
    void Close(int hr);
    void SetClientGuid(ref Guid guid);
    void ClearClientData();
    void SetFilter(IntPtr pFilter);
  }

  [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IShellItem {
    void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem ppsi);
    void GetDisplayName(uint sigdnName, out IntPtr ppszName);
    void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
    void Compare(IShellItem psi, uint hint, out int piOrder);
  }

  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  public static string Pick(string title) {
    IntPtr owner = GetForegroundWindow();
    try {
      foreach (Process process in Process.GetProcessesByName("OpenChamber")) {
        if (process.MainWindowHandle != IntPtr.Zero) {
          owner = process.MainWindowHandle;
          break;
        }
      }
    } catch {
      // Fall back to the foreground window below.
    }
    return PickWithOwner(title, owner);
  }

  public static string PickWithOwner(string title, IntPtr owner) {
    IFileDialog dialog = null;
    IShellItem item = null;
    try {
      Type type = Type.GetTypeFromCLSID(new Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7"));
      dialog = (IFileDialog)Activator.CreateInstance(type);
      uint options;
      dialog.GetOptions(out options);
      dialog.SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR);
      if (!string.IsNullOrEmpty(title)) dialog.SetTitle(title);
      int hr = dialog.Show(owner);
      if (hr == ERROR_CANCELLED) return null;
      if (hr != 0) Marshal.ThrowExceptionForHR(hr);
      dialog.GetResult(out item);
      IntPtr pszPath;
      item.GetDisplayName(SIGDN_FILESYSPATH, out pszPath);
      try {
        return Marshal.PtrToStringUni(pszPath);
      } finally {
        if (pszPath != IntPtr.Zero) Marshal.FreeCoTaskMem(pszPath);
      }
    } finally {
      if (item != null) Marshal.ReleaseComObject(item);
      if (dialog != null) Marshal.ReleaseComObject(dialog);
    }
  }
}
`;

const WINDOWS_PICKER_SCRIPT = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$title = '${PICKER_TITLE}'
$source = @'
${WINDOWS_PICKER_CSHARP}
'@
$picked = $null
try {
  Add-Type -TypeDefinition $source -Language CSharp
  $picked = [KanbanFolderPicker]::Pick($title)
} catch {
  try {
    Add-Type -AssemblyName System.Windows.Forms
    $fallback = New-Object System.Windows.Forms.FolderBrowserDialog
    $fallback.Description = $title
    $fallback.ShowNewFolderButton = $true
    if ($fallback.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $picked = $fallback.SelectedPath }
  } catch {
    $message = $_.Exception.Message -replace '[\\r\\n]+', ' '
    [Console]::Error.WriteLine($message)
    exit 1
  }
}
if ($null -eq $picked -or $picked.Trim().Length -eq 0) {
  [Console]::Out.WriteLine('CANCELLED')
  exit 0
}
[Console]::Out.WriteLine('PICKED:' + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($picked)))
exit 0
`;

export class ProjectPickerManager {
  private readonly pickFolder: FolderPicker;
  private readonly pollWaitMs: number;
  private readonly jobs = new Map<string, PickJob>();
  private activeId: string | null = null;
  private closed = false;

  constructor(options: ProjectPickerManagerOptions = {}) {
    this.pickFolder = options.pickFolder ?? pickNativeFolder;
    this.pollWaitMs = options.pollWaitMs ?? DEFAULT_POLL_WAIT_MS;
  }

  start(): { pickId: string } {
    if (this.closed) {
      throw new KanbanError('SERVICE_SHUTTING_DOWN', 'The Kanban service is shutting down.', 503);
    }
    if (this.activeId) {
      const active = this.jobs.get(this.activeId);
      if (active && active.status === 'pending') {
        throw new KanbanError('PICKER_IN_FLIGHT', 'A folder picker is already open. Finish or cancel it first.', 409);
      }
      this.activeId = null;
    }
    this.prune();

    const job: PickJob = {
      id: `pick_${randomUUID()}`,
      status: 'pending',
      createdAt: Date.now(),
      controller: new AbortController(),
      waiters: new Set(),
    };
    this.jobs.set(job.id, job);
    this.activeId = job.id;

    const settle = (
      next:
        | { status: 'picked'; path: string }
        | { status: 'cancelled' }
        | { status: 'failed'; error: string },
    ): void => {
      if (job.status !== 'pending') return;
      job.status = next.status;
      if (next.status === 'picked') job.path = next.path;
      if (next.status === 'failed') job.error = next.error;
      job.finishedAt = Date.now();
      if (this.activeId === job.id) this.activeId = null;
      const waiters = [...job.waiters];
      job.waiters.clear();
      for (const wake of waiters) wake();
    };

    void this.pickFolder({ signal: job.controller.signal }).then(
      (result) => {
        if (result.status === 'cancelled') {
          settle({ status: 'cancelled' });
          return;
        }
        const path = result.path.trim();
        if (path) settle({ status: 'picked', path });
        else settle({ status: 'failed', error: "The folder picker didn't return a folder." });
      },
      (error) => {
        if (job.controller.signal.aborted || this.closed) {
          settle({ status: 'cancelled' });
          return;
        }
        settle({ status: 'failed', error: pickerErrorMessage(error) });
      },
    );

    return { pickId: job.id };
  }

  async poll(pickId: string): Promise<PickPollResult> {
    const job = this.jobs.get(pickId);
    if (!job) throw new KanbanError('NOT_FOUND', 'Folder picker session not found.', 404);

    if (job.status === 'pending') {
      await new Promise<void>((resolve) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const wake = (): void => {
          if (settled) return;
          settled = true;
          if (timer !== undefined) clearTimeout(timer);
          job.waiters.delete(wake);
          resolve();
        };
        timer = setTimeout(wake, this.pollWaitMs);
        job.waiters.add(wake);
      });
    }

    if (job.status === 'pending') return { status: 'pending' };
    this.jobs.delete(pickId);
    if (job.status === 'failed') {
      throw new KanbanError('PROJECT_PICK_FAILED', job.error || "Couldn't open the folder picker.", 502);
    }
    if (job.status === 'picked') return { status: 'picked', path: job.path ?? '' };
    return { status: 'cancelled' };
  }

  shutdown(): void {
    this.closed = true;
    const jobs = [...this.jobs.values()];
    this.jobs.clear();
    this.activeId = null;
    for (const job of jobs) {
      if (job.status === 'pending') {
        job.status = 'cancelled';
        job.finishedAt = Date.now();
        job.controller.abort();
      }
      const waiters = [...job.waiters];
      job.waiters.clear();
      for (const wake of waiters) wake();
    }
  }

  private prune(): void {
    const cutoff = Date.now() - FINISHED_JOB_TTL_MS;
    for (const [id, job] of this.jobs) {
      if (job.status !== 'pending' && (job.finishedAt ?? job.createdAt) < cutoff) {
        this.jobs.delete(id);
      }
    }
  }
}

function pickerErrorMessage(error: unknown): string {
  const message = (error instanceof Error ? error.message : String(error ?? '')).trim();
  if (!message) return "Couldn't open the folder picker.";
  return message.length > 300 ? `${message.slice(0, 297)}...` : message;
}

function abortedError(): Error {
  const error = new Error('Folder picker cancelled.');
  error.name = 'AbortError';
  return error;
}

function cleanProcessMessage(text: string): string {
  const cleaned = text
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > 220 ? `${cleaned.slice(0, 217)}...` : cleaned;
}

export function parseWindowsPickerOutput(stdout: string): FolderPickResult | null {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!;
    if (!line.startsWith('PICKED:')) continue;
    const encoded = line.slice('PICKED:'.length).trim();
    if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
    const path = Buffer.from(encoded, 'base64').toString('utf8').trim();
    return path ? { status: 'picked', path } : null;
  }
  return lines.includes('CANCELLED') ? { status: 'cancelled' } : null;
}

function runProcess(
  command: string,
  args: string[],
  options: { signal?: AbortSignal } = {},
): Promise<ProcessResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let child: ChildProcess;

    const finish = (result: ProcessResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    try {
      child = spawn(command, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch (error) {
      const failure = error as NodeJS.ErrnoException;
      finish({
        code: null,
        stdout: '',
        stderr: '',
        notFound: failure.code === 'ENOENT',
        aborted: failure.name === 'AbortError',
        failure: failure.message || String(error),
      });
      return;
    }

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (stdout.length < 64 * 1024) stdout += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < 64 * 1024) stderr += chunk;
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      finish({
        code: null,
        stdout,
        stderr,
        notFound: error.code === 'ENOENT',
        aborted: error.name === 'AbortError',
        failure: error.message || String(error),
      });
    });
    child.once('close', (code) => {
      finish({ code, stdout, stderr, notFound: false, aborted: false, failure: null });
    });
  });
}

function windowsPowerShellPath(): string {
  const root = process.env.SystemRoot || process.env.windir;
  if (root) {
    const candidate = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    if (existsSync(candidate)) return candidate;
  }
  return 'powershell.exe';
}

async function pickWindowsFolder(signal: AbortSignal | undefined, run: ProcessRunner): Promise<FolderPickResult> {
  const encoded = Buffer.from(WINDOWS_PICKER_SCRIPT, 'utf16le').toString('base64');
  const result = await run(
    windowsPowerShellPath(),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { signal },
  );
  if (result.aborted) throw abortedError();
  const parsed = parseWindowsPickerOutput(result.stdout);
  if (parsed) return parsed;
  const detail = cleanProcessMessage(result.stderr) || cleanProcessMessage(result.failure ?? '');
  throw new Error(detail ? `Couldn't open the folder picker: ${detail}` : "Couldn't open the folder picker.");
}

async function pickMacFolder(signal: AbortSignal | undefined, run: ProcessRunner): Promise<FolderPickResult> {
  const result = await run(
    'osascript',
    ['-e', `POSIX path of (choose folder with prompt "${PICKER_TITLE}")`],
    { signal },
  );
  if (result.aborted) throw abortedError();
  if (result.notFound) throw new Error("Couldn't open the folder picker: osascript is not available.");
  if (result.code === 0) {
    const path = result.stdout.trim();
    if (path) return { status: 'picked', path };
  }
  const detail = cleanProcessMessage(result.stderr) || cleanProcessMessage(result.failure ?? '');
  if (/user cancel|\(-128\)|execution was stopped/i.test(detail)) return { status: 'cancelled' };
  throw new Error(detail ? `Couldn't open the folder picker: ${detail}` : "Couldn't open the folder picker.");
}

async function pickLinuxFolder(signal: AbortSignal | undefined, run: ProcessRunner): Promise<FolderPickResult> {
  const home = process.env.HOME || process.env.USERPROFILE || '.';
  const pickers: Array<{ command: string; args: string[] }> = [
    { command: 'zenity', args: ['--file-selection', '--directory', `--title=${PICKER_TITLE}`] },
    { command: 'kdialog', args: ['--getexistingdirectory', home, '--title', PICKER_TITLE] },
  ];
  for (const picker of pickers) {
    const result = await run(picker.command, picker.args, { signal });
    if (result.aborted) throw abortedError();
    if (result.notFound) continue;
    if (result.code === 0) {
      const path = result.stdout.trim();
      if (path) return { status: 'picked', path };
    }
    const detail = cleanProcessMessage(result.stderr) || cleanProcessMessage(result.failure ?? '');
    if (result.code === 1 && !detail) return { status: 'cancelled' };
    throw new Error(detail ? `Couldn't open the folder picker: ${detail}` : "Couldn't open the folder picker.");
  }
  throw new Error("Couldn't open the folder picker: install zenity or kdialog to choose a folder.");
}

export async function pickNativeFolder(options: NativeFolderPickerOptions = {}): Promise<FolderPickResult> {
  const platform = options.platform ?? process.platform;
  const run = options.run ?? runProcess;
  if (platform === 'win32') return pickWindowsFolder(options.signal, run);
  if (platform === 'darwin') return pickMacFolder(options.signal, run);
  return pickLinuxFolder(options.signal, run);
}
