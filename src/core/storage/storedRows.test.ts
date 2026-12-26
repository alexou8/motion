import { afterEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { agentSessionSchema } from '../session/types';
import { indexedDocumentSchema } from '../documents/library';
import { checklistSchema, courseSchema, courseTaskSchema, noteSchema } from '../domain';
import { courseLinkSchema } from '../graph/types';
import { approvalRequestSchema } from '../policy/approval';
import { parseReminderPreferences } from '../reminders/preferences';
import { workflowSchema } from '../workflows/types';
import { ChromePreferencesStore } from '@/platform/ai/preferencesStore';
import { HybridSecretStore } from '@/platform/ai/secrets';
import fixture from '@/test/fixtures/stored-rows-zod3.json';
import { deleteDatabase, openDatabase, putAll } from './db';
import { readIndexedDocuments } from './documents';
import { Repository } from './repository';
import { STORE, type StoreName } from './schema';
import { IndexedDbWorkflowStore } from './workflowStore';

/**
 * A schema that starts refusing a row hides that row from the student, so the
 * rows here were written by the versions of Motion that validated with zod 3.
 * They must still be readable, and must read as the same values.
 */
interface StoredRow { writtenBy: string; store: string; row: { id: string }; read?: unknown }
const rows = fixture.rows as StoredRow[];

const SCHEMAS: Partial<Record<StoreName, z.ZodType>> = {
  courses: courseSchema,
  tasks: courseTaskSchema,
  notes: noteSchema,
  checklists: checklistSchema,
  workflows: workflowSchema,
  approvals: approvalRequestSchema,
  sessions: agentSessionSchema,
  courseLinks: courseLinkSchema,
  documents: indexedDocumentSchema,
};
const stores = Object.keys(SCHEMAS) as StoreName[];
const NAME = 'motion-test-stored-rows';

describe('rows stored by versions that used zod 3', () => {
  it('covers every store that holds the student’s records', () => {
    expect(new Set(rows.map((entry) => entry.store))).toEqual(new Set(stores));
  });

  it.each(rows.map((entry) => [entry.writtenBy, entry.store, entry.row.id, entry] as const))(
    '%s: %s %s reads as it did before',
    (_writtenBy, store, _id, entry) => {
      const parsed = SCHEMAS[store as StoreName]!.safeParse(entry.row);
      expect(parsed.error?.issues ?? []).toEqual([]);
      expect(parsed.data).toEqual(entry.read ?? entry.row);
    },
  );
});

describe('a 0.1.2 database opened by this version', () => {
  afterEach(() => deleteDatabase(NAME));

  it('keeps every row through the upgrade', async () => {
    const written = (store: string) => [
      ...new Map(rows
        .filter((entry) => entry.store === store && entry.writtenBy !== '0.2.0 before zod 4')
        .map((entry) => [entry.row.id, entry.row])).values(),
    ];
    const old = await openDatabase(NAME, 4);
    for (const store of stores) await putAll(old, store, written(store));
    old.close();

    const db = await openDatabase(NAME);
    try {
      for (const store of stores) {
        const { records, corrupted } = await new Repository(db, store, SCHEMAS[store]!).all();
        expect(corrupted, store).toEqual([]);
        expect(records, store).toHaveLength(written(store).length);
      }
      const tasks = await new Repository(db, STORE.tasks, courseTaskSchema).all();
      // The version 5 step skips a row it cannot read, so this shows it read them all.
      expect(tasks.records.filter((task) => task.deadlineReadings === undefined)).toEqual([]);
      expect(await readIndexedDocuments(db)).toHaveLength(written('documents').length);
      const workflows = new IndexedDbWorkflowStore(db);
      for (const row of written('workflows')) expect(await workflows.get(row.id), row.id).not.toBeNull();
    } finally {
      db.close();
    }
  });
});

describe('settings stored by versions that used zod 3', () => {
  const area = (values: Record<string, unknown>) => ({
    get: async () => structuredClone(values),
    set: async (next: Record<string, unknown>) => void Object.assign(values, next),
    remove: async () => undefined,
  });

  it('keeps a key mode saved for one provider only', async () => {
    const modes = { openai: 'keychain' };
    const secrets = new HybridSecretStore({
      localStorage: area({ 'motion.keychain.providers': modes }) as never,
      session: { get: async () => null, set: async () => undefined, remove: async () => undefined } as never,
      vault: { status: async () => ({ available: true }) } as never,
      canUseKeychain: async () => true,
      lock: (_name, run) => run(),
    });
    expect(await secrets.storageFor('openai')).toBe('keychain');
    expect(await secrets.storageFor('anthropic')).toBe('session');
  });

  it('keeps the chosen provider and accepted disclosures', async () => {
    const saved = { providerId: 'anthropic', cloudDisclosureAccepted: ['anthropic'] };
    const store = new ChromePreferencesStore(area({ 'motion.preferences': saved }) as never);
    expect(await store.get()).toEqual({
      ...saved, model: 'recommended', autoOpenRelatedTabs: false, showOnPagePointer: true, allowedConfigurableActions: [],
    });
  });

  it('keeps reminder choices, including a kind this version does not list', () => {
    const lead = { '2d': true, morning: false, '2h': true };
    const saved = { enabled: true, offsets: { assignment: lead, exam: lead }, quietHours: { start: '22:30', end: '07:00' } };
    expect(parseReminderPreferences(saved)).toEqual(saved);
  });
});
