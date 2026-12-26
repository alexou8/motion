import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowEngine, type ApprovalStore, type StepCapability } from './engine';
import { InMemoryWorkflowStore } from '../storage/workflowStore';
import { canTransition, LEASE_TTL_MS, type WorkflowDefinition } from './types';
import type { ApprovalRequest } from '../policy';
import type { ReviewedTarget } from '../actor/contracts';

class MemoryApprovals implements ApprovalStore {
  readonly rows = new Map<string, ApprovalRequest>();
  async save(approval: ApprovalRequest) {
    this.rows.set(approval.id, approval);
  }
  async get(id: string) {
    return this.rows.get(id) ?? null;
  }
}

const START = new Date('2026-03-02T12:00:00.000Z');

function clock(start = START) {
  let current = start.getTime();
  return {
    now: () => new Date(current),
    advance: (ms: number) => {
      current += ms;
    },
  };
}

let idCounter = 0;
const newId = () => `id-${++idCounter}`;

const readOnlyDefinition: WorkflowDefinition = {
  id: 'scan-course',
  version: 1,
  title: 'Scan this course for deadlines',
  description: 'Reads the course pages you can already see and collects due dates.',
  plan: () => [
    { id: 'read', title: 'Read the assignment list', action: 'read-page' },
    { id: 'extract', title: 'Extract deadlines', action: 'extract-deadlines' },
  ],
};

function capability(action: StepCapability['action'], impl?: Partial<StepCapability>) {
  return {
    action,
    execute: async () => ({ kind: 'done' as const, result: `did ${action}` }),
    ...impl,
  } satisfies StepCapability;
}

function makeEngine(overrides: Partial<ConstructorParameters<typeof WorkflowEngine>[0]> = {}) {
  const time = clock();
  const store = new InMemoryWorkflowStore();
  const approvals = new MemoryApprovals();
  const engine = new WorkflowEngine({
    store,
    approvals,
    capabilities: [capability('read-page'), capability('extract-deadlines')],
    definitions: [readOnlyDefinition],
    now: time.now,
    newId,
    ownerId: 'worker-a',
    ...overrides,
  });
  return { engine, store, approvals, time };
}

beforeEach(() => {
  idCounter = 0;
});

describe('planning', () => {
  it('runs a read-only workflow to completion', async () => {
    const { engine } = makeEngine();
    const created = await engine.create('scan-course');
    const done = await engine.advance(created.id);

    expect(done?.status).toBe('completed');
    expect(done?.steps.map((s) => s.status)).toEqual(['done', 'done']);
    expect(done?.currentStepId).toBeNull();
    expect(done?.lease).toBeNull();
  });

  it('refuses to plan a step whose action has no capability', async () => {
    const { engine } = makeEngine({
      capabilities: [capability('read-page')], // extract-deadlines missing
    });
    await expect(engine.create('scan-course')).rejects.toThrow(/No capability/i);
  });

  it('rejects a definition with duplicate step ids', async () => {
    const broken: WorkflowDefinition = {
      id: 'broken',
      version: 1,
      title: 'Broken',
      description: '',
      plan: () => [
        { id: 'a', title: 'One', action: 'read-page' },
        { id: 'a', title: 'Two', action: 'read-page' },
      ],
    };
    const { engine } = makeEngine({ definitions: [readOnlyDefinition, broken] });
    await expect(engine.create('broken')).rejects.toThrow(/Duplicate step id/i);
  });

  it('records the definition version on the workflow', async () => {
    const { engine } = makeEngine();
    const created = await engine.create('scan-course');
    expect(created.definitionVersion).toBe(1);
  });
});

describe('resumption identifies steps by stable id, not index', () => {
  it('resumes at the right step after an update reorders the plan', async () => {
    const time = clock();
    const store = new InMemoryWorkflowStore();
    const approvals = new MemoryApprovals();

    // v1 runs the first step, then stalls on a blocked second step.
    const v1: WorkflowDefinition = {
      id: 'plan',
      version: 1,
      title: 'Plan',
      description: '',
      plan: () => [
        { id: 'read', title: 'Read', action: 'read-page' },
        { id: 'extract', title: 'Extract', action: 'extract-deadlines' },
      ],
    };

    const engine1 = new WorkflowEngine({
      store,
      approvals,
      capabilities: [
        capability('read-page'),
        capability('extract-deadlines', {
          execute: async () => ({ kind: 'blocked', reason: 'Sign in to continue.' }),
        }),
      ],
      definitions: [v1],
      now: time.now,
      newId,
      ownerId: 'worker-a',
    });

    const created = await engine1.create('plan');
    await engine1.advance(created.id);
    const stalled = await store.get(created.id);
    expect(stalled?.currentStepId).toBe('extract');
    expect(stalled?.status).toBe('blocked');

    // A later version inserts a step at the front. If resumption used an index,
    // the workflow would resume into the wrong action.
    const engine2 = new WorkflowEngine({
      store,
      approvals,
      capabilities: [capability('read-page'), capability('extract-deadlines')],
      definitions: [
        {
          ...v1,
          version: 2,
          plan: () => [
            { id: 'preflight', title: 'Check access', action: 'read-page' },
            { id: 'read', title: 'Read', action: 'read-page' },
            { id: 'extract', title: 'Extract', action: 'extract-deadlines' },
          ],
        },
      ],
      now: time.now,
      newId,
      ownerId: 'worker-b',
    });

    const resumed = await engine2.resume(created.id);
    expect(resumed?.status).toBe('completed');
    // It finished 'extract' — the step it was actually on.
    expect(resumed?.steps.find((s) => s.id === 'extract')?.status).toBe('done');
  });
});

