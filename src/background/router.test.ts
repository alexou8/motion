import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '@/core/messaging';

/** The tab the mocked browser reports as active. */
const ACTIVE_TAB = 3;
import {
  checklistSchema,
  courseSchema,
  courseTaskSchema,
  type Requirement,
  noteSchema,
  EXTRACTION_VERSION,
  type CourseTask,
  type PageType,
} from '@/core/domain';
import { statusRevision } from '@/core/status';
import { agentSessionSchema } from '@/core/session';
import { popupActionsFor } from '@/core/view';
import { courseLinkSchema } from '@/core/graph';
import { openDatabase, deleteDatabase } from '@/core/storage/db';
import { Repository } from '@/core/storage/repository';
import { STORE } from '@/core/storage/schema';
import { automaticDiscoveryDue, buildPanelState, buildPopupLauncherState, forgetTab, handleMessage } from './router';

/**
 * Exercises the worker's data handling through the same entry point the real
 * message listener uses, so the tests cover the path that actually runs.
 */

const NOW = '2026-03-02T12:00:00.000Z';

function task(overrides: Partial<CourseTask> = {}): CourseTask {
  return courseTaskSchema.parse({
    id: 'd2l:363:relational-algebra',
    courseId: 'd2l:363',
    title: 'Relational Algebra Worksheet',
    kind: 'assignment',
    due: {
      iso: '2025-10-15T03:59:00.000Z',
      raw: 'Due on Oct 14, 2025 11:59 PM',
      zoneEvidence: 'assumed-local',
      timeAssumed: false,
      confidence: 'high',
    },
    status: 'todo',
    weight: 15,
    provenance: {
      sourceUrl: 'https://mylearningspace.wlu.ca/d2l/lms/dropbox/user/folders_list.d2l?ou=363',
      pageTitle: 'Assignments',
      platformId: 'd2l',
      pageType: 'assignment-list',
      capturedAt: NOW,
      extractionVersion: EXTRACTION_VERSION,
    },
    corrections: [],
    studentEdited: false,
    manual: false,
    archived: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  });
}

let sessionStore: Record<string, unknown> = {};
let localStore: Record<string, unknown> = {};
let activeTabUrl = 'https://mylearningspace.wlu.ca/d2l/home/363';

