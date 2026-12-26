import type { Message } from '@/core/messaging';
import { courseSchema, courseTaskSchema, EXTRACTION_VERSION, type PageType } from '@/core/domain';
import { appendMessage, excludeSource, restartFromStep, resolveTaskForGoal, sessionTitle, transitionSession, type AgentSession } from '@/core/session';
import { detectIntent } from '@/core/agent/intents';
import { openDatabase } from '@/core/storage/db';
import { Repository } from '@/core/storage/repository';
import { courseLinkRepository, sessionRepository, updateSession } from '@/core/storage/repositories';
import { STORE } from '@/core/storage/schema';
import { ChromeTabs, type TabsCapability } from '@/platform/tabs';
import { withLock } from '@/platform/locks';
import { workspacePageUrl } from '@/core/workspace';
import { ChromePreferencesStore } from '@/platform/ai/preferencesStore';
import { createEngine } from './recovery';
import { closeSessionWorkspace, liveWorkspaceGroupId, workspaceForBrowserSession } from './workspaceEvents';
import { resolveAdapter } from '@/core/adapters';
import { evaluateAssessmentContext } from '@/core/policy';
import { recoverStaleModelRequests, runFallbackPlan, runModelTurn, stopGeneration } from './modelTurn';
import { abortSessionRequests } from './cloudRequests';

const ACTIVE_SESSION_KEY = 'motion.activeSessionId';

type SessionMessage = Extract<Message, { type: 'session-create' | 'session-message' | 'session-command' | 'session-select' | 'session-source' | 'session-tab' }>;

async function getSession(id: string): Promise<AgentSession | null> {
  const db = await openDatabase();
  try {
    return await sessionRepository(db).get(id);
  } finally {
    db.close();
  }
}

async function updateExistingSession(
  id: string,
  mutator: (session: AgentSession) => AgentSession | null,
): Promise<AgentSession | null> {
  const db = await openDatabase();
  try {
    return await updateSession(db, id, mutator);
  } finally {
    db.close();
  }
}

export type SessionRefusal = {
  kind: 'terminal-session';
  status: 'completed' | 'archived';
  message: string;
};

function terminalRefusal(session: AgentSession): SessionRefusal | null {
  if (session.status !== 'completed' && session.status !== 'archived') return null;
  return {
    kind: 'terminal-session',
    status: session.status,
    message: session.status === 'archived'
      ? 'This session is archived and cannot be resumed or changed.'
      : 'This session is completed and cannot be resumed or changed.',
  };
}

async function activeTabId(tabId: number | null): Promise<number | null> {
  if (tabId !== null) return tabId;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab?.id ?? null;
}

export function sessionCreateBehavior(
  pageType: PageType | undefined,
  autoOpenRelatedTabs: boolean,
  hasRelatedResources = false,
): 'open-related' | 'suggest-related' | 'model-turn' {
  if (!hasRelatedResources && pageType !== 'assignment') return 'model-turn';
  return autoOpenRelatedTabs ? 'open-related' : 'suggest-related';
}

