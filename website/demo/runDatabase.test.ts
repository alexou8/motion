import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DemoBrowser } from './browser';
import { isolateDatabase, removeAbandoned } from './runDatabase';

const real = globalThis.indexedDB;
const runStarted = (at: string, id = '0a1b2c3d') => `${Date.parse(at).toString(36)}-${id}`;
const NOW = Date.parse('2026-09-10T12:00:00.000Z');

/** Exclusive locks only, held until their callback settles, as Web Locks are. */
function fakeLocks(): LockManager {
  const held = new Set<string>();
  const request = async (name: string, ...rest: unknown[]) => {
    const callback = rest.at(-1) as (lock: { name: string } | null) => unknown;
    if (held.has(name)) return callback(null);
    held.add(name);
    try {
      return await callback({ name });
    } finally {
      held.delete(name);
    }
  };
  return { request } as unknown as LockManager;
}

const create = (name: string) => new Promise<void>((resolve, reject) => {
  const open = real.open(name);
  open.onsuccess = () => { open.result.close(); resolve(); };
  open.onerror = () => reject(open.error);
});
const names = async () => (await real.databases()).map(({ name }) => name).sort();
const restore = () => Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: real });

describe('demo databases', () => {
  beforeEach(async () => {
    for (const name of await names()) real.deleteDatabase(name!);
  });
  afterEach(restore);

  it('removes finished runs and nothing else', async () => {
    const old = `motion-demo-${runStarted('2026-09-01T12:00:00.000Z')}-motion`;
    const recent = `motion-demo-${runStarted('2026-09-10T11:00:00.000Z')}-motion`;
    const others = ['motion', 'motion-demo-notes', 'motion-demo-backup-2024', 'motion-demo-zz-motion'];
    for (const name of [old, recent, ...others]) await create(name);
    await removeAbandoned({ indexedDB: real, locks: fakeLocks() }, NOW);
    expect(await names()).toEqual([recent, ...others].sort());
  });

  it('keeps the database of a run that is still open, however old', async () => {
    const locks = fakeLocks();
    const runId = runStarted('2026-09-01T12:00:00.000Z');
    isolateDatabase(runId, { indexedDB: real, locks });
    await create(`motion-demo-${runId}-motion`);
    await removeAbandoned({ indexedDB: real, locks }, NOW);
    expect(await names()).toEqual([`motion-demo-${runId}-motion`]);
  });

  it('deletes nothing when it cannot tell which runs are open', async () => {
    const old = `motion-demo-${runStarted('2026-09-01T12:00:00.000Z')}-motion`;
    await create(old);
    await removeAbandoned({ indexedDB: real, locks: undefined }, NOW);
    expect(await names()).toEqual([old]);
  });

  it('recognises the names a run really uses', async () => {
    const { runId } = new DemoBrowser({ showTab: () => {}, removeTab: () => {}, notify: () => {} }, {});
    isolateDatabase(runId, { indexedDB: real, locks: fakeLocks() });
    globalThis.indexedDB.open('motion').onsuccess = (event) => (event.target as IDBOpenDBRequest).result.close();
    await expect.poll(names).toEqual([`motion-demo-${runId}-motion`]);
    await removeAbandoned({ indexedDB: real, locks: fakeLocks() }, Date.now() + 2 * 86_400_000);
    expect(await names()).toEqual([]);
  });
});
