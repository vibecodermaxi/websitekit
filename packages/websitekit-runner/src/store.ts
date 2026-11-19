import { appendFile, mkdir, open, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import type { Receipt } from './receipt';

/**
 * Where a runner keeps its receipts, which are also its memory: the newest is what the next run
 * compares the mind against, and the recent posts go back into the prompt. One JSON line per
 * receipt, appended, never rewritten.
 */
export interface Store {
  receipts(): Promise<Receipt[]>;
  append(receipt: Receipt): Promise<void>;
  /** A delivery's outcome, kept apart so a receipt stays what was read and what was written. */
  delivered(entry: { id: string; channel: string; ok: boolean; error: string | null; at: string }): Promise<void>;
}

export function fileStore(dir: string): Store {
  const receiptsFile = path.join(dir, 'receipts.jsonl');
  const deliveriesFile = path.join(dir, 'deliveries.jsonl');
  return {
    async receipts() {
      const text = await readFile(receiptsFile, 'utf-8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      return text
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line) as Receipt);
    },
    async append(receipt) {
      await mkdir(dir, { recursive: true });
      await appendFile(receiptsFile, `${JSON.stringify(receipt)}\n`, 'utf-8');
    },
    async delivered(entry) {
      await mkdir(dir, { recursive: true });
      await appendFile(deliveriesFile, `${JSON.stringify(entry)}\n`, 'utf-8');
    },
  };
}

/** Newest first, posts only: a failed attempt said nothing. */
export function recentPosts(receipts: readonly Receipt[], limit: number): string[] {
  return receipts
    .filter((r) => r.kind !== 'failed' && r.body)
    .slice(-limit)
    .reverse()
    .map((r) => r.body!);
}

/** A lock older than this is a run that died; the next run takes it over. */
const STALE_MS = 10 * 60 * 1000;

/**
 * One pass at a time per state directory, so a cron that overlaps a slow run skips it rather than
 * posting twice. Null when another run holds the lock.
 */
export async function withLock<T>(dir: string, work: () => Promise<T>, now = Date.now()): Promise<{ value: T } | null> {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'lock');
  let handle;
  try {
    handle = await open(file, 'wx');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const held = await stat(file).catch(() => null);
    if (held && now - held.mtimeMs < STALE_MS) return null;
    await rm(file, { force: true });
    handle = await open(file, 'wx');
  }
  try {
    await handle.writeFile(String(process.pid));
    await handle.close();
    return { value: await work() };
  } finally {
    await rm(file, { force: true });
  }
}