async function createSession(message: Extract<SessionMessage, { type: 'session-create' }>) {
  const tabId = await activeTabId(message.tabId);
  const observation = tabId === null ? null : (await chrome.storage.session.get(`observation:${tabId}`))[`observation:${tabId}`] as { url?: unknown; pageType?: unknown } | undefined;
  const db = await openDatabase();
  const courses = await new Repository(db, STORE.courses, courseSchema).all();
  const tasks = await new Repository(db, STORE.tasks, courseTaskSchema).all();
  const url = typeof observation?.url === 'string' ? observation.url : null;
  // The adapter owns LMS routes; a substring test let `ou=123` match course 12.
  const externalId = url ? resolveAdapter(url)?.courseIdForUrl(url) : null;
  const course = externalId ? courses.records.find((item) => item.externalId === externalId) ?? null : null;
  const matching = course ? tasks.records.filter((task) => task.courseId === course.id) : tasks.records;
  const resolved = resolveTaskForGoal(message.goal, matching, course ? [course] : courses.records);
  const task = resolved.task;
  const relatedResources = task
    ? (await courseLinkRepository(db).byIndex('byTask', task.id)).records.some((link) =>
        ['has-instructions', 'has-rubric', 'has-reading', 'has-module'].includes(link.relation) && Boolean(link.to.url),
      )
    : false;
  const now = new Date().toISOString();
  const session: AgentSession = {
    id: crypto.randomUUID(), revision: 0, title: sessionTitle(course?.code, task?.title ?? message.goal), goal: message.goal,
    courseId: task?.courseId ?? course?.id ?? null, taskId: task?.id ?? null, status: 'active', createdAt: now, updatedAt: now,
    workspace: { groupId: null, groupTitle: `Motion · ${sessionTitle(course?.code, task?.title ?? message.goal)}`, sessionKey: null, ownedTabIds: [], adoptedTabIds: [], releasedTabIds: [] },
    plan: { steps: [], currentStepId: null }, blockers: [], context: { sources: [] }, artifacts: [], agent: { providerId: null, model: null },
    conversation: [{ id: crypto.randomUUID(), role: 'student', text: message.goal, at: now }], activity: [], workflowIds: [], modelTurnGeneration: 0, pendingModelRequest: null,
  };
  await sessionRepository(db).put(session);
  db.close();
  await chrome.storage.session.set({ [ACTIVE_SESSION_KEY]: session.id });
  const behavior = sessionCreateBehavior(
    typeof observation?.pageType === 'string' ? observation.pageType as PageType : undefined,
    (await new ChromePreferencesStore().get()).autoOpenRelatedTabs,
    relatedResources,
  );
  if (behavior === 'open-related')
    return (await runFallbackPlan(session.id, 'Motion is opening the related assignment resources.')) ?? session;
  if (behavior === 'suggest-related') {
    return (await updateExistingSession(session.id, (current) => appendMessage(
      current,
      { id: crypto.randomUUID(), role: 'motion', text: 'I can open the related instructions, rubric, and readings when you ask.' },
      now,
    ))) ?? session;
  }
  // The initial goal is already stored in the conversation above. Reuse that
  // turn here; later identical messages still go through the ordinary path.
  return (await runModelTurn(session.id, message.goal, {}, true)) ?? session;
}

export interface WorkspaceSessionInput {
  title: string;
  goal: string;
  courseId: string | null;
  /** The page this workspace is for. It is the reuse key, never just course. */
  pageUrl: string;
  browserSessionKey: string;
}

/**
 * Popup workspace creation is explicit, so it must have a durable
 * AgentSession even when it starts from the older workspace workflow. The
 * lock prevents two fast clicks from creating parallel sessions for one page.
 */
export async function createOrReuseWorkspaceSession(input: WorkspaceSessionInput): Promise<AgentSession> {
  return withLock(`motion:workspace-session:${input.browserSessionKey}:${input.pageUrl}`, async () => {
    const db = await openDatabase();
    try {
      const repo = sessionRepository(db);
      const existing = (await repo.all()).records
        .filter((session) => session.courseId === input.courseId
          && session.workspace.sessionKey === input.browserSessionKey
          && session.status !== 'archived'
          && session.status !== 'completed'
          && session.context.sources.some((source) => workspacePageUrl(source.url) === workspacePageUrl(input.pageUrl)))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
      const now = new Date().toISOString();
      if (existing) {
        // Tab and group IDs are scoped to a browser session. Reuse may select
        // this exact page/session, but must never rewrite retained ownership.
        await chrome.storage.session.set({ [ACTIVE_SESSION_KEY]: existing.id });
        return existing;
      }
      const session: AgentSession = {
        id: crypto.randomUUID(), revision: 0, title: input.title, goal: input.goal,
        courseId: input.courseId, taskId: null, status: 'active', createdAt: now, updatedAt: now,
        workspace: { groupId: null, groupTitle: `Motion · ${input.title}`, sessionKey: input.browserSessionKey, ownedTabIds: [], adoptedTabIds: [], releasedTabIds: [] },
        plan: { steps: [], currentStepId: null }, blockers: [], context: { sources: [{ url: input.pageUrl, title: input.title, kind: 'instructions', excluded: false, provenance: input.pageUrl, excerpt: '', extractionVersion: EXTRACTION_VERSION }] }, artifacts: [], agent: { providerId: null, model: null },
        conversation: [{ id: crypto.randomUUID(), role: 'student', text: input.goal, at: now }], activity: [], workflowIds: [], modelTurnGeneration: 0, pendingModelRequest: null,
      };
      await repo.put(session);
      await chrome.storage.session.set({ [ACTIVE_SESSION_KEY]: session.id });
      return session;
    } finally {
      db.close();
    }
  });
}

/**
 * Add the student's current tab to an existing session without borrowing an
 * ID from another browser session. This is deliberately separate from reuse:
 * a stale session can be selected but can never be re-keyed into this browser.
 */