describe('concurrency', () => {
  it('lets only one execution claim a workflow at a time', async () => {
    const time = clock();
    const store = new InMemoryWorkflowStore();
    const approvals = new MemoryApprovals();
    let concurrent = 0;
    let maxConcurrent = 0;

    const slow = capability('read-page', {
      execute: async () => {
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        await new Promise((r) => setTimeout(r, 5));
        concurrent -= 1;
        return { kind: 'done', result: 'read' };
      },
    });

    const options = {
      store,
      approvals,
      capabilities: [slow, capability('extract-deadlines')],
      definitions: [readOnlyDefinition],
      now: time.now,
      newId,
    };
    const a = new WorkflowEngine({ ...options, ownerId: 'worker-a' });
    const b = new WorkflowEngine({ ...options, ownerId: 'worker-b' });

    const created = await a.create('scan-course');
    await Promise.all([a.advance(created.id), b.advance(created.id)]);

    expect(maxConcurrent).toBe(1);
    const final = await store.get(created.id);
    expect(final?.status).toBe('completed');
    // Each step ran once, not twice.
    expect(final?.steps.every((s) => s.attempt === 1)).toBe(true);
  });

  it('lets another worker reclaim a lease left behind by a killed worker', async () => {
    const { engine, store, time } = makeEngine();
    const created = await engine.create('scan-course');

    // Simulate a worker that claimed the workflow and was then killed.
    await store.update(created.id, (current) => ({
      ...current,
      status: 'running',
      lease: {
        owner: 'dead-worker',
        generation: 1,
        expiresAt: new Date(time.now().getTime() + LEASE_TTL_MS).toISOString(),
      },
    }));

    // Before expiry, nobody else may take it.
    const blocked = await engine.advance(created.id);
    expect(blocked?.steps[0]?.status).toBe('pending');

    time.advance(LEASE_TTL_MS + 1);
    const recovered = await engine.advance(created.id);
    expect(recovered?.status).toBe('completed');
  });
});