beforeEach(async () => {
  await deleteDatabase('motion');
  sessionStore = {};
  localStore = {};
  activeTabUrl = 'https://mylearningspace.wlu.ca/d2l/home/363';
  vi.stubGlobal('chrome', {
    storage: {
      session: {
        get: vi.fn(async (key: string) => ({ [key]: sessionStore[key] })),
        set: vi.fn(async (values: Record<string, unknown>) => {
          Object.assign(sessionStore, values);
        }),
        remove: vi.fn(async (key: string) => {
          delete sessionStore[key];
        }),
        clear: vi.fn(async () => {
          sessionStore = {};
        }),
      },
      local: {
        get: vi.fn(async (key: string) => ({ [key]: localStore[key] })),
        set: vi.fn(async (values: Record<string, unknown>) => {
          Object.assign(localStore, values);
        }),
        clear: vi.fn(async () => {
          localStore = {};
        }),
      },
    },
    tabs: {
      get: vi.fn(async () => ({ id: ACTIVE_TAB, url: activeTabUrl })),
      sendMessage: vi.fn(async () => undefined),
      // The panel describes the active tab, so state building asks for it.
      query: vi.fn(async () => [{ id: ACTIVE_TAB, active: true }]),
      onRemoved: { addListener: vi.fn() },
    },
    runtime: { id: 'test-extension-id' },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function tasksRepo() {
  const db = await openDatabase();
  return new Repository(db, STORE.tasks, courseTaskSchema);
}

describe('storing an extraction', () => {
  async function extract(tasks: CourseTask[], course: null | undefined = null) {
    return handleMessage({
      type: 'extraction-result',
      requestId: '00000000-0000-4000-8000-000000000000',
      url: 'https://mylearningspace.wlu.ca/d2l/lms/dropbox/user/folders_list.d2l?ou=363',
      course: course ?? null,
      tasks,
      content: null,
      warnings: [],
    });
  }

  it('writes extracted tasks', async () => {
    const result = (await handleMessage({
      type: 'extraction-result',
      requestId: '00000000-0000-4000-8000-000000000000',
      url: 'https://mylearningspace.wlu.ca/d2l/lms/dropbox/user/folders_list.d2l?ou=363',
      course: null,
      tasks: [task()],
      content: null,
      warnings: [],
    })) as { tasks: number };

    expect(result.tasks).toBe(1);
    const repo = await tasksRepo();
    expect((await repo.all()).records).toHaveLength(1);
    expect(sessionStore['motion.courseworkRevision']).toEqual(expect.any(String));
  });

  it('publishes a fresh coursework revision after each completed extraction', async () => {
    const observedTasks: number[] = [];
    vi.mocked(chrome.storage.session.set).mockImplementation(async (values) => {
      if ('motion.courseworkRevision' in values) {
        observedTasks.push((await (await tasksRepo()).all()).records.length);
      }
      Object.assign(sessionStore, values);
    });
    await extract([task()]);
    const firstRevision = sessionStore['motion.courseworkRevision'];
    await extract([task({ id: 'synthetic-second', title: 'Synthetic second task' })]);
    expect(observedTasks).toEqual([1, 2]);
    expect(sessionStore['motion.courseworkRevision']).not.toBe(firstRevision);
  });

  it('does not overwrite a task the student has edited', async () => {
    const repo = await tasksRepo();
    await repo.put(task({ title: 'My own title', studentEdited: true }));

    await handleMessage({
      type: 'extraction-result',
      requestId: '00000000-0000-4000-8000-000000000000',
      url: 'https://mylearningspace.wlu.ca/d2l/lms/dropbox/user/folders_list.d2l?ou=363',
      course: null,
      tasks: [task({ title: 'Scraped title again' })],
      content: null,
      warnings: [],
    });

    const stored = await repo.get('d2l:363:relational-algebra');
    expect(stored?.title).toBe('My own title');
  });

  it('preserves the original creation time on a rescan', async () => {
    const repo = await tasksRepo();
    await repo.put(task({ createdAt: '2025-09-01T00:00:00.000Z' }));

    await handleMessage({
      type: 'extraction-result',
      requestId: '00000000-0000-4000-8000-000000000000',
      url: 'https://mylearningspace.wlu.ca/d2l/lms/dropbox/user/folders_list.d2l?ou=363',
      course: null,
      tasks: [task({ createdAt: NOW })],
      content: null,
      warnings: [],
    });

    const stored = await repo.get('d2l:363:relational-algebra');
    expect(stored?.createdAt).toBe('2025-09-01T00:00:00.000Z');
  });

  it('reconciles one legacy row into the new id without leaving an active duplicate', async () => {
    const repo = await tasksRepo();
    await repo.put(task({
      id: 'd2l:https://mylearningspace.wlu.ca/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=363&db=101&isprv=0',
      title: 'Relational   Algebra Worksheet',
    }));

    await extract([task({ id: 'd2l:363:title:relational algebra worksheet' })]);

    expect(await repo.get('d2l:363:title:relational algebra worksheet')).toMatchObject({ archived: false });
    expect(await repo.get('d2l:https://mylearningspace.wlu.ca/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=363&db=101&isprv=0')).toMatchObject({ archived: true });
    expect((await repo.all()).records.filter((record) => !record.archived)).toHaveLength(1);
  });

  it('carries corrections and creation time from a matched legacy row', async () => {
    const repo = await tasksRepo();
    const corrected = task({
      id: 'd2l:javascript://legacy-quiz',
      title: 'Student title',
      due: { ...task().due, iso: '2025-12-20T03:59:00.000Z', confidence: 'confirmed' },
      weight: 25,
      status: 'graded',
      corrections: [{
        field: 'title',
        originalValue: 'Relational Algebra Worksheet',
        correctedValue: 'Student title',
        correctedAt: '2025-09-01T00:00:00.000Z',
      }],
      studentEdited: true,
      createdAt: '2025-09-01T00:00:00.000Z',
    });
    await repo.put(corrected);

    await extract([task({
      id: 'd2l:363:title:relational algebra worksheet',
      title: 'Relational Algebra Worksheet',
      due: { ...task().due, iso: '2025-10-15T03:59:00.000Z' },
      weight: 15,
      status: 'todo',
    })]);

    const migrated = await repo.get('d2l:363:title:relational algebra worksheet');
    expect(migrated).toMatchObject({
      title: 'Student title',
      due: { iso: '2025-12-20T03:59:00.000Z', confidence: 'confirmed' },
      weight: 25,
      status: 'graded',
      studentEdited: true,
      createdAt: '2025-09-01T00:00:00.000Z',
    });
    expect(migrated?.corrections).toEqual(corrected.corrections);
    expect(await repo.get('d2l:javascript://legacy-quiz')).toMatchObject({ archived: true });
  });

  it('does not guess when two legacy rows could match', async () => {
    const repo = await tasksRepo();
    await repo.putMany([
      task({ id: 'd2l:title:relational algebra worksheet' }),
      task({ id: 'd2l:javascript://another-legacy-row' }),
    ]);

    await extract([task({ id: 'd2l:363:title:relational algebra worksheet' })]);

    expect(await repo.get('d2l:title:relational algebra worksheet')).toMatchObject({ archived: false });
    expect(await repo.get('d2l:javascript://another-legacy-row')).toMatchObject({ archived: false });
    expect(await repo.get('d2l:363:title:relational algebra worksheet')).toMatchObject({ archived: false });
  });

  it('does not un-archive the tombstone on a later DOM sighting of the old id (N3: DOM -> API -> DOM)', async () => {
    const repo = await tasksRepo();
    const legacyId = 'd2l:https://mylearningspace.wlu.ca/d2l/le/363/discussions/topics/501/View?ou=363';
    const canonicalId = 'd2l:363:discussion:501';

    // 1. An earlier DOM scan, before path-based discussion ids existed, wrote
    //    the URL-shaped id.
    await repo.put(task({ id: legacyId, kind: 'discussion', title: 'Week 3 discussion' }));
    const db = await openDatabase();
    await new Repository(db, STORE.notes, noteSchema).put({ id: 'note-1', courseId: 'd2l:363', taskId: legacyId, title: 'Note', blocks: [], tags: [], createdAt: NOW, updatedAt: NOW });
    await new Repository(db, STORE.checklists, checklistSchema).put({ id: 'check-1', courseId: 'd2l:363', taskId: legacyId, title: 'Checklist', items: [], createdAt: NOW, updatedAt: NOW });
    await new Repository(db, STORE.courseLinks, courseLinkSchema).put({ id: 'link-1', courseId: 'd2l:363', taskId: null, from: { kind: 'task', id: legacyId }, relation: 'related', to: { kind: 'page', url: 'https://mylearningspace.wlu.ca/d2l/home/363' }, confidence: 'high', provenance: task().provenance, userOverride: null });
    await new Repository(db, STORE.sessions, agentSessionSchema).put(agentSessionSchema.parse({ id: 'session-1', title: 'Session', goal: 'Goal', courseId: 'd2l:363', taskId: legacyId, createdAt: NOW, updatedAt: NOW }));

    // 2. Calendar/API discovery reports the same item under its canonical id
    //    and folds the legacy row into a tombstone.
    await extract([task({ id: canonicalId, kind: 'discussion', title: 'Week 3 discussion' })]);
    expect(await repo.get(canonicalId)).toMatchObject({ archived: false });
    expect(await repo.get(legacyId)).toMatchObject({ archived: true, migratedTo: canonicalId });
    expect((await new Repository(db, STORE.notes, noteSchema).get('note-1'))?.taskId).toBe(canonicalId);
    expect((await new Repository(db, STORE.checklists, checklistSchema).get('check-1'))?.taskId).toBe(canonicalId);
    const migratedLink = await new Repository(db, STORE.courseLinks, courseLinkSchema).get('link-1');
    expect(migratedLink?.taskId).toBeNull();
    expect(migratedLink?.from.id).toBe(canonicalId);
    const migratedSession = await new Repository(db, STORE.sessions, agentSessionSchema).get('session-1');
    expect(migratedSession?.taskId).toBe(canonicalId);
    expect(migratedSession?.revision).toBe(1);

    // 3. The student revisits the discussion page. Its own DOM extraction now
    //    also produces the canonical id (the fix), but even an old id
    //    resurfacing (a stale cached extractor, or any other legacy source)
    //    must redirect onto the canonical row rather than un-archive the
    //    tombstone.
    await extract([task({ id: legacyId, kind: 'discussion', title: 'Week 3 discussion' })]);

    expect(await repo.get(legacyId)).toMatchObject({ archived: true });
    expect(await repo.get(canonicalId)).toMatchObject({ archived: false });
    expect((await repo.all()).records.filter((record) => !record.archived)).toHaveLength(1);
  });

  it('leaves legacy rows alone for an empty restricted or no-course extraction', async () => {
    const repo = await tasksRepo();
    await repo.put(task({ id: 'd2l:title:relational algebra worksheet' }));

    await handleMessage({
      type: 'page-observed',
      url: 'https://mylearningspace.wlu.ca/d2l/lms/quizzing/user/attempt/201?ou=363',
      pageType: 'quiz-attempt',
      title: 'Quiz',
      detectionConfidence: 'high',
      warnings: [],
      restricted: true,
    }, ACTIVE_TAB);
    await extract([]);

    expect(await repo.get('d2l:title:relational algebra worksheet')).toMatchObject({ archived: false });
  });
});

describe('automatic course scanning cadence', () => {
  it('uses an injected clock to wait six hours between automatic scans', () => {
    const now = new Date('2026-09-16T12:00:00.000Z');
    expect(automaticDiscoveryDue('2026-09-16T06:00:01.000Z', now)).toBe(false);
    expect(automaticDiscoveryDue('2026-09-16T06:00:00.000Z', now)).toBe(true);
  });
});

describe('scan-all-courses opt-in and busy lease (SOL-9)', () => {
  const DISCOVERY_KEY = 'motion.discovery:https://mylearningspace.wlu.ca';

  function discoverySuccess(overrides: Partial<{ courses: unknown[]; tasks: unknown[] }> = {}) {
    return {
      kind: 'success' as const,
      courses: overrides.courses ?? [],
      tasks: overrides.tasks ?? [],
      scannedAt: '2026-09-16T12:00:00.000Z',
    };
  }

  it('refuses to scan when the host has not opted in', async () => {
    const result = await handleMessage({ type: 'scan-all-courses', tabId: ACTIVE_TAB });
    expect(result).toMatchObject({ kind: 'refused' });
    expect((chrome.tabs.sendMessage as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  it('surfaces a blocker instead of failing silently when the resolved tab is not a supported LMS page', async () => {
    activeTabUrl = 'https://example.com/not-learn';
    const unsupportedKey = 'motion.discovery:https://example.com';

    const result = await handleMessage({ type: 'scan-all-courses', tabId: ACTIVE_TAB });

    expect(result).toMatchObject({ kind: 'error' });
    const settings = localStore[unsupportedKey] as Record<string, unknown>;
    expect(settings.blocker).toBe('Open Learn before scanning your courses.');
    expect(settings.busy).toBe(false);
  });

  it('joins a scan already running for the origin instead of starting a second one', async () => {
    localStore[DISCOVERY_KEY] = { optedIn: true };
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    (chrome.tabs.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      await held;
      return discoverySuccess({ tasks: [task()] });
    });

    // An automatic scan and the student's button press land together: both
    // read the lease before either writes it.
    const first = handleMessage({ type: 'scan-all-courses', tabId: ACTIVE_TAB });
    const second = handleMessage({ type: 'scan-all-courses', tabId: ACTIVE_TAB });
    release();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    // One trip to the LMS, and neither caller is handed a dropped scan.
    expect((chrome.tabs.sendMessage as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
    expect(secondResult).toStrictEqual(firstResult);
    expect(firstResult).toMatchObject({ kind: 'success' });
  });

  it('drops a completed scan and releases its lease if discovery was opted out mid-flight', async () => {
    localStore[DISCOVERY_KEY] = { optedIn: true };
    (chrome.tabs.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      // Simulate the student unticking discovery while the network calls the
      // scan kicked off are still in flight.
      const current = localStore[DISCOVERY_KEY] as Record<string, unknown>;
      localStore[DISCOVERY_KEY] = { ...current, optedIn: false };
      return discoverySuccess({ tasks: [task()] });
    });

    const result = await handleMessage({ type: 'scan-all-courses', tabId: ACTIVE_TAB });
    expect(result).toMatchObject({ kind: 'refused' });

    // Without the fix, the scan would write its result and/or re-enable
    // optedIn from its stale pre-scan snapshot.
    const settings = localStore[DISCOVERY_KEY] as Record<string, unknown>;
    expect(settings.optedIn).toBe(false);
    expect(settings.result).toBeUndefined();
    // The lease this run owned must not be left stuck for its full duration.
    expect(settings.busy).toBe(false);

    const repo = await tasksRepo();
    expect((await repo.all()).records).toHaveLength(0);
  });

  it('treats a busy flag as expired once its lease passes, so a dead worker cannot block scanning forever', async () => {
    // A worker death after `busy: true` was written leaves no code path that
    // ever clears it directly; an expiring lease is the only recovery.
    const { discoveryBusy } = await import('./router');
    const now = new Date('2026-09-16T12:00:00.000Z');
    expect(discoveryBusy({ busy: true, busyUntil: '2026-09-16T11:55:00.000Z' }, now)).toBe(false);
    expect(discoveryBusy({ busy: true, busyUntil: '2026-09-16T12:05:00.000Z' }, now)).toBe(true);
    expect(discoveryBusy({ busy: false, busyUntil: '2026-09-16T12:05:00.000Z' }, now)).toBe(false);
  });

  it('allows a fresh scan once a stale busy lease has expired', async () => {
    localStore[DISCOVERY_KEY] = {
      optedIn: true,
      busy: true,
      busyRunId: 'stale-run-from-a-dead-worker',
      busyUntil: '2020-01-01T00:00:00.000Z',
    };
    (chrome.tabs.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(async () => discoverySuccess());

    const result = await handleMessage({ type: 'scan-all-courses', tabId: ACTIVE_TAB });

    expect(result).toMatchObject({ kind: 'success' });
    expect((chrome.tabs.sendMessage as ReturnType<typeof vi.fn>)).toHaveBeenCalled();
    const settings = localStore[DISCOVERY_KEY] as Record<string, unknown>;
    expect(settings.busy).toBe(false);
  });
});

describe('student corrections are additive', () => {
  it('keeps the original value and marks the task as edited', async () => {
    const repo = await tasksRepo();
    await repo.put(task());

    await handleMessage({
      type: 'correct-task',
      taskId: 'd2l:363:relational-algebra',
      field: 'dueIso',
      value: '2025-10-20T03:59:00.000Z',
    });

    const stored = await repo.get('d2l:363:relational-algebra');
    expect(stored?.due.iso).toBe('2025-10-20T03:59:00.000Z');
    expect(stored?.studentEdited).toBe(true);
    // The student's answer is authoritative from here on.
    expect(stored?.due.confidence).toBe('confirmed');
    // ...but what Motion originally read is not thrown away.
    expect(stored?.corrections).toHaveLength(1);
    expect(stored?.corrections[0]).toMatchObject({
      field: 'due.iso',
      originalValue: '2025-10-15T03:59:00.000Z',
    });
    // Nor is the raw source text.
    expect(stored?.due.raw).toBe('Due on Oct 14, 2025 11:59 PM');
  });

  it('settles a flagged completion with the student’s answer', async () => {
    const repo = await tasksRepo();
    const flagged = { ...task(), status: 'submitted' as const, statusReview: { reason: 'unverified-completion' as const, flaggedAt: '2025-09-01T00:00:00.000Z' } };
    await repo.put(flagged);
    await handleMessage({ type: 'correct-task', taskId: flagged.id, field: 'status', value: 'todo' });
    expect(await repo.get(flagged.id)).toMatchObject({ status: 'todo', statusReview: null, statusEvidence: [{ source: 'student', claim: 'not-submitted' }] });
  });

  it('refuses an answer about a completion that a page has since settled', async () => {
    const repo = await tasksRepo();
    const flagged = { ...task(), status: 'submitted' as const, statusReview: { reason: 'unverified-completion' as const, flaggedAt: '2025-09-01T00:00:00.000Z' } };
    await repo.put(flagged);
    const seen = statusRevision(flagged);
    const reopened = {
      ...flagged, status: 'todo' as const, statusReview: null,
      statusEvidence: [{ claim: 'reopened' as const, raw: 'Reopened', source: 'lms-page' as const, provenance: flagged.provenance, observedAt: '2025-09-02T00:00:00.000Z' }],
    };
    await repo.put(reopened);
    expect(await handleMessage({ type: 'confirm-completion', taskId: flagged.id, handedIn: true, seen })).toMatchObject({ updated: false });
    expect((await repo.get(flagged.id))?.status).toBe('todo');

    await repo.put(flagged);
    expect(await handleMessage({ type: 'confirm-completion', taskId: flagged.id, handedIn: false, seen })).toEqual({ updated: true });
    expect(await repo.get(flagged.id)).toMatchObject({ status: 'todo', statusReview: null, corrections: [{ field: 'status', correctedValue: 'todo' }] });
  });

  it('applies a deadline answer to the stored evidence, and refuses a stale one', async () => {
    const repo = await tasksRepo();
    await repo.put(task());
    const answer = (resolution: Extract<Message, { type: 'resolve-deadline' }>['resolution']) =>
      handleMessage({ type: 'resolve-deadline', taskId: task().id, resolution }) as Promise<{ updated: boolean; reason?: string }>;

    expect(await answer({ kind: 'correct', date: '2025-10-20', time: '17:00', seen: [] })).toEqual({ updated: true });
    const stored = await repo.get(task().id);
    expect(stored?.deadlineDecision?.kind).toBe('correction');
    expect(stored?.due).toMatchObject({ confidence: 'confirmed', zoneEvidence: 'explicit' });

    expect(await answer({ kind: 'correct', date: '2025-02-30', time: null, seen: [] })).toMatchObject({ updated: false, reason: expect.stringMatching(/does not exist/) });
    expect(await answer({ kind: 'use-source', readingId: 'gone', seen: [] })).toMatchObject({ updated: false, reason: expect.stringMatching(/have changed/) });
    expect(await answer({ kind: 'reopen' })).toEqual({ updated: true });
    expect((await repo.get(task().id))?.deadlineDecision).toBeNull();
  });

  it('records each correction rather than replacing the previous one', async () => {
    const repo = await tasksRepo();
    await repo.put(task());

    await handleMessage({
      type: 'correct-task',
      taskId: 'd2l:363:relational-algebra',
      field: 'title',
      value: 'First fix',
    });
    await handleMessage({
      type: 'correct-task',
      taskId: 'd2l:363:relational-algebra',
      field: 'weight',
      value: 20,
    });

    const stored = await repo.get('d2l:363:relational-algebra');
    expect(stored?.corrections).toHaveLength(2);
    expect(stored?.title).toBe('First fix');
    expect(stored?.weight).toBe(20);
  });

  it('reports rather than throws when the task is gone', async () => {
    const result = (await handleMessage({
      type: 'correct-task',
      taskId: 'does-not-exist',
      field: 'title',
      value: 'x',
    })) as { updated: boolean };
    expect(result.updated).toBe(false);
  });

  it('rejects a value of the wrong type instead of corrupting the record', async () => {
    const repo = await tasksRepo();
    await repo.put(task());

    const result = (await handleMessage({
      type: 'correct-task',
      taskId: 'd2l:363:relational-algebra',
      field: 'status',
      value: 'not-a-real-status',
    })) as { updated: boolean };

    expect(result.updated).toBe(false);
    expect((await repo.get('d2l:363:relational-algebra'))?.status).toBe('todo');
  });
});

describe('restricted pages', () => {
  it('stores nothing at all from a page marked restricted', async () => {
    const result = (await handleMessage({
      type: 'page-observed',
      url: 'https://mylearningspace.wlu.ca/d2l/lms/quizzing/user/attempt/quiz_attempt.d2l?ou=363',
      pageType: 'quiz-attempt',
      title: 'Quiz 2',
      detectionConfidence: 'high',
      warnings: [],
      restricted: true,
    }, ACTIVE_TAB)) as { stored: boolean };

    expect(result.stored).toBe(false);
    // A marker that the tab is restricted, and nothing else from the page.
    const stored = sessionStore[`observation:${ACTIVE_TAB}`] as Record<string, unknown>;
    expect(stored).toMatchObject({ restricted: true, url: null, title: '', warnings: [] });
  });

  it('records an ordinary page observation', async () => {
    const result = (await handleMessage({
      type: 'page-observed',
      url: 'https://mylearningspace.wlu.ca/d2l/home/363',
      pageType: 'course-home',
      title: 'CP363',
      detectionConfidence: 'high',
      warnings: [],
      restricted: false,
    }, ACTIVE_TAB)) as { stored: boolean };

    expect(result.stored).toBe(true);
    const stored = sessionStore[`observation:${ACTIVE_TAB}`] as Record<string, unknown>;
    expect(stored).toMatchObject({ pageType: 'course-home' });
  });
});

describe('panel state', () => {
  it('returns no course for a dashboard when a stored course has no external id', async () => {
    const db = await openDatabase();
    const courses = new Repository(db, STORE.courses, courseSchema);
    await courses.putMany([
      courseSchema.parse({
        id: 'd2l:missing-id',
        platformId: 'd2l',
        name: 'Course without external id',
        lastVerifiedAt: NOW,
        archived: false,
      }),
      courseSchema.parse({
        id: 'd2l:1234',
        platformId: 'd2l',
        name: 'Course 1234',
        externalId: '1234',
        lastVerifiedAt: NOW,
        archived: false,
      }),
    ]);

    await handleMessage({
      type: 'page-observed',
      url: 'https://mylearningspace.wlu.ca/d2l/home',
      pageType: 'dashboard',
      title: 'Dashboard',
      detectionConfidence: 'high',
      warnings: [],
      restricted: false,
    }, ACTIVE_TAB);

    const state = (await handleMessage({ type: 'get-state' })) as { course: unknown };
    expect(state.course).toBeNull();
  });

  it('does not claim a stored course on a dashboard or another course URL', async () => {
    const db = await openDatabase();
    const courses = new Repository(db, STORE.courses, courseSchema);
    const course = (id: string) => courseSchema.parse({
      id: `d2l:${id}`,
      platformId: 'd2l',
      name: `Course ${id}`,
      externalId: id,
      lastVerifiedAt: NOW,
      archived: false,
    });
    await courses.putMany([course('1234'), course('5678')]);

    await handleMessage({
      type: 'page-observed',
      url: 'https://mylearningspace.wlu.ca/d2l/home',
      pageType: 'dashboard',
      title: 'Dashboard',
      detectionConfidence: 'high',
      warnings: [],
      restricted: false,
    }, ACTIVE_TAB);
    expect((await buildPanelState()).course).toBeNull();

    await handleMessage({
      type: 'page-observed',
      url: 'https://mylearningspace.wlu.ca/d2l/home/12345',
      pageType: 'course-home',
      title: 'Other course',
      detectionConfidence: 'high',
      warnings: [],
      restricted: false,
    }, ACTIVE_TAB);
    expect((await buildPanelState()).course).toBeNull();

    await handleMessage({
      type: 'page-observed',
      url: 'https://mylearningspace.wlu.ca/d2l/lms/quizzing/user/attempt/1?ou=1234',
      pageType: 'quiz-attempt',
      title: 'Quiz attempt',
      detectionConfidence: 'high',
      warnings: [],
      restricted: true,
    }, ACTIVE_TAB);
    expect((await buildPanelState()).course).toBeNull();
  });

  it('matches the course id as a whole URL token', async () => {
    const db = await openDatabase();
    const courses = new Repository(db, STORE.courses, courseSchema);
    await courses.put(courseSchema.parse({
      id: 'd2l:1234',
      platformId: 'd2l',
      name: 'Course 1234',
      externalId: '1234',
      lastVerifiedAt: NOW,
      archived: false,
    }));
    await handleMessage({
      type: 'page-observed',
      url: 'https://mylearningspace.wlu.ca/d2l/home/1234?ou=1234',
      pageType: 'course-home',
      title: 'Course 1234',
      detectionConfidence: 'high',
      warnings: [],
      restricted: false,
    }, ACTIVE_TAB);

    expect((await buildPanelState()).course?.id).toBe('d2l:1234');
  });

  it('sorts dated work first and undated work last', async () => {
    const repo = await tasksRepo();
    await repo.putMany([
      task({ id: 'a', title: 'No date', due: { ...task().due, iso: null } }),
      task({ id: 'b', title: 'Later', due: { ...task().due, iso: '2025-12-01T00:00:00.000Z' } }),
      task({ id: 'c', title: 'Sooner', due: { ...task().due, iso: '2025-10-01T00:00:00.000Z' } }),
    ]);

    const state = (await handleMessage({ type: 'get-state' })) as { tasks: CourseTask[] };
    expect(state.tasks.map((t) => t.title)).toEqual(['Sooner', 'Later', 'No date']);
  });

  it('hides archived work', async () => {
    const repo = await tasksRepo();
    await repo.putMany([task({ id: 'a' }), task({ id: 'b', archived: true })]);
    const state = (await handleMessage({ type: 'get-state' })) as { tasks: CourseTask[] };
    expect(state.tasks).toHaveLength(1);
  });

  it('reports corrupted rows instead of hiding them', async () => {
    const db = await openDatabase();
    const transaction = db.transaction(STORE.tasks, 'readwrite');
    transaction.objectStore(STORE.tasks).put({ id: 'broken', courseId: 'x' });
    await new Promise((resolve) => {
      transaction.oncomplete = resolve;
    });

    const state = (await handleMessage({ type: 'get-state' })) as { corruptedRecords: number };
    expect(state.corruptedRecords).toBe(1);
  });
});

describe('source-linked notes', () => {
  it('stores the captured text as its own block with full provenance', async () => {
    const result = (await handleMessage({
      type: 'create-note',
      title: 'Normalization requirements',
      courseId: 'd2l:363',
      taskId: null,
      capturedText: 'Your submission must include the functional dependencies.',
      sourceUrl:
        'https://mylearningspace.wlu.ca/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=363&db=101',
      pageTitle: 'Assignment 2',
      pageType: 'assignment',
    })) as { noteId: string };

    const db = await openDatabase();
    const notes = new Repository(db, STORE.notes, noteSchema);
    const stored = await notes.get(result.noteId);

    expect(stored?.title).toBe('Normalization requirements');
    expect(stored?.blocks).toHaveLength(1);
    // The origin distinction is what makes AI labelling structural later.
    expect(stored?.blocks[0]?.origin).toBe('captured');
    expect(stored?.blocks[0]?.provenance).toMatchObject({
      pageTitle: 'Assignment 2',
      pageType: 'assignment',
      strategy: 'student-selection',
    });
    // A note without its source is a rumour, so the URL is mandatory.
    expect(stored?.blocks[0]?.provenance?.sourceUrl).toContain('mylearningspace.wlu.ca');
  });

  it('never produces a generated block in a release with no model', async () => {
    const result = (await handleMessage({
      type: 'create-note',
      title: 'Note',
      courseId: null,
      taskId: null,
      capturedText: 'Some text',
      sourceUrl: 'https://mylearningspace.wlu.ca/d2l/home/363',
      pageTitle: 'Home',
      pageType: 'course-home',
    })) as { noteId: string };

    const db = await openDatabase();
    const notes = new Repository(db, STORE.notes, noteSchema);
    const stored = await notes.get(result.noteId);
    expect(stored?.blocks.every((block) => block.origin !== 'generated')).toBe(true);
  });
});

describe('building a checklist from assignment instructions', () => {
  const CONTENT = {
    pageType: 'assignment',
    title: 'Assignment 2 — Normalization',
    url: 'https://mylearningspace.wlu.ca/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=363&db=101',
    text: 'Assignment 2 instructions',
    headings: ['Assignment 2'],
    links: [],
    instructionBlocks: [
      { kind: 'paragraph', text: 'This assignment explores normalization.' },
      { kind: 'list-item', text: 'You must cite at least 3 peer-reviewed sources in APA format.' },
      { kind: 'list-item', text: 'Submissions should be at least 1500 words.' },
      { kind: 'table-cell', text: 'Depth of analysis — worth 40 marks' },
    ],
    capturedAt: NOW,
    warnings: [],
  };

  function stubContentScript(response: unknown) {
    (chrome.tabs.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(async () => response);
  }

  it('uses the content URL when the observation belongs to a different course', async () => {
    const db = await openDatabase();
    const courses = new Repository(db, STORE.courses, courseSchema);
    await courses.putMany([
      courseSchema.parse({ id: 'd2l:9999', platformId: 'd2l', name: 'Course 9999', externalId: '9999', lastVerifiedAt: NOW, archived: false }),
      courseSchema.parse({ id: 'd2l:363', platformId: 'd2l', name: 'Course 363', externalId: '363', lastVerifiedAt: NOW, archived: false }),
    ]);
    await handleMessage({
      type: 'page-observed',
      url: 'https://mylearningspace.wlu.ca/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=9999&db=101',
      pageType: 'assignment',
      title: CONTENT.title,
      detectionConfidence: 'high',
      warnings: [],
      restricted: false,
    }, 7);
    stubContentScript({ content: CONTENT });

    const result = (await handleMessage({ type: 'build-checklist', tabId: 7, taskId: null })) as { checklistId: string };
    const checklists = new Repository(db, STORE.checklists, checklistSchema);
    expect((await checklists.get(result.checklistId))?.courseId).toBe('d2l:363');
  });

  it('creates a checklist whose every item traces back to the instructions', async () => {
    stubContentScript({ content: CONTENT });

    const result = (await handleMessage({
      type: 'build-checklist',
      tabId: 7,
      taskId: null,
    })) as { checklistId: string; items: number };

    expect(result.items).toBeGreaterThan(0);

    const db = await openDatabase();
    const checklists = new Repository(db, STORE.checklists, checklistSchema);
    const stored = await checklists.get(result.checklistId);

    expect(stored?.items.length).toBe(result.items);
    for (const item of stored?.items ?? []) {
      expect(item.provenance.sourceUrl).toBe(CONTENT.url);
      expect(item.provenance.strategy).toMatch(/^requirement:/);
      expect(item.done).toBe(false);
    }
    // The prose sentence that states no requirement is not on the list.
    expect(stored?.items.map((i) => i.text)).not.toContain(
      'This assignment explores normalization.',
    );
  });

  it('says it found nothing rather than inventing requirements', async () => {
    stubContentScript({
      content: { ...CONTENT, instructionBlocks: [{ kind: 'paragraph', text: 'Welcome to week 6.' }] },
    });

    const result = (await handleMessage({ type: 'build-checklist', tabId: 7, taskId: null })) as {
      checklistId: string | null;
      reason?: string;
    };

    expect(result.checklistId).toBeNull();
    expect(result.reason).toMatch(/could not find anything stated as a requirement/i);
  });

  it('reports plainly when the page has no instructions on it', async () => {
    stubContentScript({ content: { ...CONTENT, instructionBlocks: [] } });
    const result = (await handleMessage({ type: 'build-checklist', tabId: 7, taskId: null })) as {
      checklistId: string | null;
      reason?: string;
    };
    expect(result.checklistId).toBeNull();
    expect(result.reason).toMatch(/does not look like it has assignment instructions/i);
  });

  it('reports a page it could not read instead of throwing', async () => {
    stubContentScript(undefined);
    const result = (await handleMessage({ type: 'build-checklist', tabId: 7, taskId: null })) as {
      checklistId: string | null;
      reason?: string;
    };
    expect(result.checklistId).toBeNull();
    expect(result.reason).toMatch(/could not read/i);
  });

  it('lets the student tick an item off', async () => {
    stubContentScript({ content: CONTENT });
    const created = (await handleMessage({
      type: 'build-checklist',
      tabId: 7,
      taskId: null,
    })) as { checklistId: string };

    const db = await openDatabase();
    const checklists = new Repository(db, STORE.checklists, checklistSchema);
    const first = (await checklists.get(created.checklistId))!.items[0]!;

    await handleMessage({
      type: 'toggle-requirement',
      checklistId: created.checklistId,
      requirementId: first.id,
      done: true,
    });

    const updated = await checklists.get(created.checklistId);
    expect(updated?.items.find((i) => i.id === first.id)?.done).toBe(true);
  });

  it('keeps ticks and the student’s own items when the page is read again', async () => {
    const page = (...lines: string[]) =>
      stubContentScript({ content: { ...CONTENT, instructionBlocks: lines.map((text) => ({ kind: 'list-item', text })) } });
    const build = () => handleMessage({ type: 'build-checklist', tabId: 7, taskId: null }) as Promise<{ checklistId: string }>;
    page('Write between 900 and 1200 words.', 'Include a labelled sketch map.', 'Cite at least 3 sources in APA style.');
    const { checklistId } = await build();
    const checklists = new Repository(await openDatabase(), STORE.checklists, checklistSchema);
    const [length, map] = (await checklists.get(checklistId))!.items;
    for (const item of [length!, map!])
      await handleMessage({ type: 'toggle-requirement', checklistId, requirementId: item.id, done: true });
    await handleMessage({ type: 'add-requirement', checklistId, text: 'Ask a friend to proofread' });

    page('Write between 1000 and 1500 words.', 'Include a labelled sketch map.', 'Upload one PDF file.');
    expect((await build()).checklistId).toBe(checklistId);

    expect((await checklists.all()).records).toHaveLength(1);
    const { items } = (await checklists.get(checklistId))!;
    expect(items.map(({ text, done, manual, change }) => [text, done, manual, change?.kind ?? null])).toEqual([
      ['Write between 1000 and 1500 words.', true, false, 'reworded'],
      ['Include a labelled sketch map.', true, false, null],
      ['Cite at least 3 sources in APA style.', false, false, 'missing'],
      ['Ask a friend to proofread', false, true, null],
      ['Upload one PDF file.', false, false, 'new'],
    ]);
    expect(items[0]!.change?.previousText).toBe('Write between 900 and 1200 words.');

    // An instruction still on the page cannot be removed; one the page dropped can.
    const review = (item: Requirement, decision: 'keep' | 'remove') =>
      handleMessage({
        type: 'review-requirement', checklistId, requirementId: item.id, decision,
        seen: { text: item.text, noticedAt: item.change?.noticedAt ?? null },
      });
    expect(await review(items[1]!, 'remove')).toEqual({ checklist: null });
    expect(await review(items[2]!, 'remove')).toMatchObject({ checklist: { items: { length: 4 } } });

    // A panel still showing 1000 to 1500 words cannot acknowledge a change after that.
    page('Write between 1200 and 1800 words.', 'Include a labelled sketch map.', 'Upload one PDF file.');
    await build();
    expect(await review(items[0]!, 'keep')).toEqual({ checklist: null });
    const current = (await checklists.get(checklistId))!.items[0]!;
    expect(current).toMatchObject({ text: 'Write between 1200 and 1800 words.', change: { reviewed: false } });
    expect(await review(current, 'keep')).toMatchObject({ checklist: { items: { 0: { change: { reviewed: true } } } } });
  });

  it('keeps a separate checklist for another page', async () => {
    stubContentScript({ content: CONTENT });
    const first = (await handleMessage({ type: 'build-checklist', tabId: 7, taskId: null })) as { checklistId: string };
    stubContentScript({ content: { ...CONTENT, url: `${CONTENT.url.replace(/([?&]db=)\d+/, '')}&db=999` } });
    const second = (await handleMessage({ type: 'build-checklist', tabId: 7, taskId: null })) as { checklistId: string };
    expect(second.checklistId).not.toBe(first.checklistId);
  });
});

describe('reviewing a draft against a checklist', () => {
  it('reports coverage without storing the draft anywhere', async () => {
    (chrome.tabs.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(async () => ({
      content: {
        pageType: 'assignment',
        title: 'A2',
        url: 'https://mylearningspace.wlu.ca/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=363',
        text: '',
        headings: [],
        links: [],
        instructionBlocks: [
          { kind: 'list-item', text: 'You must discuss functional dependencies.' },
          { kind: 'list-item', text: 'You must cite at least 3 sources.' },
        ],
        capturedAt: NOW,
        warnings: [],
      },
    }));

    const created = (await handleMessage({
      type: 'build-checklist',
      tabId: 7,
      taskId: null,
    })) as { checklistId: string };

    const result = (await handleMessage({
      type: 'review-draft',
      checklistId: created.checklistId,
      draft: 'My report discusses functional dependencies across the schema in detail.',
    })) as { review: { findings: { coverage: string }[] } | null; summary: string };

    expect(result.review?.findings).toHaveLength(2);
    expect(result.review?.findings.some((f) => f.coverage === 'addressed')).toBe(true);
    expect(result.summary).toBeTruthy();

    // The student's own draft is their work in progress; Motion keeps no copy.
    const db = await openDatabase();
    const checklists = new Repository(db, STORE.checklists, checklistSchema);
    const stored = JSON.stringify(await checklists.get(created.checklistId));
    expect(stored).not.toContain('My report discusses');
  });

  it('reports a missing checklist rather than throwing', async () => {
    const result = (await handleMessage({
      type: 'review-draft',
      checklistId: 'gone',
      draft: 'text',
    })) as { review: null; summary: string };
    expect(result.review).toBeNull();
    expect(result.summary).toMatch(/no longer available/i);
  });
});

describe('drafting coursework for review', () => {
  function stubModel(availability: string, output?: string) {
    vi.stubGlobal('LanguageModel', {
      availability: async () => availability,
      create: async () => ({
        prompt: async () => output ?? '',
        promptStreaming: async function* () {
          yield output ?? '';
        },
        destroy: () => undefined,
      }),
    });
  }

  it('stores the draft as a labelled generated block', async () => {
    stubModel('available', 'A first draft about normalization.');

    const result = (await handleMessage({
      type: 'compose-draft',
      kind: 'full-draft',
      checklistId: null,
      title: 'Assignment 2',
    })) as { noteId: string; draft: string; label: string };

    expect(result.draft).toContain('normalization');
    expect(result.label).toMatch(/rewrite it in your own words/i);

    const db = await openDatabase();
    const notes = new Repository(db, STORE.notes, noteSchema);
    const stored = await notes.get(result.noteId);

    // The label travels with the data, not with whichever screen renders it.
    expect(stored?.blocks[0]?.origin).toBe('generated');
    expect(stored?.blocks[0]?.generatedBy).toBe('chrome-local');
  });

  it('surfaces claims the draft could not support', async () => {
    stubModel('available', 'Redundancy falls by 40% [needs a source]. Updates get simpler.');
    const result = (await handleMessage({
      type: 'compose-draft',
      kind: 'full-draft',
      checklistId: null,
      title: 'A2',
    })) as { unsupported: string[] };
    expect(result.unsupported).toHaveLength(1);
    expect(result.unsupported[0]).toContain('40%');
  });

  it('explains an unavailable model instead of failing silently', async () => {
    stubModel('unavailable');
    const result = (await handleMessage({
      type: 'compose-draft',
      kind: 'outline',
      checklistId: null,
      title: 'A2',
    })) as { noteId: string | null; reason?: string };

    expect(result.noteId).toBeNull();
    expect(result.reason).toMatch(/does not have an on-device model/i);
  });

  it('tells the student a download is needed rather than pretending to draft', async () => {
    stubModel('downloadable');
    const result = (await handleMessage({
      type: 'compose-draft',
      kind: 'outline',
      checklistId: null,
      title: 'A2',
    })) as { noteId: string | null; reason?: string };
    expect(result.noteId).toBeNull();
    expect(result.reason).toMatch(/download/i);
  });

  it('reports a generation failure without leaving a half-written note', async () => {
    vi.stubGlobal('LanguageModel', {
      availability: async () => 'available',
      create: async () => ({
        prompt: async () => {
          throw new Error('Model ran out of context.');
        },
        promptStreaming: async function* () {},
        destroy: () => undefined,
      }),
    });

    const result = (await handleMessage({
      type: 'compose-draft',
      kind: 'full-draft',
      checklistId: null,
      title: 'A2',
    })) as { noteId: string | null; reason?: string };

    expect(result.noteId).toBeNull();
    expect(result.reason).toMatch(/ran out of context/i);

    const db = await openDatabase();
    const notes = new Repository(db, STORE.notes, noteSchema);
    expect((await notes.all()).records).toHaveLength(0);
  });

  it('reports model availability for the panel', async () => {
    stubModel('available');
    const status = (await handleMessage({ type: 'model-status' })) as { availability: string };
    expect(status.availability).toBe('available');
  });
});

describe('talking to the content script', () => {
  it('addresses the main frame explicitly', async () => {
    const send = chrome.tabs.sendMessage as ReturnType<typeof vi.fn>;
    send.mockClear();
    send.mockImplementation(async () => undefined);

    await handleMessage({ type: 'request-extraction', tabId: 11 });

    expect(send).toHaveBeenCalledWith(11, { type: 'motion:extract' }, { frameId: 0 });
  });

  it('retries a listener that has not registered yet before giving up', async () => {
    const send = chrome.tabs.sendMessage as ReturnType<typeof vi.fn>;
    send.mockClear();
    let calls = 0;
    send.mockImplementation(async () => {
      calls += 1;
      if (calls === 1) throw new Error('Could not establish connection. Receiving end does not exist.');
      return undefined;
    });

    const result = (await handleMessage({ type: 'request-extraction', tabId: 11 })) as { requested: boolean };

    expect(calls).toBe(2);
    expect(result).toEqual({ requested: true });
    send.mockImplementation(async () => undefined);
  });

  it('reports that extraction was not requested when no content script answers', async () => {
    const send = chrome.tabs.sendMessage as ReturnType<typeof vi.fn>;
    send.mockClear();
    send.mockRejectedValue(new Error('Could not establish connection. Receiving end does not exist.'));

    const result = (await handleMessage({ type: 'request-extraction', tabId: 11 })) as { requested: boolean };

    // The tab is on a supported LMS host, so the only fix is a reload.
    expect(result).toEqual({
      requested: false,
      reason: 'content-script-missing',
      message: 'Reload this tab so Motion can read it.',
    });
    send.mockImplementation(async () => undefined);
  });

  it('declines without a reload hint when the silent tab is not a supported LMS page', async () => {
    const send = chrome.tabs.sendMessage as ReturnType<typeof vi.fn>;
    send.mockClear();
    send.mockRejectedValue(new Error('Could not establish connection. Receiving end does not exist.'));
    activeTabUrl = 'https://example.com/not-learn';

    const result = await handleMessage({ type: 'request-extraction', tabId: 11 });

    expect(result).toEqual({ requested: false });
    send.mockImplementation(async () => undefined);
  });
});

describe('the connection state the panel receives', () => {
  const observation = (pageType: PageType) => ({
    type: 'page-observed' as const,
    url: 'https://mylearningspace.wlu.ca/d2l/home/999999?ou=999999',
    pageType,
    title: 'Course',
    detectionConfidence: 'high' as const,
    warnings: [],
    restricted: false,
  });

  it('does not call an unsupported page supported', async () => {
    await handleMessage(observation('unsupported'), ACTIVE_TAB);
    const state = (await handleMessage({ type: 'get-state' })) as { connection: string };
    expect(state.connection).toBe('unsupported');
  });

  it('surfaces a signed-out page as its own state', async () => {
    await handleMessage(observation('signed-out'), ACTIVE_TAB);
    const state = (await handleMessage({ type: 'get-state' })) as { connection: string };
    expect(state.connection).toBe('signed-out');
  });

  it('calls a readable course page supported', async () => {
    await handleMessage(observation('course-home'), ACTIVE_TAB);
    const state = (await handleMessage({ type: 'get-state' })) as { connection: string };
    expect(state.connection).toBe('supported');
  });
});

describe('an observation from a restricted page', () => {
  it('shows restricted for the active tab even while another tab holds a course page', async () => {
    await handleMessage(
      {
        type: 'page-observed',
        url: 'https://mylearningspace.wlu.ca/d2l/home/999999?ou=999999',
        pageType: 'course-home',
        title: 'Course',
        detectionConfidence: 'high',
        warnings: [],
        restricted: false,
      },
      4,
    );

    await handleMessage(
      {
        type: 'page-observed',
        url: 'https://mylearningspace.wlu.ca/d2l/lms/quizzing/user/attempt/201?ou=999999',
        pageType: 'quiz-attempt',
        title: 'Quiz',
        detectionConfidence: 'high',
        warnings: [],
        restricted: true,
      },
      ACTIVE_TAB,
    );

    // ACTIVE_TAB is the graded attempt; tab 4 still holds its course page.
    const state = (await handleMessage({ type: 'get-state' })) as { connection: string; page: { url: string | null } };
    expect(state.connection).toBe('restricted');
    expect(state.page.url).toBeNull();

    // The other tab's observation survives: it is that tab's, not this one's.
    expect(sessionStore['observation:4']).toMatchObject({ pageType: 'course-home' });
  });

  it('stores nothing and drops the previous page rather than leaving it on screen', async () => {
    await handleMessage({
      type: 'page-observed',
      url: 'https://mylearningspace.wlu.ca/d2l/home/999999?ou=999999',
      pageType: 'course-home',
      title: 'Course',
      detectionConfidence: 'high',
      warnings: [],
      restricted: false,
    });

    const result = (await handleMessage({
      type: 'page-observed',
      url: 'https://mylearningspace.wlu.ca/d2l/lms/quizzing/user/attempt/201?ou=999999',
      pageType: 'quiz-attempt',
      title: 'Quiz',
      detectionConfidence: 'high',
      warnings: [],
      restricted: true,
    })) as { stored: boolean };

    expect(result).toEqual({ stored: false });
    const state = (await handleMessage({ type: 'get-state' })) as { connection: string; page: { url: string | null } };
    expect(state.connection).toBe('idle');
    expect(state.page.url).toBeNull();
  });
});

describe('a tab that navigates away', () => {
  it('is no longer described by the page it used to show', async () => {
    await handleMessage(
      {
        type: 'page-observed',
        url: 'https://mylearningspace.wlu.ca/d2l/home/999999?ou=999999',
        pageType: 'course-home',
        title: 'Course',
        detectionConfidence: 'high',
        warnings: [],
        restricted: false,
      },
      ACTIVE_TAB,
    );
    expect(sessionStore[`observation:${ACTIVE_TAB}`]).toBeDefined();

    await forgetTab(ACTIVE_TAB);

    expect(sessionStore[`observation:${ACTIVE_TAB}`]).toBeUndefined();
    const state = (await handleMessage({ type: 'get-state' })) as { connection: string; page: { url: string | null } };
    expect(state.connection).toBe('idle');
    expect(state.page.url).toBeNull();
  });
});

describe('popup workspace relevance', () => {
  it('does not offer Continue for a workspace retained from an earlier browser session', async () => {
    const url = 'https://mylearningspace.wlu.ca/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=363&db=202';
    activeTabUrl = url;
    Object.assign(chrome.tabs, { get: vi.fn(async () => ({ id: ACTIVE_TAB, url, windowId: 1, title: 'Synthetic Assignment 2' })) });
    const db = await openDatabase();
    await new Repository(db, STORE.courses, courseSchema).put(courseSchema.parse({
      id: 'd2l:363', platformId: 'd2l', name: 'Synthetic Course', code: 'CP363', externalId: '363', lastVerifiedAt: NOW, archived: false,
    }));
    await new Repository(db, STORE.sessions, agentSessionSchema).put(agentSessionSchema.parse({
      id: 'old-session', title: 'CP363 · Synthetic Assignment 2', goal: 'Work on Synthetic Assignment 2.', courseId: 'd2l:363',
      status: 'waiting', createdAt: NOW, updatedAt: NOW,
      workspace: { groupId: 7, groupTitle: 'Motion · CP363 · Synthetic Assignment 2', sessionKey: 'old-browser', ownedTabIds: [9], adoptedTabIds: [], releasedTabIds: [] },
      context: { sources: [{ url, title: 'Synthetic Assignment 2', kind: 'instructions', excluded: false, provenance: url, excerpt: '' }] },
    }));
    db.close();
    sessionStore['motion:browser-session'] = 'new-browser';
    await handleMessage({ type: 'page-observed', url, pageType: 'assignment', title: 'Synthetic Assignment 2', detectionConfidence: 'high', warnings: [], restricted: false }, ACTIVE_TAB);

    const state = await buildPopupLauncherState(ACTIVE_TAB);

    expect(state.connection).toBe('supported');
    expect(state.relevantSessionId).toBeNull();
    expect(popupActionsFor(state)).toContain('start-workspace');
  });
});

describe('dates found in course text', () => {
  const NEWS = 'https://mylearningspace.wlu.ca/d2l/lms/news/main.d2l?ou=363';
  const announce = (text: string, tasks: CourseTask[] = []) => handleMessage({
    type: 'extraction-result', requestId: '00000000-0000-4000-8000-000000000000', url: NEWS, course: null, tasks, content: null, warnings: [],
    dateMentions: [{
      text, courseId: task().courseId, links: [],
      provenance: { ...task().provenance, sourceUrl: NEWS, pageType: 'announcements', capturedAt: '2026-10-01T16:00:00.000Z' },
    }],
  });
  const title = 'Synthetic circuits lab';
  const row = () => task({ title, due: { iso: '2026-10-20T03:59:00.000Z', raw: 'Due Oct 19, 2026 11:59 PM', zoneEvidence: 'assumed-local', timeAssumed: false, confidence: 'high' } });

  it('are kept beside the date Brightspace shows, never in place of it', async () => {
    await (await tasksRepo()).put(row());
    await announce(`${title} is due October 14, 2026 at 11:59 PM.`);
    const stored = (await (await tasksRepo()).get(row().id))!;
    expect(stored.deadlineReadings?.map((entry) => [entry.source, entry.standing])).toEqual([['assignment-page', 'observed'], ['announcement', 'observed']]);
    expect(stored.studentEdited).toBe(false);
  });

  it('change nothing when they name no known task', async () => {
    await (await tasksRepo()).put(row());
    await announce('Something else entirely is due October 14, 2026.');
    expect(await (await tasksRepo()).get(row().id)).toEqual(row());
  });

  it('cannot carry an answer the student never gave', async () => {
    await announce('Nothing here.', [{
      ...row(), studentEdited: true,
      statusEvidence: [{ claim: 'submitted', raw: 'x', source: 'student', observedAt: '2026-10-01T16:00:00.000Z' }],
      corrections: [{ field: 'title', originalValue: 'a', correctedValue: 'b', correctedAt: '2026-10-01T16:00:00.000Z' }],
      deadlineDecision: { kind: 'source', readingId: 'x', decidedAt: '2026-10-01T16:00:00.000Z', basis: [] },
    }]);
    const stored = (await (await tasksRepo()).get(row().id))!;
    expect(stored).toMatchObject({ studentEdited: false, corrections: [] });
    expect(stored.deadlineDecision ?? null).toBeNull();
    expect(stored.statusEvidence ?? []).toEqual([]);
  });
});