export async function adoptWorkspaceTab(
  sessionId: string,
  tabId: number,
  tabs: TabsCapability = new ChromeTabs(),
  /** True when the student explicitly asks to add a tab they removed earlier. */
  readopt = false,
): Promise<{ updated: boolean; reason?: string }> {
  return withLock(`motion:workspace-adopt:${sessionId}`, async () => {
    const stored = await getSession(sessionId);
    if (!stored) return { updated: false, reason: 'That workspace is no longer available.' };
    if (terminalRefusal(stored)) return { updated: false, reason: terminalRefusal(stored)?.message };
    const sessionKey = await tabs.sessionKey();
    // A panel-created session has never been keyed and holds no browser ids,
    // so it may claim this browser session. One keyed elsewhere never can.
    if (stored.workspace.sessionKey !== null && stored.workspace.sessionKey !== sessionKey)
      return { updated: false, reason: 'This workspace belongs to an earlier browser session.' };
    const session = { ...stored, workspace: workspaceForBrowserSession(stored.workspace, sessionKey) };
    if (!readopt && session.workspace.releasedTabIds.includes(tabId))
      return { updated: false, reason: 'This tab was removed from the Motion workspace.' };
    const tab = await tabs.get(tabId);
    if (!tab) return { updated: false, reason: 'That page is no longer open.' };
    const currentPage = workspacePageUrl(tab.url);
    // The popup offers this session for one page, so that page must still be
    // showing. An explicit "Add this tab" names the tab itself instead: any
    // page may join except a graded attempt, which Motion never groups.
    if (!currentPage || (!readopt && !session.context.sources.some((source) => workspacePageUrl(source.url) === currentPage)))
      return { updated: false, reason: 'That page changed before Motion could add it to this workspace.' };
    if (readopt && isRestrictedPage(tab))
      return { updated: false, reason: 'Motion does not add a graded attempt to a workspace.' };
    if (tab.groupId !== null && tab.groupId !== session.workspace.groupId)
      return { updated: false, reason: 'This tab is in a group chosen by the student.' };
    if (session.workspace.groupId !== null && tab.groupId === session.workspace.groupId
      && session.workspace.adoptedTabIds.includes(tabId) && !session.workspace.releasedTabIds.includes(tabId))
      return { updated: true };
    // A tab may navigate or be moved while the worker is awaiting state. Read
    // it again immediately before grouping, and preserve any student override.
    const latest = await tabs.get(tabId);
    if (!latest || workspacePageUrl(latest.url) !== currentPage)
      return { updated: false, reason: 'That page changed before Motion could add it to this workspace.' };
    if (latest.groupId !== null && latest.groupId !== session.workspace.groupId)
      return { updated: false, reason: 'This tab is in a group chosen by the student.' };
    const groupId = await tabs.groupInto(await liveWorkspaceGroupId(session.workspace, sessionKey, tabs), [tabId], {
      title: session.workspace.groupTitle,
      color: 'blue',
      ...(latest.windowId === undefined ? {} : { windowId: latest.windowId }),
    });
    const next = await updateExistingSession(sessionId, (current) => {
      if (terminalRefusal(current) || current.workspace.sessionKey !== stored.workspace.sessionKey) return null;
      const workspace = workspaceForBrowserSession(current.workspace, sessionKey);
      return {
        ...current,
        updatedAt: new Date().toISOString(),
        workspace: {
          ...workspace,
          groupId,
          ownedTabIds: workspace.ownedTabIds.filter((id) => id !== tabId),
          adoptedTabIds: [...new Set([...workspace.adoptedTabIds, tabId])],
          releasedTabIds: workspace.releasedTabIds.filter((id) => id !== tabId),
        },
      };
    });
    return next ? { updated: true } : { updated: false, reason: 'That workspace changed before the tab could be added.' };
  });
}

function isRestrictedPage(tab: { url: string; title: string }): boolean {
  return evaluateAssessmentContext({
    pageType: resolveAdapter(tab.url)?.classifyUrl(tab.url) ?? 'unsupported',
    url: tab.url,
    pageTitle: tab.title,
  }).restricted;
}

