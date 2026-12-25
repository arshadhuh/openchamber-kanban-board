import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';

import {
  KanbanError,
  StateFileError,
  emptyState,
  parseStoredState,
  recoverInterruptedStarts,
  type KanbanState,
} from '../shared/domain.ts';

export class StateWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StateWriteError';
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';
}

export type Mutation<T> = (draft: KanbanState) => { changed: boolean; value: T };

/**
 * One versioned JSON file, written atomically and serialized through a promise
 * chain. If the file exists but cannot be read or validated, writes are refused
 * for the rest of the process lifetime so the file is never overwritten.
 */
export class StateStore {
  readonly dataDir: string;
  readonly filePath: string;

  private state: KanbanState = emptyState();
  private storageProblem: string | null = null;
  private lockChain: Promise<void> = Promise.resolve();
  private tempCounter = 0;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.filePath = join(dataDir, 'state.json');
  }

  get storageError(): string | null {
    return this.storageProblem;
  }

  getState(): KanbanState {
    return structuredClone(this.state);
  }

  async load(now: number): Promise<{ interruptedIds: string[]; storageError: string | null }> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if (isNotFound(error)) {
        this.state = emptyState();
        this.storageProblem = null;
        return { interruptedIds: [], storageError: null };
      }
      this.state = emptyState();
      this.storageProblem = `The state file could not be read (${describeError(error)}). Writes are disabled so the file is not overwritten.`;
      return { interruptedIds: [], storageError: this.storageProblem };
    }

    try {
      const parsed = JSON.parse(raw) as unknown;
      const state = parseStoredState(parsed);
      const interruptedIds = recoverInterruptedStarts(state, now);
      this.state = state;
      this.storageProblem = null;
      if (interruptedIds.length > 0) {
        try {
          await this.writeStateFile(state);
        } catch (error) {
          this.storageProblem = `A start was recovered after a restart, but the change could not be saved (${describeError(error)}). Writes are disabled so the file is not overwritten.`;
        }
      }
      return { interruptedIds, storageError: this.storageProblem };
    } catch (error) {
      this.state = emptyState();
      const reason = error instanceof StateFileError ? error.message : describeError(error);
      this.storageProblem = `The state file could not be read (${reason}). Writes are disabled so the file is not overwritten.`;
      return { interruptedIds: [], storageError: this.storageProblem };
    }
  }

  async mutate<T>(fn: Mutation<T>): Promise<{ changed: boolean; value: T }> {
    const run = async (): Promise<{ changed: boolean; value: T }> => {
      if (this.storageProblem) {
        throw new KanbanError('STATE_UNREADABLE', this.storageProblem, 409);
      }
      const draft = structuredClone(this.state);
      const outcome = fn(draft);
      if (!outcome.changed) return { changed: false, value: outcome.value };
      try {
        await this.writeStateFile(draft);
      } catch (error) {
        throw new StateWriteError(`Could not save the board state (${describeError(error)}). Nothing was changed.`);
      }
      this.state = draft;
      return { changed: true, value: outcome.value };
    };

    const pending = this.lockChain.then(run, run);
    this.lockChain = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  }

  private async writeStateFile(state: KanbanState): Promise<void> {
    const json = `${JSON.stringify(state, null, 2)}\n`;
    await mkdir(this.dataDir, { recursive: true });
    this.tempCounter += 1;
    const tempPath = join(this.dataDir, `state.json.${process.pid}.${this.tempCounter}.tmp`);
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      handle = await open(tempPath, 'wx', 0o600);
      await handle.writeFile(json, 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      await rename(tempPath, this.filePath);
    } catch (error) {
      if (handle) await handle.close().catch(() => undefined);
      await unlink(tempPath).catch(() => undefined);
      throw error;
    }
  }
}
