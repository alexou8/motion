/**
 * One database per demo run, so a second tab or a restart never sees earlier
 * records, and the ones finished runs leave behind are removed.
 *
 * Age alone does not say a run is over: a visitor can leave the page open for
 * days. Each run therefore holds a Web Lock for as long as its frame lives,
 * and only a database whose lock is free is deleted. A browser without Web
 * Locks keeps the old databases instead.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
/** `motion-demo-<start, base 36>-<8 hex digits>-<name>`, as `nameFor` and `DemoBrowser.runId` write it. */
const GENERATED = /^motion-demo-(([0-9a-z]{8,9})-[0-9a-f]{8})-[a-z][a-z-]*$/;

const lockFor = (runId: string) => `motion-demo-run-${runId}`;

export interface RunStorage {
  indexedDB: IDBFactory;
  locks: LockManager | undefined;
}

/** Marks this run as active until its frame is gone. */
function holdRun(runId: string, locks: LockManager): void {
  void locks.request(lockFor(runId), () => new Promise<never>(() => undefined)).catch(() => undefined);
}

const deleted = (indexedDB: IDBFactory, name: string) =>
  new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  });

/** Deletes the databases of runs that ended over a day ago. */
export async function removeAbandoned({ indexedDB, locks }: RunStorage, now = Date.now()): Promise<void> {
  if (!locks || !indexedDB.databases) return;
  for (const { name } of await indexedDB.databases()) {
    const [, runId, startedAt] = GENERATED.exec(name ?? '') ?? [];
    if (!name || !runId || !startedAt || now - Number.parseInt(startedAt, 36) <= DAY_MS) continue;
    await locks.request(lockFor(runId), { ifAvailable: true }, (lock) =>
      lock ? deleted(indexedDB, name) : undefined);
  }
}

/** Points this frame's `indexedDB` at the run's own database. */
export function isolateDatabase(
  runId: string,
  storage: RunStorage = { indexedDB: globalThis.indexedDB, locks: globalThis.navigator?.locks },
): void {
  const { indexedDB: real, locks } = storage;
  if (locks) holdRun(runId, locks);
  void removeAbandoned(storage).catch(() => undefined);
  const nameFor = (name: string) => `motion-demo-${runId}-${name}`;
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: {
      open: (name: string, version?: number) => real.open(nameFor(name), version),
      deleteDatabase: (name: string) => real.deleteDatabase(nameFor(name)),
      cmp: (first: unknown, second: unknown) => real.cmp(first, second),
      databases: () => real.databases(),
    },
  });
}