async function applyIntent(session: AgentSession, text: string): Promise<AgentSession> {
  const intent = detectIntent(text);
  if (!intent) return (await runModelTurn(session.id, text)) ?? session;
  if (intent.type === 'exclude-source') abortSessionRequests(session.id);
  const now = new Date().toISOString();
  if (intent.type === 'open-everything') {
    const next = await updateExistingSession(session.id, (current) =>
      appendMessage(current, { id: crypto.randomUUID(), role: 'student', text }, now),
    );
    if (!next) return (await getSession(session.id)) ?? session;
    return (await runFallbackPlan(session.id, 'Motion is opening the resources it already knows about.')) ?? next;
  }
  const engine = await createEngine();
  const current = await getSession(session.id);
  if (!current || terminalRefusal(current)) return current ?? session;
  if (intent.type === 'pause' || intent.type === 'stop') {
    await stopGeneration(session.id);
    for (const id of current.workflowIds) await (intent.type === 'pause' ? engine.pause(id) : engine.cancel(id));
  }
  if (intent.type === 'resume') {
    for (const id of current.workflowIds) await engine.resume(id);
  }
  const result = (await updateExistingSession(session.id, (latest) => {
    if (terminalRefusal(latest)) return null;
    let next = appendMessage(latest, { id: crypto.randomUUID(), role: 'student', text }, now);
    if (intent.type === 'pause' || intent.type === 'stop') {
      next = transitionSession(next, 'paused', now);
      return appendMessage(next, { id: crypto.randomUUID(), role: 'motion', text: intent.type === 'pause' ? 'Paused. Say “resume” when you are ready.' : 'Stopped the current work.' }, now);
    }
    if (intent.type === 'resume') {
      next = transitionSession(next, 'working', now);
      return appendMessage(next, { id: crypto.randomUUID(), role: 'motion', text: 'Resumed.' }, now);
    }
    if (intent.type === 'why') {
      const step = next.plan.steps.find((item) => item.id === next.plan.currentStepId);
      return appendMessage(next, { id: crypto.randomUUID(), role: 'motion', text: step ? `The current step is “${step.title}” because it supports your stated goal.` : 'There is no active step yet.' }, now);
    }
    if (intent.type === 'exclude-source') {
      abortSessionRequests(session.id);
      const source = next.context.sources.find((item) => item.url.includes(intent.hint ?? '') || item.title.toLowerCase().includes((intent.hint ?? '').toLowerCase()));
      next = source ? excludeSource(next, source.url, now) : next;
      return appendMessage(next, { id: crypto.randomUUID(), role: 'motion', text: source ? `I will not use “${source.title || source.url}”.` : 'Tell me which source you want to exclude.' }, now);
    }
    if (intent.type === 'restart') {
      const step = next.plan.steps.find((item) => item.title.toLowerCase().includes((intent.hint ?? '').toLowerCase())) ?? next.plan.steps[0];
      if (step) next = restartFromStep(next, step.id, now);
      return appendMessage(next, { id: crypto.randomUUID(), role: 'motion', text: step ? `Restarted from “${step.title}”.` : 'There is no plan step to restart.' }, now);
    }
    return appendMessage(next, { id: crypto.randomUUID(), role: 'motion', text: `I’ll show the ${intent.range === 'all' ? 'known' : intent.range} deadlines in the deadline view.` }, now);
  })) ?? (await getSession(session.id)) ?? session;
  if (intent.type === 'exclude-source') abortSessionRequests(session.id);
  return result;
}

