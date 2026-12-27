import { describe, expect, test } from 'bun:test';

import { KanbanError } from '../src/shared/domain.ts';
import {
  ProjectPickerManager,
  parseWindowsPickerOutput,
  pickNativeFolder,
  type FolderPickResult,
  type ProcessResult,
  type ProcessRunner,
} from '../src/service/project-picker.ts';

function processResult(partial: Partial<ProcessResult>): ProcessResult {
  return {
    code: 0,
    stdout: '',
    stderr: '',
    notFound: false,
    aborted: false,
    failure: null,
    ...partial,
  };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function encodedPath(path: string): string {
  return `PICKED:${Buffer.from(path, 'utf8').toString('base64')}`;
}

describe('native folder picker commands', () => {
  test('Windows runs PowerShell hidden, decodes UTF-8 paths, and handles cancellation', async () => {
    const calls: Array<{ command: string; args: string[] }> = [];
    const run: ProcessRunner = async (command, args) => {
      calls.push({ command, args });
      return processResult({ stdout: `${encodedPath('C:\\Projects\\Café 项目')}\r\n` });
    };
    const picked = await pickNativeFolder({ platform: 'win32', run });
    expect(picked).toEqual({ status: 'picked', path: 'C:\\Projects\\Café 项目' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.command.toLowerCase()).toContain('powershell.exe');
    expect(calls[0]!.args).toContain('-EncodedCommand');
    expect(calls[0]!.args).toContain('-STA');
    const encodedIndex = calls[0]!.args.indexOf('-EncodedCommand');
    const script = Buffer.from(calls[0]!.args[encodedIndex + 1]!, 'base64').toString('utf16le');
    expect(script).toContain('KanbanFolderPicker');
    expect(script).toContain('FOS_PICKFOLDERS');
    expect(script).toContain('Select project folder');

    const cancelled = await pickNativeFolder({
      platform: 'win32',
      run: async () => processResult({ stdout: 'CANCELLED\r\n' }),
    });
    expect(cancelled).toEqual({ status: 'cancelled' });
  });

  test('Windows reports picker failures and ignores malformed output', async () => {
    await expect(
      pickNativeFolder({
        platform: 'win32',
        run: async () => processResult({ code: 1, stderr: 'Access denied\r\n' }),
      }),
    ).rejects.toThrow("Couldn't open the folder picker: Access denied");

    await expect(
      pickNativeFolder({
        platform: 'win32',
        run: async () => processResult({ stdout: 'PICKED:***\n', code: 0 }),
      }),
    ).rejects.toThrow("Couldn't open the folder picker.");

    expect(parseWindowsPickerOutput('PICKED:***')).toBeNull();
    expect(parseWindowsPickerOutput('')).toBeNull();
    expect(parseWindowsPickerOutput(encodedPath(''))).toBeNull();
  });

  test('macOS uses osascript choose folder and treats cancel as cancellation', async () => {
    const calls: Array<{ command: string; args: string[] }> = [];
    const run: ProcessRunner = async (command, args) => {
      calls.push({ command, args });
      return processResult({ stdout: '/Users/me/Projects/new-app\n' });
    };
    expect(await pickNativeFolder({ platform: 'darwin', run })).toEqual({
      status: 'picked',
      path: '/Users/me/Projects/new-app',
    });
    expect(calls[0]!.command).toBe('osascript');
    expect(calls[0]!.args.join(' ')).toContain('choose folder');

    expect(
      await pickNativeFolder({
        platform: 'darwin',
        run: async () => processResult({ code: 1, stderr: 'execution error: User canceled. (-128)' }),
      }),
    ).toEqual({ status: 'cancelled' });

    await expect(
      pickNativeFolder({
        platform: 'darwin',
        run: async () => processResult({ notFound: true }),
      }),
    ).rejects.toThrow('osascript is not available');
  });

  test('Linux tries zenity then kdialog and reports when neither is installed', async () => {
    const calls: string[] = [];
    const run: ProcessRunner = async (command) => {
      calls.push(command);
      if (command === 'zenity') return processResult({ notFound: true });
      return processResult({ stdout: '/home/me/new-app\n' });
    };
    expect(await pickNativeFolder({ platform: 'linux', run })).toEqual({
      status: 'picked',
      path: '/home/me/new-app',
    });
    expect(calls).toEqual(['zenity', 'kdialog']);

    expect(
      await pickNativeFolder({
        platform: 'linux',
        run: async () => processResult({ code: 1 }),
      }),
    ).toEqual({ status: 'cancelled' });

    await expect(
      pickNativeFolder({
        platform: 'linux',
        run: async () => processResult({ notFound: true }),
      }),
    ).rejects.toThrow('install zenity or kdialog');
  });
});

describe('ProjectPickerManager', () => {
  test('long-poll resolves once the dialog picks a folder, then forgets the job', async () => {
    const pending = deferred<FolderPickResult>();
    const manager = new ProjectPickerManager({ pickFolder: () => pending.promise, pollWaitMs: 5000 });
    const { pickId } = manager.start();
    let settled = false;
    const poll = manager.poll(pickId);
    void poll.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    pending.resolve({ status: 'picked', path: '  C:\\Projects\\New App  ' });
    await expect(poll).resolves.toEqual({ status: 'picked', path: 'C:\\Projects\\New App' });
    await expect(manager.poll(pickId)).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
  });

  test('answers pending after the poll wait and returns a later result immediately', async () => {
    const pending = deferred<FolderPickResult>();
    const manager = new ProjectPickerManager({ pickFolder: () => pending.promise, pollWaitMs: 20 });
    const { pickId } = manager.start();
    await expect(manager.poll(pickId)).resolves.toEqual({ status: 'pending' });
    pending.resolve({ status: 'cancelled' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(manager.poll(pickId)).resolves.toEqual({ status: 'cancelled' });
    await expect(manager.poll(pickId)).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
  });

  test('only one folder picker can be open at a time', async () => {
    const pending = deferred<FolderPickResult>();
    const manager = new ProjectPickerManager({ pickFolder: () => pending.promise });
    const first = manager.start();
    let error: unknown = null;
    try {
      manager.start();
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(KanbanError);
    expect((error as KanbanError).code).toBe('PICKER_IN_FLIGHT');
    expect((error as KanbanError).status).toBe(409);
    pending.resolve({ status: 'cancelled' });
    await expect(manager.poll(first.pickId)).resolves.toEqual({ status: 'cancelled' });
    const second = manager.start();
    expect(second.pickId).not.toBe(first.pickId);
    manager.shutdown();
  });

  test('maps picker failures to PROJECT_PICK_FAILED and empty paths to a failure', async () => {
    const manager = new ProjectPickerManager({
      pickFolder: async () => {
        throw new Error('No display available');
      },
      pollWaitMs: 100,
    });
    const failed = manager.start();
    await expect(manager.poll(failed.pickId)).rejects.toMatchObject({
      code: 'PROJECT_PICK_FAILED',
      status: 502,
      message: 'No display available',
    });
    await expect(manager.poll(failed.pickId)).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });

    const empty = new ProjectPickerManager({
      pickFolder: async () => ({ status: 'picked', path: '   ' }),
      pollWaitMs: 100,
    });
    const emptyJob = empty.start();
    await expect(empty.poll(emptyJob.pickId)).rejects.toMatchObject({
      code: 'PROJECT_PICK_FAILED',
      status: 502,
      message: "The folder picker didn't return a folder.",
    });
  });

  test('shutdown aborts the active picker and resolves waiting polls as cancelled', async () => {
    const pending = deferred<FolderPickResult>();
    let capturedSignal: AbortSignal | undefined;
    const manager = new ProjectPickerManager({
      pickFolder: ({ signal }) => {
        capturedSignal = signal;
        return pending.promise;
      },
      pollWaitMs: 5000,
    });
    const { pickId } = manager.start();
    const poll = manager.poll(pickId);
    manager.shutdown();
    expect(capturedSignal?.aborted).toBe(true);
    await expect(poll).resolves.toEqual({ status: 'cancelled' });
    let error: unknown = null;
    try {
      manager.start();
    } catch (caught) {
      error = caught;
    }
    expect((error as KanbanError).code).toBe('SERVICE_SHUTTING_DOWN');
    expect((error as KanbanError).status).toBe(503);
  });
});