describe('durable intents for side effects', () => {
  it('reconciles a prepared intent instead of repeating the effect', async () => {
    const time = clock();
    const store = new InMemoryWorkflowStore();
    const approvals = new MemoryApprovals();
    const execute = vi.fn(async () => ({
      kind: 'done' as const,
      result: 'opened tab',
      evidence: { tabId: 42 },
    }));
    const reconcile = vi.fn(async () => ({
      kind: 'done' as const,
      result: 'found the tab already open',
      evidence: { tabId: 42 },
    }));

    const definition: WorkflowDefinition = {
      id: 'open',
      version: 1,
      title: 'Open sources',
      description: '',
      plan: () => [{ id: 'open-tab', title: 'Open the rubric', action: 'open-tab' }],
    };

    const engine = new WorkflowEngine({
      store,
      approvals,
      capabilities: [{ action: 'open-tab', execute, reconcile }],
      definitions: [definition],
      now: time.now,
      newId,
      ownerId: 'worker-a',
    });

    const created = await engine.create('open');

    // Simulate a crash after the intent was prepared but before it completed.
    await store.update(created.id, (current) => ({
      ...current,
      status: 'running',
      lease: null,
      steps: current.steps.map((s) => ({
        ...s,
        status: 'running',
        attempt: 1,
        intent: {
          key: `${created.id}:open-tab:1`,
          state: 'prepared',
          evidence: {},
          updatedAt: time.now().toISOString(),
        },
      })),
    }));

    const recovered = await engine.recoverInterrupted();

    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
    expect(recovered[0]?.status).toBe('completed');
    const step = recovered[0]?.steps[0];
    expect(step?.intent?.state).toBe('applied');
    expect(step?.intent?.evidence).toEqual({ tabId: 42 });
  });

  it('runs the effect when reconciliation finds no evidence of it', async () => {
    const time = clock();
    const store = new InMemoryWorkflowStore();
    const approvals = new MemoryApprovals();
    const execute = vi.fn(async () => ({ kind: 'done' as const, result: 'opened tab' }));
    const reconcile = vi.fn(async () => null); // it never happened

    const engine = new WorkflowEngine({
      store,
      approvals,
      capabilities: [{ action: 'open-tab', execute, reconcile }],
      definitions: [
        {
          id: 'open',
          version: 1,
          title: 'Open',
          description: '',
          plan: () => [{ id: 'open-tab', title: 'Open', action: 'open-tab' }],
        },
      ],
      now: time.now,
      newId,
      ownerId: 'worker-a',
    });

    const created = await engine.create('open');
    await store.update(created.id, (current) => ({
      ...current,
      status: 'running',
      steps: current.steps.map((s) => ({
        ...s,
        status: 'running',
        attempt: 1,
        intent: {
          key: 'k',
          state: 'prepared',
          evidence: {},
          updatedAt: time.now().toISOString(),
        },
      })),
    }));

    await engine.recoverInterrupted();
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('does not replay an actor write after an interrupted worker step', async () => {
    const time = clock();
    const store = new InMemoryWorkflowStore();
    const execute = vi.fn(async () => ({ kind: 'done' as const, result: 'filled field' }));
    const engine = new WorkflowEngine({
      store,
      approvals: new MemoryApprovals(),
      capabilities: [{
        action: 'fill-form-field', execute,
        reconcile: async () => ({ kind: 'blocked' as const, reason: 'Review before retrying.' }),
      }],
      definitions: [{ id: 'actor', version: 1, title: 'Actor', description: '', plan: () => [{ id: 'fill', title: 'Fill', action: 'fill-form-field' }] }],
      now: time.now,
      newId,
      ownerId: 'worker-a',
      policyContext: async () => ({ assessmentRestricted: false, allowedConfigurable: new Set(['fill-form-field' as const]) }),
    });
    const created = await engine.create('actor');
    await store.update(created.id, (current) => ({
      ...current,
      status: 'running',
      steps: current.steps.map((step) => ({ ...step, status: 'running', attempt: 1, intent: { key: 'k', state: 'prepared', evidence: {}, updatedAt: START.toISOString() } })),
    }));
    const recovered = await engine.recoverInterrupted();
    expect(recovered[0]?.status).toBe('blocked');
    expect(execute).not.toHaveBeenCalled();
  });
});

describe('approval gate', () => {
  // 'edit-draft' is a configurable-tier action: automatic only when the
  // student has enabled it, otherwise it gates on approval like the old
  // "medium risk" tier did. (create-checklist moved to the automatic tier
  // under ARCH.md D5, so it no longer exercises this gate.)
  const gated: WorkflowDefinition = {
    id: 'checklist',
    version: 1,
    title: 'Build a checklist',
    description: '',
    plan: () => [
      { id: 'read', title: 'Read the instructions', action: 'read-page' },
      {
        id: 'make',
        title: 'Edit the checklist draft from the instructions',
        action: 'edit-draft',
        input: { target: 'CP363 Assignment 2', effect: 'Adds a checklist to your workspace.' },
      },
    ],
  };

  function gatedEngine() {
    const time = clock();
    const store = new InMemoryWorkflowStore();
    const approvals = new MemoryApprovals();
    const engine = new WorkflowEngine({
      store,
      approvals,
      capabilities: [capability('read-page'), capability('edit-draft')],
      definitions: [gated],
      now: time.now,
      newId,
      ownerId: 'worker-a',
    });
    return { engine, store, approvals, time };
  }

  it('stops and asks before a medium-risk step', async () => {
    const { engine, approvals } = gatedEngine();
    const created = await engine.create('checklist');
    const parked = await engine.advance(created.id);

    expect(parked?.status).toBe('awaiting-approval');
    expect(parked?.steps.find((s) => s.id === 'make')?.status).toBe('awaiting-approval');

    const pending = [...approvals.rows.values()];
    expect(pending).toHaveLength(1);
    expect(pending[0]?.target).toBe('CP363 Assignment 2');
    expect(pending[0]?.effect).toMatch(/checklist/i);
  });

  it('proceeds once approved', async () => {
    const { engine, approvals } = gatedEngine();
    const created = await engine.create('checklist');
    await engine.advance(created.id);

    const approvalId = [...approvals.rows.keys()][0]!;
    const done = await engine.decideApproval(approvalId, true);
    expect(done?.status).toBe('completed');
  });

  it('skips the step and carries on when declined', async () => {
    const { engine, approvals } = gatedEngine();
    const created = await engine.create('checklist');
    await engine.advance(created.id);

    const approvalId = [...approvals.rows.keys()][0]!;
    const result = await engine.decideApproval(approvalId, false);

    expect(result?.steps.find((s) => s.id === 'make')?.status).toBe('skipped');
    expect(result?.status).toBe('completed');
  });

  it('does not act on an approval that was never granted', async () => {
    const { engine, store } = gatedEngine();
    const created = await engine.create('checklist');
    await engine.advance(created.id);
    // Advancing again must not sneak past the pending gate.
    await engine.advance(created.id);
    const current = await store.get(created.id);
    expect(current?.status).toBe('awaiting-approval');
    expect(current?.steps.find((s) => s.id === 'make')?.status).toBe('awaiting-approval');
  });
});

describe('prohibited actions', () => {
  it('refuses a statically prohibited action even with a capability registered', async () => {
    const time = clock();
    const store = new InMemoryWorkflowStore();
    const approvals = new MemoryApprovals();
    const execute = vi.fn(async () => ({ kind: 'done' as const, result: 'answered' }));

    const engine = new WorkflowEngine({
      store,
      approvals,
      capabilities: [{ action: 'act-in-graded-quiz', execute }],
      definitions: [
        {
          id: 'bad',
          version: 1,
          title: 'Answer the quiz',
          description: '',
          plan: () => [{ id: 'answer', title: 'Answer the quiz', action: 'act-in-graded-quiz' }],
        },
      ],
      now: time.now,
      newId,
      ownerId: 'worker-a',
    });

    const created = await engine.create('bad');
    const result = await engine.advance(created.id);

    expect(execute).not.toHaveBeenCalled();
    expect(result?.status).toBe('failed');
    expect(result?.steps[0]?.error).toMatch(/does not perform/i);
  });

  it('forbids fill/click/submit inside a restricted assessment context even with a forged approved record', async () => {
    for (const action of ['fill-form-field', 'click-element', 'submit-assignment'] as const) {
      const time = clock();
      const store = new InMemoryWorkflowStore();
      const approvals = new MemoryApprovals();
      const execute = vi.fn(async () => ({ kind: 'done' as const, result: 'did it' }));

      const engine = new WorkflowEngine({
        store,
        approvals,
        capabilities: [{ action, execute }],
        definitions: [
          {
            id: 'graded',
            version: 1,
            title: 'Act on a graded attempt',
            description: '',
            plan: () => [{ id: 'act', title: 'Act', action }],
          },
        ],
        now: time.now,
        newId,
        ownerId: 'worker-a',
        // Simulates the target tab being a restricted assessment context.
        policyContext: async () => ({ assessmentRestricted: true, allowedConfigurable: new Set([action]) }),
      });

      const created = await engine.create('graded');

      // Forge an approved, unconsumed, unexpired approval record directly in
      // the store — as if a stale or tampered record already existed.
      await approvals.save({
        id: 'forged',
        workflowId: created.id,
        stepId: 'act',
        action,
        risk: 'high',
        summary: 'forged',
        target: 'forged',
        effect: 'forged',
        reversible: true,
        payload: {},
        status: 'approved',
        requestedAt: time.now().toISOString(),
        decidedAt: time.now().toISOString(),
        expiresAt: null,
        consumedAt: null,
      });
      await store.update(created.id, (current) => ({
        ...current,
        steps: current.steps.map((s) => (s.id === 'act' ? { ...s, approvalId: 'forged' } : s)),
      }));

      const result = await engine.advance(created.id);

      expect(execute).not.toHaveBeenCalled();
      expect(result?.status).toBe('failed');
      expect(result?.steps[0]?.error).toMatch(/graded attempt/i);
    }
  });
});

describe('fresh-confirmation approvals', () => {
  const freshDef: WorkflowDefinition = {
    id: 'submit-flow',
    version: 1,
    title: 'Submit the assignment',
    description: '',
    plan: () => [
      {
        id: 'submit',
        title: 'Submit the assignment',
        action: 'submit-assignment',
        input: { target: 'CP363 Assignment 2', file: 'report.pdf' },
      },
    ],
  };

  function freshEngine(overrides: Partial<ConstructorParameters<typeof WorkflowEngine>[0]> = {}) {
    const time = clock();
    const store = new InMemoryWorkflowStore();
    const approvals = new MemoryApprovals();
    const execute = vi.fn(async () => ({ kind: 'done' as const, result: 'submitted' }));
    const engine = new WorkflowEngine({
      store,
      approvals,
      capabilities: [{ action: 'submit-assignment', execute }],
      definitions: [freshDef],
      now: time.now,
      newId,
      ownerId: 'worker-a',
      ...overrides,
    });
    return { engine, store, approvals, time, execute };
  }

  it('configurable auto-runs only when the student allowed it; fresh-confirmation never does', async () => {
    const { engine, execute } = freshEngine({
      policyContext: async () => ({
        assessmentRestricted: false,
        allowedConfigurable: new Set(['submit-assignment']), // irrelevant: submit is fresh-confirmation, not configurable
      }),
    });
    const created = await engine.create('submit-flow');
    const parked = await engine.advance(created.id);
    expect(parked?.status).toBe('awaiting-approval');
    expect(execute).not.toHaveBeenCalled();
  });

  it('runs once approved, and the approval cannot be replayed after the workflow completes', async () => {
    const { engine, approvals, execute } = freshEngine();
    const created = await engine.create('submit-flow');
    await engine.advance(created.id);
    const approvalId = [...approvals.rows.keys()][0]!;

    const done = await engine.decideApproval(approvalId, true);
    expect(done?.status).toBe('completed');
    expect(execute).toHaveBeenCalledTimes(1);

    const consumed = await approvals.get(approvalId);
    expect(consumed?.consumedAt).not.toBeNull();

    // Replaying decideApproval (e.g. a duplicate UI click, or a resumed
    // execution reusing the approval) must not run the capability again.
    const replayed = await engine.decideApproval(approvalId, true);
    expect(replayed).toBeNull(); // no longer pending, decideApproval refuses outright
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('a stored tier that contradicts the action cannot authorize it, and is asked again', async () => {
    const { engine, approvals, execute } = freshEngine();
    const created = await engine.create('submit-flow');
    await engine.advance(created.id);
    const approvalId = [...approvals.rows.keys()][0]!;
    // As if the stored record were corrupted or edited to claim a weaker tier,
    // which carries no mandatory expiry.
    await approvals.save({ ...(await approvals.get(approvalId))!, tier: 'configurable' });

    const after = await engine.decideApproval(approvalId, true);
    expect(execute).not.toHaveBeenCalled();
    expect(after?.status).toBe('awaiting-approval');
    expect((await approvals.get(approvalId))?.status).toBe('expired');
    const asked = [...approvals.rows.values()].find((row) => row.status === 'pending');
    expect(asked?.tier).toBe('fresh-confirmation');

    // The fresh, consistent request still works.
    await engine.decideApproval(asked!.id, true);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('a stored approval that does not say when it was given lapses, and is asked again', async () => {
    const { engine, store, approvals, time, execute } = freshEngine();
    const created = await engine.create('submit-flow');
    await engine.advance(created.id);
    const [stored] = [...approvals.rows.values()];
    // As if the worker stopped right after the answer was saved.
    await approvals.save({ ...stored!, status: 'approved', decidedAt: null, expiresAt: new Date(time.now().getTime() + 60_000).toISOString() });
    await store.update(created.id, (current) => ({ ...current, status: 'running' }));

    expect((await engine.advance(created.id))?.status).toBe('awaiting-approval');
    expect(execute).not.toHaveBeenCalled();
    expect((await approvals.get(stored!.id))?.status).toBe('expired');
    const asked = [...approvals.rows.values()].find((row) => row.status === 'pending');
    expect((await engine.decideApproval(asked!.id, true))?.status).toBe('completed');
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('a question asked before digests were SHA-256 lapses when answered, and is asked again', async () => {
    const { engine, approvals, execute } = freshEngine();
    const created = await engine.create('submit-flow');
    await engine.advance(created.id);
    const [stored] = [...approvals.rows.values()];
    // What 0.2.0 stored for this same step: 32-bit FNV-1a of the canonical action, target and payload.
    await approvals.save({ ...stored!, targetDigest: '9f47e375' });

    expect((await engine.decideApproval(stored!.id, true))?.status).toBe('awaiting-approval');
    expect(execute).not.toHaveBeenCalled();
    expect((await approvals.get(stored!.id))?.status).toBe('expired');
    const asked = [...approvals.rows.values()].find((row) => row.status === 'pending');
    expect(asked?.targetDigest).toMatch(/^[0-9a-f]{64}$/);
    expect((await engine.decideApproval(asked!.id, true))?.status).toBe('completed');
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('an approval for one payload cannot execute a different payload (digest mismatch re-asks)', async () => {
    const { engine, store, approvals, execute } = freshEngine();
    const created = await engine.create('submit-flow');
    await engine.advance(created.id);
    const approvalId = [...approvals.rows.keys()][0]!;

    // Mutate the step's input after the approval was requested, as if a
    // planner or a race changed what would actually be submitted.
    await store.update(created.id, (current) => ({
      ...current,
      steps: current.steps.map((s) =>
        s.id === 'submit' ? { ...s, input: { ...s.input, file: 'different.pdf' } } : s,
      ),
    }));

    await engine.decideApproval(approvalId, true);
    expect(execute).not.toHaveBeenCalled();

    const after = await store.get(created.id);
    expect(after?.status).toBe('awaiting-approval');
    // A brand new approval was requested for the new payload.
    expect(approvals.rows.size).toBe(2);
  });

  it('an expired fresh-confirmation approval re-asks instead of executing', async () => {
    const { engine, store, approvals, time, execute } = freshEngine();
    const created = await engine.create('submit-flow');
    await engine.advance(created.id);
    const approvalId = [...approvals.rows.keys()][0]!;

    await engine.decideApproval(approvalId, true);
    // decideApproval already advanced and executed synchronously in this
    // in-memory setup; instead, simulate an approval that was granted but
    // whose TTL elapsed before the engine got back to it (e.g. worker was
    // killed and restarted after the window closed).
    await approvals.save({
      ...(await approvals.get(approvalId))!,
      consumedAt: null,
      status: 'approved',
      expiresAt: new Date(time.now().getTime() - 1).toISOString(),
    });
    execute.mockClear();

    await store.update(created.id, (current) => ({
      ...current,
      status: 'running',
      steps: current.steps.map((s) =>
        s.id === 'submit' ? { ...s, status: 'pending', attempt: 0, approvalId } : s,
      ),
      currentStepId: 'submit',
    }));

    const result = await engine.advance(created.id);
    expect(execute).not.toHaveBeenCalled();
    expect(result?.status).toBe('awaiting-approval');
    const reAsked = [...approvals.rows.values()].find((a) => a.status === 'pending');
    expect(reAsked).toBeDefined();
  });

  it('a consumed approval cannot run twice even under two concurrent advance() calls', async () => {
    const time = clock();
    const store = new InMemoryWorkflowStore();
    const approvals = new MemoryApprovals();
    let calls = 0;
    const execute = vi.fn(async () => {
      calls += 1;
      return { kind: 'done' as const, result: `submitted #${calls}` };
    });
    const engine = new WorkflowEngine({
      store,
      approvals,
      capabilities: [{ action: 'submit-assignment', execute }],
      definitions: [freshDef],
      now: time.now,
      newId,
      ownerId: 'worker-a',
    });

    const created = await engine.create('submit-flow');
    await engine.advance(created.id);
    const approvalId = [...approvals.rows.keys()][0]!;

    await approvals.save({
      ...(await approvals.get(approvalId))!,
      status: 'approved',
      // As decideApproval would record it: fresh confirmations always carry the time of the answer and an expiry.
      decidedAt: time.now().toISOString(),
      expiresAt: new Date(time.now().getTime() + 60_000).toISOString(),
    });
    await store.update(created.id, (current) => ({
      ...current,
      status: 'running',
      steps: current.steps.map((s) => (s.id === 'submit' ? { ...s, status: 'pending' } : s)),
      currentStepId: 'submit',
    }));

    await Promise.all([engine.advance(created.id), engine.advance(created.id)]);

    expect(execute).toHaveBeenCalledTimes(1);
    const final = await store.get(created.id);
    expect(final?.status).toBe('completed');
  });
});

describe('failure handling', () => {
  it('schedules a retry with backoff and gives up after the limit', async () => {
    const time = clock();
    const store = new InMemoryWorkflowStore();
    const approvals = new MemoryApprovals();
    const scheduleRetry = vi.fn();
    const execute = vi.fn(async () => {
      throw new Error('network hiccup');
    });

    const engine = new WorkflowEngine({
      store,
      approvals,
      capabilities: [{ action: 'read-page', execute }],
      definitions: [
        {
          id: 'flaky',
          version: 1,
          title: 'Flaky',
          description: '',
          plan: () => [{ id: 'read', title: 'Read', action: 'read-page' }],
        },
      ],
      now: time.now,
      newId,
      ownerId: 'worker-a',
      scheduleRetry,
    });

    const created = await engine.create('flaky');

    await engine.advance(created.id);
    expect(scheduleRetry).toHaveBeenCalledTimes(1);
    const current = await store.get(created.id);
    expect(current?.status).toBe('retry-scheduled');

    time.advance(60_000);
    await engine.advance(created.id);
    time.advance(60_000);
    const final = await engine.advance(created.id);

    expect(execute).toHaveBeenCalledTimes(3);
    expect(final?.status).toBe('failed');
    expect(final?.steps[0]?.error).toMatch(/network hiccup/);
  });

  it('pauses on a blocker and preserves progress', async () => {
    const time = clock();
    const store = new InMemoryWorkflowStore();
    const approvals = new MemoryApprovals();
    const engine = new WorkflowEngine({
      store,
      approvals,
      capabilities: [
        capability('read-page'),
        capability('extract-deadlines', {
          execute: async () => ({ kind: 'blocked', reason: 'Sign in to Brightspace to continue.' }),
        }),
      ],
      definitions: [readOnlyDefinition],
      now: time.now,
      newId,
      ownerId: 'worker-a',
    });

    const created = await engine.create('scan-course');
    const blocked = await engine.advance(created.id);

    expect(blocked?.status).toBe('blocked');
    expect(blocked?.warnings).toContain('Sign in to Brightspace to continue.');
    // The completed first step is not lost.
    expect(blocked?.steps.find((s) => s.id === 'read')?.status).toBe('done');
  });
});

describe('student controls', () => {
  it('pause stops the workflow and drops the lease', async () => {
    const { engine } = makeEngine();
    const created = await engine.create('scan-course');
    const paused = await engine.pause(created.id);
    expect(paused?.status).toBe('paused');
    expect(paused?.lease).toBeNull();

    // A paused workflow is not claimable.
    const after = await engine.advance(created.id);
    expect(after?.status).toBe('paused');
  });

  it('cancel is terminal and cannot be resumed', async () => {
    const { engine } = makeEngine();
    const created = await engine.create('scan-course');
    await engine.cancel(created.id);
    const resumed = await engine.resume(created.id);
    expect(resumed?.status).toBe('cancelled');
  });

  it('retry clears the attempt count and runs again', async () => {
    const time = clock();
    const store = new InMemoryWorkflowStore();
    const approvals = new MemoryApprovals();
    let calls = 0;
    const engine = new WorkflowEngine({
      store,
      approvals,
      capabilities: [
        {
          action: 'read-page',
          execute: async () => {
            calls += 1;
            if (calls <= 3) throw new Error('boom');
            return { kind: 'done', result: 'read at last' };
          },
        },
      ],
      definitions: [
        {
          id: 'flaky',
          version: 1,
          title: 'Flaky',
          description: '',
          plan: () => [{ id: 'read', title: 'Read', action: 'read-page' }],
        },
      ],
      now: time.now,
      newId,
      ownerId: 'worker-a',
    });

    const created = await engine.create('flaky');
    await engine.advance(created.id);
    time.advance(60_000);
    await engine.advance(created.id);
    time.advance(60_000);
    const failed = await engine.advance(created.id);
    expect(failed?.status).toBe('failed');

    const retried = await engine.retry(created.id);
    expect(retried?.status).toBe('completed');
    expect(retried?.steps[0]?.result).toBe('read at last');
  });
});

describe('recovery', () => {
  it('schedules lease recovery when a step is claimed', async () => {
    const scheduleLease = vi.fn();
    const { engine } = makeEngine({ scheduleLease });
    const created = await engine.create('scan-course');

    await engine.advance(created.id);

    expect(scheduleLease).toHaveBeenCalledWith(created.id, expect.any(Date));
    const scheduledAt = scheduleLease.mock.calls[0]?.[1] as Date;
    expect(scheduledAt.getTime()).toBe(START.getTime() + LEASE_TTL_MS);
  });

  it('leaves workflows waiting on a person alone', async () => {
    const { engine, store } = makeEngine();
    const created = await engine.create('scan-course');
    await store.update(created.id, (c) => ({ ...c, status: 'awaiting-approval' }));

    const resumed = await engine.recoverInterrupted();
    expect(resumed).toHaveLength(0);
    expect((await store.get(created.id))?.status).toBe('awaiting-approval');
  });

  it('does not resurrect a cancelled workflow', async () => {
    const { engine, store } = makeEngine();
    const created = await engine.create('scan-course');
    await engine.cancel(created.id);
    await engine.recoverInterrupted();
    expect((await store.get(created.id))?.status).toBe('cancelled');
  });

  it('re-arms an alarm for a retry that is not yet due', async () => {
    const scheduleRetry = vi.fn();
    const { engine, store, time } = makeEngine({ scheduleRetry });
    const created = await engine.create('scan-course');
    await store.update(created.id, (c) => ({
      ...c,
      status: 'retry-scheduled',
      retryAt: new Date(time.now().getTime() + 30_000).toISOString(),
    }));

    await engine.recoverInterrupted();
    expect(scheduleRetry).toHaveBeenCalledWith(created.id, expect.any(Date));
  });
});

describe('transition table', () => {
  it('forbids leaving a terminal state', () => {
    expect(canTransition('completed', 'running')).toBe(false);
    expect(canTransition('cancelled', 'running')).toBe(false);
  });

  it('allows the paths the engine actually uses', () => {
    expect(canTransition('queued', 'running')).toBe(true);
    expect(canTransition('running', 'awaiting-approval')).toBe(true);
    expect(canTransition('awaiting-approval', 'running')).toBe(true);
    expect(canTransition('running', 'retry-scheduled')).toBe(true);
    expect(canTransition('paused', 'running')).toBe(true);
  });
});

describe('claims after a pause', () => {
  /** Two runs of one step, each finished by hand, so either can end last. */
  function suspended() {
    const finish: ((outcome: { kind: 'done'; result: string } | Error) => void)[] = [];
    const current: (() => Promise<boolean>)[] = [];
    const scheduleRetry = vi.fn();
    const made = makeEngine({
      scheduleRetry,
      capabilities: [
        capability('read-page', {
          execute: (context) => {
            current.push(context.stillCurrent);
            return new Promise((resolve, reject) => {
              finish.push((outcome) => (outcome instanceof Error ? reject(outcome) : resolve(outcome)));
            });
          },
        }),
        capability('extract-deadlines'),
      ],
    });
    return { ...made, finish, current, scheduleRetry };
  }

  async function pausedAndResumed(test: ReturnType<typeof suspended>) {
    const { engine, finish } = test;
    const { id } = await engine.create('scan-course');
    const first = engine.advance(id);
    await vi.waitFor(() => expect(finish).toHaveLength(1));
    await engine.pause(id);
    const second = engine.resume(id);
    await vi.waitFor(() => expect(finish).toHaveLength(2));
    return { id, first, second };
  }

  it('never commits the result of the run that was paused', async () => {
    const test = suspended();
    const { id, first, second } = await pausedAndResumed(test);
    expect(await test.current[0]!()).toBe(false);
    expect(await test.current[1]!()).toBe(true);

    test.finish[0]!({ kind: 'done', result: 'stale' });
    await first;
    const during = await test.store.get(id);
    expect(during?.steps[0]).toMatchObject({ status: 'running', result: null });
    // The stale run must not release the claim it no longer holds either.
    expect(during?.lease).not.toBeNull();

    test.finish[1]!({ kind: 'done', result: 'fresh' });
    await second;
    expect((await test.store.get(id))?.steps[0]?.result).toBe('fresh');
  });

  it('ignores a failure from the run that was paused, and schedules nothing for it', async () => {
    const test = suspended();
    const { id, first, second } = await pausedAndResumed(test);
    test.finish[0]!(new Error('stale failure'));
    await first;
    expect(test.scheduleRetry).not.toHaveBeenCalled();
    expect((await test.store.get(id))?.steps[0]).toMatchObject({ status: 'running', error: null });
    test.finish[1]!({ kind: 'done', result: 'fresh' });
    await second;
    expect((await test.store.get(id))?.status).toBe('completed');
  });

  it('does not let a run paused during its policy check fail or park the step', async () => {
    let release: (() => void) | undefined;
    const { engine, store } = makeEngine({
      policyContext: async () => {
        await new Promise<void>((resolve) => { release = resolve; });
        return { assessmentRestricted: true, allowedConfigurable: new Set() };
      },
      capabilities: [capability('fill-form-field')],
      definitions: [{ ...readOnlyDefinition, plan: () => [{ id: 'fill', title: 'Fill', action: 'fill-form-field' }] }],
    });
    const { id } = await engine.create('scan-course');
    const run = engine.advance(id);
    await vi.waitFor(() => expect(release).toBeDefined());
    await engine.pause(id);
    release!();
    await run;
    expect(await store.get(id)).toMatchObject({ status: 'paused', steps: [{ status: 'pending' }] });
  });

  it('keeps counting claims across steps, pauses and retries', async () => {
    const { engine, store } = makeEngine();
    const { id } = await engine.create('scan-course');
    await engine.advance(id);
    const afterRun = (await store.get(id))!.claimSeq;
    expect(afterRun).toBeGreaterThan(1);
  });
});

describe('an approval is for the page as it was reviewed', () => {
  const submit: WorkflowDefinition = {
    id: 'submit',
    version: 1,
    title: 'Submit',
    description: '',
    plan: () => [
      { id: 'send', title: 'Submit Assignment 2', action: 'submit-assignment', input: { target: 'Assignment 2' } },
    ],
  };
  const target = (label: string): ReviewedTarget => ({
    request: 'click',
    origin: 'https://school.brightspace.com',
    page: 'assignment-1',
    role: 'button',
    tag: 'button',
    label,
    formMethod: 'post',
    destination: 'https://school.brightspace.com/d2l/submit',
    contents: 'digest',
  });

  /** A page with one button; the capability refuses when it no longer matches, as the actor does. */
  function page() {
    const state = { label: 'Submit', draft: 'First draft', sent: 0, restricted: false };
    const approvals = new MemoryApprovals();
    const engine = new WorkflowEngine({
      store: new InMemoryWorkflowStore(),
      approvals,
      definitions: [submit],
      now: clock().now,
      newId,
      ownerId: 'worker-a',
      capabilities: [
        {
          action: 'submit-assignment',
          review: async () =>
            state.restricted
              ? { kind: 'blocked', reason: 'This page is a graded attempt.' }
              : { kind: 'target', target: target(state.label), sends: [{ name: 'comments', kind: 'text' as const, value: state.draft }] },
          execute: async ({ reviewed }) => {
            if (reviewed?.label !== state.label)
              return { kind: 'review-again', reason: `The control now says ${state.label}.` };
            state.sent += 1;
            return { kind: 'done', result: 'Submitted.' };
          },
        },
      ],
    });
    const pending = () => [...approvals.rows.values()].filter((row) => row.status === 'pending');
    return { state, approvals, engine, pending };
  }

  it('records the live control, not the words the plan used for it', async () => {
    const { engine, pending } = page();
    await engine.advance((await engine.create('submit')).id);
    expect(pending()).toHaveLength(1);
    expect(pending()[0]).toMatchObject({ reviewed: target('Submit') });
    expect(pending()[0]!.target).toContain('Submit');
    expect(pending()[0]!.target).toContain('school.brightspace.com/d2l/submit');
  });

  it('spends the answer and asks again when the page changed, then acts on the new answer', async () => {
    const { engine, state, approvals, pending } = page();
    const created = await engine.create('submit');
    await engine.advance(created.id);
    const first = pending()[0]!;

    state.label = 'Delete';
    const after = await engine.decideApproval(first.id, true);
    expect(state.sent).toBe(0);
    expect(after?.status).toBe('awaiting-approval');
    expect(approvals.rows.get(first.id)?.consumedAt).toBeTruthy();
    expect(pending()).toHaveLength(1);
    const second = pending()[0]!;
    expect(second.id).not.toBe(first.id);
    expect(second.reviewed?.label).toBe('Delete');
    expect(second.askedAgainBecause).toContain('Delete');

    await engine.decideApproval(first.id, true);
    expect(state.sent).toBe(0);

    const done = await engine.decideApproval(second.id, true);
    expect(done?.status).toBe('completed');
    expect(state.sent).toBe(1);
  });

  it('shows what would be sent while the question is open, and keeps no copy after', async () => {
    const { engine, state, approvals, pending } = page();
    await engine.advance((await engine.create('submit')).id);
    const first = pending()[0]!;
    expect(first.sends).toMatchObject([{ name: 'comments', value: 'First draft' }]);

    state.label = 'Delete';
    state.draft = 'Second draft';
    await engine.decideApproval(first.id, true);
    expect(pending()[0]!.sends).toMatchObject([{ value: 'Second draft' }]);
    await engine.cancel(first.workflowId);
    expect(pending()).toEqual([]);
    expect(JSON.stringify([...approvals.rows.values()])).not.toMatch(/First draft|Second draft/);
  });

  it('does not use an approval saved without a record of what was reviewed', async () => {
    const { engine, state, approvals, pending } = page();
    const created = await engine.create('submit');
    await engine.advance(created.id);
    const { reviewed: _reviewed, ...old } = pending()[0]!;
    approvals.rows.set(old.id, old);
    await engine.decideApproval(old.id, true);
    expect(state.sent).toBe(0);
    expect(pending()).toHaveLength(1);
    expect(pending()[0]!.id).not.toBe(old.id);
  });

  it('asks nothing when the control cannot be reviewed', async () => {
    const { engine, state, approvals } = page();
    state.restricted = true;
    const parked = await engine.advance((await engine.create('submit')).id);
    expect(parked?.status).toBe('blocked');
    expect(parked?.steps[0]?.error).toContain('graded attempt');
    expect(approvals.rows.size).toBe(0);
  });
});