export async function handleSessionMessage(
  message: SessionMessage,
  tabs: TabsCapability = new ChromeTabs(),
): Promise<unknown> {
  switch (message.type) {
    case 'session-create': return { session: await createSession(message) };
    case 'session-select':
      if (message.sessionId) {
        const session = await getSession(message.sessionId);
        const refusal = session ? terminalRefusal(session) : null;
        if (session && refusal) return { selected: null, session, refusal };
      }
      await chrome.storage.session.set({ [ACTIVE_SESSION_KEY]: message.sessionId });
      return { selected: message.sessionId };
    case 'session-message': {
      const session = await getSession(message.sessionId);
      if (!session) return { session: null };
      const refusal = terminalRefusal(session);
      return refusal ? { session, refusal } : { session: await applyIntent(session, message.text) };
    }
    case 'session-source': {
      if (message.excluded) abortSessionRequests(message.sessionId);
      const session = await getSession(message.sessionId);
      if (!session) return { updated: false };
      const now = new Date().toISOString();
      const refusal = terminalRefusal(session);
      if (refusal) return { updated: false, session, refusal };
      const next = await updateExistingSession(session.id, (current) => terminalRefusal(current)
        ? null
        : { ...current, context: { ...current.context, sources: current.context.sources.map((source) => source.url === message.url ? { ...source, excluded: message.excluded } : source) }, updatedAt: now });
      if (message.excluded) abortSessionRequests(message.sessionId);
      return { updated: next !== null, session: next };
    }
    case 'session-tab': {
      const session = await getSession(message.sessionId);
      if (!session) return { updated: false };
      const refusal = terminalRefusal(session);
      if (refusal) return { updated: false, session, refusal };
      const liveWorkspaceTab = !session.workspace.releasedTabIds.includes(message.tabId)
        && (session.workspace.ownedTabIds.includes(message.tabId) || session.workspace.adoptedTabIds.includes(message.tabId));
      if (message.op === 'focus') {
        if (!liveWorkspaceTab)
          return { updated: false, reason: 'That tab is no longer in this Motion workspace.' };
        const tab = await chrome.tabs.get(message.tabId).catch(() => undefined);
        if (tab?.id === undefined || tab.windowId === undefined)
          return { updated: false, reason: 'That workspace tab is no longer open.' };
        await chrome.windows.update(tab.windowId, { focused: true });
        await chrome.tabs.update(tab.id, { active: true });
        return { updated: true, focused: true };
      }
      if (message.op === 'adopt') {
        // The student asked for this tab explicitly, so a tab removed earlier
        // may come back; it still passes every page, group and session check.
        const adopted = await adoptWorkspaceTab(session.id, message.tabId, tabs, true);
        return adopted.updated
          ? { updated: true, session: await getSession(session.id) }
          : { updated: false, reason: adopted.reason };
      }
      if (message.op === 'release' && liveWorkspaceTab) {
        const tab = await tabs.get(message.tabId);
        if (tab?.groupId !== null && tab?.groupId === session.workspace.groupId)
          await tabs.ungroup([message.tabId]);
      }
      const now = new Date().toISOString();
      const next = await updateExistingSession(session.id, (current) => {
        if (terminalRefusal(current)) return null;
        const owned = current.workspace.ownedTabIds.filter((id) => id !== message.tabId);
        const adopted = current.workspace.adoptedTabIds.filter((id) => id !== message.tabId);
        return { ...current, workspace: { ...current.workspace, ownedTabIds: owned, adoptedTabIds: adopted, releasedTabIds: message.op === 'release' ? [...new Set([...current.workspace.releasedTabIds, message.tabId])] : current.workspace.releasedTabIds }, updatedAt: now };
      });
      return { updated: next !== null, session: next };
    }
    case 'session-command': {
      const session = await getSession(message.sessionId);
      if (!session) return { updated: false };
      const refusal = terminalRefusal(session);
      if (refusal) return { session, refusal };
      if (message.command === 'stop-generation') { await stopGeneration(session.id); return { stopped: true }; }
      if (message.command === 'retry-model') {
        // SOL-18: retry must resend the student's actual failed turn, not the
        // session's original goal — otherwise a failed follow-up ("Summarize
        // the rubric") is silently replaced by the goal ("Work on
        // Assignment 2"), fabricating a message the student never sent.
        // `runModelTurn` de-dupes when the last conversation entry already
        // matches, so replaying it here creates no duplicate turn.
        const lastStudentTurn = [...session.conversation].reverse().find((entry) => entry.role === 'student');
        return { session: await runModelTurn(session.id, lastStudentTurn?.text ?? session.goal, {}, true) };
      }
      if (message.command === 'pause' || message.command === 'cancel') await stopGeneration(session.id);
      // Resume the session before advancing the workflow. `engine.resume()`
      // can synchronously claim and project a running step; leaving the
      // session paused until afterwards makes that legitimate projection look
      // stale and leaves the panel falsely idle until another event arrives.
      const resumed = message.command === 'resume'
        ? await updateExistingSession(session.id, (current) => terminalRefusal(current)
          ? null
          : transitionSession(current, 'active', new Date().toISOString()))
        : null;
      const engine = await createEngine();
      for (const id of session.workflowIds) await (message.command === 'pause' ? engine.pause(id) : message.command === 'resume' ? engine.resume(id) : engine.cancel(id));
      if (message.command === 'archive') await closeSessionWorkspace(session, tabs);
      const status = message.command === 'pause' ? 'paused' : message.command === 'archive' ? 'archived' : 'active';
      const next = message.command === 'resume'
        ? resumed
        : await updateExistingSession(session.id, (current) => terminalRefusal(current)
          ? null
          : transitionSession(current, status, new Date().toISOString()));
      return { session: next };
    }
  }
}

export { recoverStaleModelRequests };
