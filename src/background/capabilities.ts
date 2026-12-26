import type { ActRequest, ReviewedTarget, ReviewTargetResult, SnapshotResult } from '@/core/actor/contracts';
import { ProviderError, type AIProvider, type TruncationReason } from '@/core/ai/types';
import { MAX_PROMPT_CHARS, fitPrompt } from '@/core/ai/budget';
import { buildLayeredPrompt } from '@/core/ai/prompt';
import { buildStepContext, type DraftCoverage } from '@/core/agent/context';
import { sendableTitle } from '@/core/agent/sendable';
import { validateDestination, type DestinationProvenance } from '@/core/agent/destination';
import {
  courseSchema,
  courseTaskSchema,
  EXTRACTION_VERSION,
  noteSchema,
  type Note,
  type PageContent,
} from '@/core/domain';
import { deriveLinksFromPage } from '@/core/graph';
import { evaluateAssessmentContext, tierOf, type ActionType } from '@/core/policy';
import { samePage, supportedHosts } from '@/core/adapters';
import type { AgentSession } from '@/core/session';
import { openDatabase } from '@/core/storage/db';
import { courseLinkRepository, sessionRepository, updateSession as updateStoredSession } from '@/core/storage/repositories';
import { Repository } from '@/core/storage/repository';
import { STORE } from '@/core/storage/schema';
import { isActiveTask, isUndatedMaterial } from '@/core/view/coursework';
import type { StepCapability, StepContext, StepOutcome } from '@/core/workflows';
import { ChromePreferencesStore } from '@/platform/ai/preferencesStore';
import { HybridSecretStore } from '@/platform/ai/secrets';
import { ChromeTabs, groupTitle, isOpenableUrl, type TabsCapability } from '@/platform/tabs';
import { saveChecklist } from './checklists';
import { actInContentScript, askContentScript, reviewInContentScript, snapshotContentScript } from './contentBridge';
import {
  providerBlockerFromError,
  assertCurrentProviderConsent,
  resolveSessionProvider,
  type ProviderResolution,
} from './providers';
import { registerCloudRequest, releaseCloudRequest } from './cloudRequests';
import { giveTabToStudent, liveWorkspaceGroupId, workspaceForBrowserSession } from './workspaceEvents';
import { workspacePageUrl } from '@/core/workspace';

const SNAPSHOTS_KEY = 'motion.snapshots';
const OBSERVATION_PREFIX = 'observation:';
type Input = Record<string, unknown>;

export interface CapabilityServices {
  tabs: TabsCapability;
  askContent: (tabId: number) => Promise<PageContent | null>;
  snapshot: (tabId: number) => Promise<SnapshotResult | null>;
  act: (tabId: number, request: ActRequest, consequentialCapability?: boolean, showOnPagePointer?: boolean, reviewed?: ReviewedTarget) => Promise<{ ok: boolean; message?: string; error?: string } | null>;
  /** Reads the control an approval would be about. */
  review: (tabId: number, target: { snapshotId: string; handle: string; request: ReviewedTarget['request'] }) => Promise<ReviewTargetResult | null>;
  resolveProvider: () => Promise<ProviderResolution>;
  now: () => Date;
}

function defaults(tabs: TabsCapability): CapabilityServices {
  return {
    tabs,
    askContent: askContentScript,
    snapshot: snapshotContentScript,
    act: actInContentScript,
    review: reviewInContentScript,
    resolveProvider: () =>
      resolveSessionProvider({
        preferencesStore: new ChromePreferencesStore(),
        secrets: new HybridSecretStore(),
      }),
    now: () => new Date(),
  };
}

function requireString(input: Input, key: string): string {
  const value = input[key];
  if (typeof value !== 'string' || value.trim() === '')
    throw new Error(`Step is missing required input "${key}".`);
  return value;
}

function requireTabId(input: Input): number {
  const value = input['tabId'];
  if (!Number.isInteger(value) || (value as number) < 0)
    throw new Error('Step requires a valid tabId.');
  return value as number;
}

function requireUrls(input: Input): string[] {
  const raw = input['urls'] ?? (typeof input['url'] === 'string' ? [input['url']] : undefined);
  if (!Array.isArray(raw) || raw.length === 0 || raw.some((url) => typeof url !== 'string'))
    throw new Error('Step requires one or more URLs.');
  const urls = raw as string[];
  if (urls.some((url) => !isOpenableUrl(url)))
    throw new Error('Motion only opens secure HTTPS URLs.');
  return urls;
}

function requireSessionId(context: StepContext): string {
  const sessionId = context.workflow.params['sessionId'];
  if (typeof sessionId !== 'string' || sessionId.length === 0)
    throw new Error('This step is not associated with a Motion session.');
  return sessionId;
}

async function sessionFor(
  context: StepContext,
): Promise<{ value: AgentSession }> {
  const db = await openDatabase();
  const sessions = sessionRepository(db);
  const value = await sessions.get(requireSessionId(context));
  if (!value) throw new Error('Motion could not find this session.');
  return { value };
}

async function updateSession(
  context: StepContext,
  fn: (session: AgentSession) => AgentSession | null,
): Promise<AgentSession | null> {
  const db = await openDatabase();
  return updateStoredSession(db, requireSessionId(context), fn);
}

function destinationProvenance(input: Input): DestinationProvenance | undefined {
  const value = input['destinationProvenance'];
  return value === 'observed-link' || value === 'd2l-route' ? value : undefined;
}

function observedRelation(input: Input, url: string): import('@/core/graph').CourseLinkRelation | undefined {
  const single = input['observedRelation'];
  if (typeof single === 'string') return single as import('@/core/graph').CourseLinkRelation;
  const many = input['observedRelations'];
  if (typeof many === 'object' && many !== null && typeof (many as Record<string, unknown>)[url] === 'string')
    return (many as Record<string, unknown>)[url] as import('@/core/graph').CourseLinkRelation;
  return undefined;
}

function sessionDestinationAllowed(url: string, input: Input): boolean {
  return validateDestination(
    url,
    supportedHosts,
    destinationProvenance(input),
    observedRelation(input, url),
  ).ok;
}

function workspaceHas(session: AgentSession, tabId: number): boolean {
  const workspace = session.workspace;
  return (
    !workspace.releasedTabIds.includes(tabId) &&
    (workspace.ownedTabIds.includes(tabId) || workspace.adoptedTabIds.includes(tabId))
  );
}

function workspaceTitle(session: AgentSession): string {
  return groupTitle([session.title]);
}

/** Groups into the session's group while Chrome still has it, else a new one. */
async function groupIntoWorkspace(
  services: CapabilityServices,
  session: AgentSession,
  sessionKey: string,
  tabIds: number[],
): Promise<number> {
  const existing = await liveWorkspaceGroupId(session.workspace, sessionKey, services.tabs);
  return services.tabs.groupInto(existing, tabIds, { title: workspaceTitle(session), color: 'blue' });
}

/**
 * Records tabs Motion has just opened. Chrome may have reported one of them
 * going elsewhere before the session had it to give up, so that is looked up
 * once the session does.
 */
async function recordOwnedTabs(
  context: StepContext, services: CapabilityServices, sessionKey: string, groupId: number, tabIds: number[],
): Promise<void> {
  const now = services.now().toISOString();
  await updateSession(context, (current) => withOwnedTabs(current, sessionKey, groupId, tabIds, now));
  for (const tabId of tabIds) {
    const cause = await services.tabs.departure(tabId);
    if (cause) await updateSession(context, (current) => current.workspace.ownedTabIds.includes(tabId) ? giveTabToStudent(current, tabId, cause, now) : null);
  }
}

/** Adds tabs to a workspace, dropping ids left over from another browser session. */
function withOwnedTabs(
  current: AgentSession,
  sessionKey: string,
  groupId: number,
  tabIds: number[],
  now: string,
): AgentSession {
  const workspace = workspaceForBrowserSession(current.workspace, sessionKey);
  return {
    ...current,
    updatedAt: now,
    workspace: {
      ...workspace,
      groupId,
      groupTitle: workspaceTitle(current),
      ownedTabIds: [...new Set([...workspace.ownedTabIds, ...tabIds])],
    },
  };
}

/**
 * The student's own tab that started this workflow, when it still shows
 * `url`. Reading it in place avoids opening a second copy of the page the
 * student is already looking at.
 */
async function studentTabShowing(
  context: StepContext,
  url: string,
  tabs: TabsCapability,
): Promise<number | null> {
  const tabId = context.workflow.params['currentTabId'];
  if (!Number.isInteger(tabId) || (tabId as number) < 0) return null;
  const tab = await tabs.get(tabId as number);
  return tab !== null && samePage(tab.url, url) ? (tabId as number) : null;
}

/** Two addresses of one course page, or the same address exactly. */
function sameAddress(a: string, b: string): boolean {
  return a === b || samePage(a, b);
}

/** The first address of each page; the same page is often linked several ways. */
function distinctPages(urls: readonly string[]): string[] {
  return urls.filter((url, index) => !urls.slice(0, index).some((earlier) => sameAddress(earlier, url)));
}

/** The tabs of this workspace that are open now, with what they show. */
async function workspaceTabs(session: AgentSession, sessionKey: string, tabs: TabsCapability) {
  const workspace = workspaceForBrowserSession(session.workspace, sessionKey);
  const ids = [...workspace.ownedTabIds, ...workspace.adoptedTabIds].filter((id) => !workspace.releasedTabIds.includes(id));
  const live = await Promise.all(ids.map(async (id) => ({ id, tab: await tabs.get(id) })));
  return live.flatMap(({ id, tab }) => (tab ? [{ id, tab }] : []));
}

/** The page whose student tab started this workflow; it is never reopened. */
function studentPage(context: StepContext): string | null {
  const url = context.workflow.params['url'];
  return Number.isInteger(context.workflow.params['currentTabId']) && typeof url === 'string'
    ? workspacePageUrl(url)
    : null;
}

async function isRestricted(tabId: number, content?: PageContent): Promise<boolean> {
  const key = `${OBSERVATION_PREFIX}${tabId}`;
  const stored = (await chrome.storage.session.get(key))[key];
  if (
    typeof stored === 'object' &&
    stored !== null &&
    (stored as { restricted?: unknown }).restricted === true
  )
    return true;
  return content
    ? evaluateAssessmentContext({
        pageType: content.pageType,
        url: content.url,
        pageTitle: content.title,
        visibleText: content.text.slice(0, 4_000),
      }).restricted
    : false;
}

type BoundPage =
  | { kind: 'page'; tabId: number; content: PageContent }
  | { kind: 'restricted' }
  | { kind: 'blocked'; reason: string };

/**
 * The page a step reads, verified at the moment of reading.
 *
 * A plan names a page; by the time a step runs, its tab may show another one.
 * So the tab is only a way to reach the page: whatever it returns must still
 * be the page the plan named, or nothing from it is used.
 */
async function bindPage(
  context: StepContext,
  services: CapabilityServices,
  marker: 'read' | 'checklist',
): Promise<BoundPage> {
  const { input } = context.step;
  const url = typeof input['url'] === 'string' && input['url'].trim() !== '' ? input['url'] : null;
  const { value: session } = await sessionFor(context);
  let tabId: number;

  if (typeof input['tabId'] === 'number') {
    tabId = requireTabId(input);
    if (!workspaceHas(session, tabId))
      return { kind: 'blocked', reason: 'That tab is outside this Motion workspace.' };
  } else {
    if (!url)
      return { kind: 'blocked', reason: 'Motion does not know which page to use. Open the assignment page in this workspace, then try again.' };
    if (!sessionDestinationAllowed(url, input))
      return { kind: 'blocked', reason: 'Motion will only read a known safe LMS destination.' };
    const sessionKey = await services.tabs.sessionKey();
    const inWorkspace = await workspaceTabs(session, sessionKey, services.tabs);
    const open = inWorkspace.find(({ tab }) => sameAddress(tab.url, url))?.id
      ?? (await studentTabShowing(context, url, services.tabs));
    if (open !== null) tabId = open;
    else {
      tabId = (await services.tabs.open(url, `${context.intentKey}:${marker}`)).tabId;
      const groupId = await groupIntoWorkspace(services, session, sessionKey, [tabId]);
      await recordOwnedTabs(context, services, sessionKey, groupId, [tabId]);
    }
  }

  if (await isRestricted(tabId)) return { kind: 'restricted' };
  const content = await services.askContent(tabId);
  if (!content)
    return { kind: 'blocked', reason: 'Motion could not verify that the current page is outside a restricted assessment.' };
  if (await isRestricted(tabId, content)) return { kind: 'restricted' };
  if (url && !samePage(content.url, url))
    return { kind: 'blocked', reason: 'That tab is now showing a different page, so Motion did not use it. Reopen the page and try again.' };
  return { kind: 'page', tabId, content };
}

function sourceKind(content: PageContent): AgentSession['context']['sources'][number]['kind'] {
  if (/\brubric\b/i.test(content.title)) return 'rubric';
  if (content.pageType === 'assignment') return 'instructions';
  if (content.pageType === 'discussion-topic') return 'discussion';
  if (content.pageType === 'content-module' || content.pageType === 'content-topic')
    return 'module';
  return 'other';
}

function openTabCapability(services: CapabilityServices): StepCapability {
  const execute = async (context: StepContext): Promise<StepOutcome> => {
    const urls = requireUrls(context.step.input);
    // Persisted pre-session workflows remain supported during the migration.
    // They retain their original ownership model; agent-turns always supply a
    // session id and take the stricter session workspace path below.
    if (typeof context.workflow.params['sessionId'] !== 'string') {
      return openSourcesCapability(services.tabs).execute(context);
    }
    const { value: session } = await sessionFor(context);
    if (urls.some((url) => !sessionDestinationAllowed(url, context.step.input)))
      return { kind: 'blocked', reason: 'Motion will only open a known safe LMS destination.' };
    // The student's own tab already shows the workflow's page.
    const current = studentPage(context);
    const pages = distinctPages(current === null ? urls : urls.filter((url) => workspacePageUrl(url) !== current));
    if (pages.length === 0)
      return { kind: 'done', result: 'Using the tab you already have open.', sourcesVisited: [] };
    const sessionKey = await services.tabs.sessionKey();
    const inWorkspace = await workspaceTabs(session, sessionKey, services.tabs);
    const toOpen = pages.filter((url) => !inWorkspace.some(({ tab }) => sameAddress(tab.url, url)));
    if (toOpen.length === 0)
      return { kind: 'done', result: 'These pages are already open in this workspace.', sourcesVisited: [] };
    const tabIds: number[] = [];
    for (const url of toOpen) {
      if (!(await context.stillCurrent()))
        return { kind: 'skipped', reason: 'Stopped before opening the next tab.' };
      // Numbered by place in the plan, so a resumed step finds the same tab.
      tabIds.push((await services.tabs.open(url, `${context.intentKey}:${urls.indexOf(url)}`)).tabId);
    }
    if (!(await context.stillCurrent()))
      return { kind: 'skipped', reason: 'Stopped before grouping tabs.' };
    const groupId = await services.tabs.ensureGroup(
      { title: workspaceTitle(session), color: 'blue' },
      tabIds,
    );
    await recordOwnedTabs(context, services, sessionKey, groupId, tabIds);
    return {
      kind: 'done',
      result: `Opened ${tabIds.length} page${tabIds.length === 1 ? '' : 's'} in ${workspaceTitle(session)}.`,
      sourcesVisited: toOpen,
      evidence: { groupId, tabIds, sessionKey },
    };
  };
  return {
    action: 'open-tab',
    execute,
    async reconcile(context) {
      const urls = requireUrls(context.step.input);
      const existing = await Promise.all(
        urls.map((_, index) => services.tabs.findByOperation(`${context.intentKey}:${index}`)),
      );
      return existing.some(Boolean) ? execute(context) : null;
    },
  };
}

function createTabGroupCapability(services: CapabilityServices): StepCapability {
  return {
    action: 'create-tab-group',
    async execute(context) {
      const { value: session } = await sessionFor(context);
      const tabIds = session.workspace.ownedTabIds.filter(
        (id) => !session.workspace.releasedTabIds.includes(id),
      );
      if (tabIds.length === 0)
        return { kind: 'skipped', reason: 'There are no Motion-owned tabs to group.' };
      const groupId = await services.tabs.ensureGroup(
        { title: workspaceTitle(session), color: 'blue' },
        tabIds,
      );
      await updateSession(context, (current) => ({
        ...current,
        updatedAt: services.now().toISOString(),
        workspace: { ...current.workspace, groupId, groupTitle: workspaceTitle(current) },
      }));
      return {
        kind: 'done',
        result: `Created the ${workspaceTitle(session)} workspace.`,
        evidence: { groupId, tabIds },
      };
    },
  };
}

function navigateOwnedTabCapability(services: CapabilityServices): StepCapability {
  const capability: StepCapability = {
    action: 'navigate-owned-tab',
    async execute(context) {
      const tabId = requireTabId(context.step.input);
      const url = requireString(context.step.input, 'url');
      if (!isOpenableUrl(url) || !sessionDestinationAllowed(url, context.step.input))
        return { kind: 'blocked', reason: 'Motion only navigates to secure HTTPS pages.' };
      const { value: session } = await sessionFor(context);
      if (
        !session.workspace.ownedTabIds.includes(tabId) ||
        session.workspace.releasedTabIds.includes(tabId)
      )
        return {
          kind: 'blocked',
          reason: 'Motion only navigates tabs it opened for this workspace.',
        };
      await services.tabs.navigateOwned(tabId, url, context.intentKey);
      return {
        kind: 'done',
        result: 'Navigated the Motion-owned workspace tab.',
        sourcesVisited: [url],
      };
    },
    async reconcile(context) {
      const tabId = requireTabId(context.step.input);
      const url = requireString(context.step.input, 'url');
      const tab = await services.tabs.get(tabId);
      return tab?.url === url
        ? { kind: 'done', result: 'The Motion-owned tab is already at the requested page.', sourcesVisited: [url] }
        : null;
    },
  };
  return capability;
}

function readPageCapability(services: CapabilityServices): StepCapability {
  return {
    action: 'read-page',
    async execute(context) {
      if (typeof context.workflow.params['sessionId'] !== 'string') {
        const url = requireString(context.step.input, 'url');
        return isOpenableUrl(url)
          ? {
              kind: 'done',
              result: 'Read the page Motion already had open.',
              sourcesVisited: [url],
            }
          : { kind: 'blocked', reason: 'That page is not a secure URL.' };
      }
      const page = await bindPage(context, services, 'read');
      if (page.kind === 'restricted')
        return {
          kind: 'skipped',
          reason: 'Motion did not store anything from this restricted assessment page.',
        };
      if (page.kind === 'blocked') return page;
      if (!(await context.stillCurrent()))
        return { kind: 'skipped', reason: 'Stopped before saving the page.' };
      const { content } = page;
      const { value: session } = await sessionFor(context);
      const db = await openDatabase();
      const course = session.courseId
        ? await new Repository(db, STORE.courses, courseSchema).get(session.courseId)
        : null;
      const task = session.taskId
        ? await new Repository(db, STORE.tasks, courseTaskSchema).get(session.taskId)
        : null;
      if (course)
        await courseLinkRepository(db).putMany(
          deriveLinksFromPage(content, course, task, services.now().toISOString()),
        );
      const source = {
        url: content.url,
        title: content.title,
        kind: sourceKind(content),
        excluded: false,
        provenance: content.url,
        excerpt: content.text.slice(0, 8_000),
        extractionVersion: EXTRACTION_VERSION,
      };
      await updateSession(context, (current) => ({
        ...current,
        updatedAt: services.now().toISOString(),
        context: {
          ...current.context,
          sources: current.context.sources.some((item) => item.url === source.url)
            ? current.context.sources.map((item) => item.url === source.url ? { ...item, ...source, excluded: item.excluded } : item)
            : [...current.context.sources, source],
        },
      }));
      return {
        kind: 'done',
        result: 'Read the page and added it to this session’s context.',
        sourcesVisited: [content.url],
      };
    },
  };
}

function snapshotCapability(services: CapabilityServices): StepCapability {
  return {
    action: 'inspect-tab',
    async execute(context) {
      const tabId = requireTabId(context.step.input);
      const { value: session } = await sessionFor(context);
      if (!workspaceHas(session, tabId))
        return { kind: 'blocked', reason: 'That tab is outside this Motion workspace.' };
      // Storage is only a hint. Re-read the live page immediately before
      // capturing controls so a navigation race cannot persist an attempt.
      const liveContent = await services.askContent(tabId);
      if (!liveContent)
        return { kind: 'blocked', reason: 'Motion could not verify that the current page is outside a restricted assessment.' };
      if (await isRestricted(tabId, liveContent))
        return {
          kind: 'skipped',
          reason: 'Motion does not inspect controls in a restricted assessment.',
        };
      const snapshot = await services.snapshot(tabId);
      if (!snapshot) return { kind: 'blocked', reason: 'Motion could not inspect page controls.' };
      // The content script's verdict and capture are atomic, but the tab may
      // still have navigated between our live-content read above and this
      // snapshot call. Require the snapshot to name the page we just
      // verified before trusting (or storing) anything it captured.
      if (snapshot.url !== liveContent.url)
        return { kind: 'blocked', reason: 'The page changed while Motion was inspecting it. Try again.' };
      if (snapshot.restricted)
        return {
          kind: 'skipped',
          reason: 'Motion does not inspect controls in a restricted assessment.',
        };
      const stored = (await chrome.storage.session.get(SNAPSHOTS_KEY))[SNAPSHOTS_KEY];
      const snapshots =
        typeof stored === 'object' && stored !== null ? (stored as Record<string, unknown>) : {};
      await chrome.storage.session.set({ [SNAPSHOTS_KEY]: { ...snapshots, [tabId]: snapshot } });
      return {
        kind: 'done',
        result: `Captured ${snapshot.elements.length} page controls.`,
        sourcesVisited: [snapshot.url],
        evidence: { snapshotId: snapshot.snapshotId, tabId },
      };
    },
  };
}

type ActorAction = Extract<
  ActionType,
  | 'fill-form-field'
  | 'select-option'
  | 'toggle-control'
  | 'click-element'
  | 'save-remote-draft'
  | 'submit-assignment'
  | 'post-discussion'
  | 'finalize-remote-draft'
  | 'prepare-discussion-response'
  | 'scroll-to'
  | 'focus-element'
>;
/** What the page will be asked to do for each action. */
function requestFor(action: ActorAction, input: Input): ActRequest['type'] {
  if (action === 'fill-form-field') return 'fill';
  if (action === 'prepare-discussion-response' && typeof input['text'] === 'string') return 'fill';
  if (action === 'select-option') return 'select';
  if (action === 'toggle-control') return 'toggle';
  if (action === 'scroll-to') return 'scrollTo';
  if (action === 'focus-element') return 'focus';
  return 'click';
}

function actorCapability(action: ActorAction, services: CapabilityServices): StepCapability {
  return {
    action,
    async review({ workflow, step }) {
      const request = requestFor(action, step.input);
      if (request === 'scrollTo' || request === 'focus')
        return { kind: 'blocked', reason: 'Motion does not ask approval to scroll or focus.' };
      const tabId = requireTabId(step.input);
      const db = await openDatabase();
      const session = await sessionRepository(db).get(String(workflow.params['sessionId']));
      if (!session || !workspaceHas(session, tabId))
        return { kind: 'blocked', reason: 'Motion only acts inside this session\u2019s workspace.' };
      const result = await services.review(tabId, {
        snapshotId: requireString(step.input, 'snapshotId'),
        handle: requireString(step.input, 'handle'),
        request,
      });
      if (result?.ok) {
        const { target, sends, sendsMore } = result;
        return { kind: 'target', target, ...(sends ? { sends } : {}), ...(sendsMore ? { sendsMore } : {}) };
      }
      return { kind: 'blocked', reason: result?.message ?? 'Motion could not read the control it would ask you about. Reload the page and try again.' };
    },
    async execute(context) {
      const tabId = requireTabId(context.step.input);
      const snapshotId = requireString(context.step.input, 'snapshotId');
      const handle = requireString(context.step.input, 'handle');
      const { value: session } = await sessionFor(context);
      if (!workspaceHas(session, tabId))
        return { kind: 'blocked', reason: 'Motion only acts inside this session’s workspace.' };
      if (await isRestricted(tabId))
        return { kind: 'blocked', reason: 'Motion will not act in a restricted assessment.' };
      if (!(await context.stillCurrent()))
        return { kind: 'skipped', reason: 'Stopped before acting on the page.' };
      const request: ActRequest =
        action === 'fill-form-field' ||
        (action === 'prepare-discussion-response' && typeof context.step.input['text'] === 'string')
          ? {
              type: 'fill',
              snapshotId,
              handle,
              value: requireString(
                context.step.input,
                action === 'fill-form-field' ? 'value' : 'text',
              ),
            }
          : action === 'select-option'
            ? {
                type: 'select',
                snapshotId,
                handle,
                value: requireString(context.step.input, 'value'),
              }
            : action === 'toggle-control'
              ? {
                  type: 'toggle',
                  snapshotId,
                  handle,
                  checked: context.step.input['checked'] === true,
                }
              : action === 'scroll-to'
                ? { type: 'scrollTo', snapshotId, handle }
                : action === 'focus-element'
                  ? { type: 'focus', snapshotId, handle }
              : { type: 'click', snapshotId, handle };
      // Resolve the visual preference only after all policy, ownership, and
      // freshness checks have passed. It changes presentation, never authority.
      const preferences = await new ChromePreferencesStore().get();
      if (tierOf(action) === 'configurable' && !context.step.consumedApprovalId &&
        !preferences.allowedConfigurableActions.some((allowed) => allowed === action))
        return { kind: 'blocked', reason: 'Permission for this action was revoked. Review and approve it again.' };
      // Read presentation and consent before the final cancellation check;
      // neither may introduce another await after that check and before act.
      if (!(await context.stillCurrent()))
        return { kind: 'skipped', reason: 'Stopped before acting on the page.' };
      const showOnPagePointer = preferences.showOnPagePointer;
      const result = await services.act(
        tabId,
        request,
        tierOf(action) === 'fresh-confirmation' && Boolean(context.step.consumedApprovalId),
        showOnPagePointer,
        ...(context.reviewed ? [context.reviewed] : []),
      );
      if (result && !result.ok && result.error === 'changed-since-review')
        return { kind: 'review-again', reason: result.message ?? 'The page changed after you approved this.' };
      if (!result?.ok)
        return {
          kind: 'blocked',
          reason: result?.message ?? 'Motion could not complete that page action.',
        };
      return { kind: 'done', result: 'Completed the approved page action.' };
    },
    async reconcile() {
      // DOM writes and clicks have no durable, target-bound browser marker.
      // Never replay them after a worker restart; the student can explicitly
      // retry after inspecting the page.
      return { kind: 'blocked', reason: 'Motion will not replay an interrupted page action automatically. Review the page and retry it.' };
    },
  };
}

const isSessionNote = (session: AgentSession, note: Note): boolean =>
  note.courseId === session.courseId
  && !(session.taskId && note.taskId && note.taskId !== session.taskId);

/** The one draft a review is about, or why there is not exactly one. */
function draftToReview(session: AgentSession, notes: readonly Note[], input: Input): Note | string {
  if (typeof input['noteId'] === 'string') {
    const selected = notes.find((note) => note.id === input['noteId']);
    return selected && isSessionNote(session, selected)
      ? selected
      : 'That note is no longer part of this work. Choose the draft to review again.';
  }
  const kindOf = (note: Note) => session.artifacts.find((artifact) => artifact.refId === note.id)?.kind;
  const written = notes.filter((note) =>
    isSessionNote(session, note)
    && kindOf(note) !== 'summary'
    && note.blocks.some((block) => block.origin !== 'captured' && block.text.trim() !== ''));
  const drafts = written.filter((note) => kindOf(note) === 'draft');
  const candidates = drafts.length > 0 ? drafts : written;
  if (candidates.length === 1) return candidates[0]!;
  return candidates.length === 0
    ? 'There is no draft to review yet. Save your draft as a note first.'
    : 'More than one note could be the draft. Say which one to review.';
}

/** What to say when a review saw less than the whole draft. */
function partialReview(coverage: DraftCoverage | null): string | null {
  if (!coverage || (coverage.sent > 0 && coverage.sent >= coverage.total)) return null;
  if (coverage.sent === 0) return 'nothing';
  const count = (value: number) => value.toLocaleString('en-US');
  return `Only the first ${count(coverage.sent)} of ${count(coverage.total)} characters of this draft fit in one request, so the rest was not reviewed.`;
}

function providerCapability(
  action: Extract<ActionType, 'generate-draft' | 'summarize' | 'analyze-rubric'>,
  services: CapabilityServices,
): StepCapability {
  return {
    action,
    async execute(context) {
      const request =
        typeof context.step.input['direction'] === 'string'
          ? context.step.input['direction']
          : typeof context.step.input['text'] === 'string'
            ? context.step.input['text']
            : context.step.title;
      if (request.trim() === '') throw new Error('This AI step needs a specific request.');
      const { value: session } = await sessionFor(context);
      const db = await openDatabase();
      const allNotes = (await new Repository(db, STORE.notes, noteSchema).all()).records;
      const task = session.taskId ? await new Repository(db, STORE.tasks, courseTaskSchema).get(session.taskId) : null;
      // A session about a task is named after it, so its title is only as good as the task's.
      const title = session.taskId ? task && sendableTitle(task) : session.title;
      const reviewing = action === 'analyze-rubric' ? draftToReview(session, allNotes, context.step.input) : null;
      if (typeof reviewing === 'string') return { kind: 'blocked', reason: reviewing };
      let coverage: DraftCoverage | null = null;
      // A review sees the one draft it is about, never the notes around it.
      const material = (currentSession: AgentSession, maxChars: number) => reviewing
        ? buildStepContext(currentSession, [], { maxChars, draft: reviewing, onDraft: (sent) => { coverage = sent; } })
        : buildStepContext(currentSession, allNotes, { maxChars });
      const buildPrompt = (currentSession: AgentSession) => fitPrompt((maxChars) => buildLayeredPrompt({
        systemPolicy: 'You are Motion. Help the student understand and prepare coursework. Do not claim to have completed work the student has not reviewed.',
        userGoal: request,
        // A session title/goal can originate on an LMS page. Trusted state is
        // deliberately limited to Motion-issued identity and state; all
        // student/page-derived metadata stays inside the fenced context.
        trustedState: `Session id: ${currentSession.id} (status: ${currentSession.status})`,
        untrusted: [
          ...material(currentSession, maxChars),
          { label: 'session metadata', text: `${title ? `Title: ${title}\n` : ''}Goal: ${currentSession.goal}` },
        ],
      }), MAX_PROMPT_CHARS - request.length);
      const resolved = await services.resolveProvider();
      if (resolved.kind === 'blocked') return { kind: 'blocked', reason: resolved.blocker.message };
      const requestKey = `workflow:${context.intentKey}`;
      const controller = registerCloudRequest(requestKey, resolved.providerId, session.id);
      try {
        await assertCurrentProviderConsent(resolved.providerId);
        if (!(await context.stillCurrent()))
          return { kind: 'skipped', reason: 'Stopped before contacting the provider.' };
        const { value: latestSession } = await sessionFor(context);
        if (controller.signal.aborted) return { kind: 'skipped', reason: 'Stopped before contacting the provider.' };
        const prompt = buildPrompt(latestSession);
        const partial = partialReview(coverage);
        if (partial === 'nothing')
          return { kind: 'blocked', reason: 'None of that draft could be included, so nothing was sent. Check that it has text, or shorten the request.' };
        const output = await generate(resolved.provider, resolved.model, request, prompt, controller.signal);
        const current = await context.stillCurrent();
        if (controller.signal.aborted || !current)
          return { kind: 'skipped', reason: 'Stopped before saving the provider result.' };
        const now = services.now().toISOString();
        const noteId = crypto.randomUUID();
        await new Repository(db, STORE.notes, noteSchema).put({
          id: noteId,
          courseId: session.courseId,
          taskId: session.taskId,
          title: context.step.title,
          tags: [],
          blocks: [
            {
              id: crypto.randomUUID(),
              origin: 'generated',
              text: partial ? `[${partial}]\n\n${output}` : output,
              generatedBy: resolved.providerId,
              createdAt: now,
            },
          ],
          createdAt: now,
          updatedAt: now,
        });
        await updateSession(context, (current) => ({
          ...current,
          updatedAt: now,
          artifacts: [
            ...current.artifacts,
            {
              id: crypto.randomUUID(),
              kind: action === 'generate-draft' ? 'draft' : 'summary',
              refId: noteId,
              title: context.step.title,
              createdAt: now,
            },
          ],
        }));
        return {
          kind: 'done',
          result: `Created a ${action === 'generate-draft' ? 'draft' : 'note'} with ${resolved.displayName}.${partial ? ` ${partial}` : ''}`,
        };
      } catch (error) {
        return {
          kind: 'blocked',
          reason: providerBlockerFromError(error, resolved.displayName).message,
        };
      } finally {
        releaseCloudRequest(requestKey, controller);
      }
    },
  };
}

async function generate(provider: AIProvider, model: string, request: string, prompt: string, signal: AbortSignal): Promise<string> {
  let truncated: TruncationReason | null = null;
  const text = await provider.generate({
    system: prompt,
    messages: [{ role: 'user', content: request }],
    model,
    signal,
    onTruncated: (reason) => { truncated = reason; },
  });
  // A declined request has no usable text; a length cut-off still returns
  // what arrived, and the caller's parsing decides whether that is enough.
  if (truncated === 'refusal') throw new ProviderError('bad-response', 'The selected AI provider declined this request. Try rephrasing it.');
  return text;
}

function checklistCapability(services: CapabilityServices): StepCapability {
  return {
    action: 'create-checklist',
    async execute(context) {
      const page = await bindPage(context, services, 'checklist');
      if (page.kind === 'restricted')
        return { kind: 'skipped', reason: 'Motion did not read a restricted assessment.' };
      if (page.kind === 'blocked') return page;
      const { content } = page;
      const { value: session } = await sessionFor(context);
      if (!(await context.stillCurrent()))
        return { kind: 'skipped', reason: 'Stopped before saving the checklist.' };
      const now = services.now().toISOString();
      const saved = await saveChecklist(content, {
        courseId: session.courseId ?? 'unassigned',
        taskId: session.taskId,
        title: `${content.title || 'Assignment'} checklist`,
        now,
      });
      if (!saved)
        return {
          kind: 'skipped',
          reason: 'Motion could not find stated requirements on this page.',
        };
      const { id, title } = saved.checklist;
      await updateSession(context, (current) => ({
        ...current,
        updatedAt: now,
        artifacts: current.artifacts.some(({ refId }) => refId === id)
          ? current.artifacts
          : [...current.artifacts, { id: crypto.randomUUID(), kind: 'checklist', refId: id, title, createdAt: now }],
      }));
      return {
        kind: 'done',
        result: saved.summary,
        sourcesVisited: [content.url],
      };
    },
  };
}

function noteCapability(services: CapabilityServices): StepCapability {
  return {
    action: 'create-note',
    async execute(context) {
      const title = requireString(context.step.input, 'title');
      const text = requireString(context.step.input, 'text');
      const { value: session } = await sessionFor(context);
      const now = services.now().toISOString();
      const id = crypto.randomUUID();
      const db = await openDatabase();
      await new Repository(db, STORE.notes, noteSchema).put({
        id,
        courseId: session.courseId,
        taskId: session.taskId,
        title,
        tags: [],
        blocks: [{ id: crypto.randomUUID(), origin: 'student', text, createdAt: now }],
        createdAt: now,
        updatedAt: now,
      });
      await updateSession(context, (current) => ({
        ...current,
        updatedAt: now,
        artifacts: [
          ...current.artifacts,
          { id: crypto.randomUUID(), kind: 'note', refId: id, title, createdAt: now },
        ],
      }));
      return { kind: 'done', result: `Saved “${title}”.` };
    },
  };
}

function deadlinesCapability(): StepCapability {
  return {
    action: 'extract-deadlines',
    async execute(context) {
      const range = requireString(context.step.input, 'range');
      if (!['today', 'week', 'overdue', 'all'].includes(range))
        throw new Error('Deadline range is invalid.');
      const { value: session } = await sessionFor(context);
      const db = await openDatabase();
      const tasks = new Repository(db, STORE.tasks, courseTaskSchema);
      const records = session.courseId
        ? (await tasks.byIndex('byCourse', session.courseId)).records
        : (await tasks.all()).records;
      const found = records.filter((task) => isActiveTask(task) && !isUndatedMaterial(task));
      return {
        kind: 'done',
        result: `Found ${found.length} deadline${found.length === 1 ? '' : 's'} in this session’s course.`,
      };
    },
  };
}

function gatherMaterialCapability(): StepCapability {
  return {
    action: 'gather-material',
    async execute(context) {
      const { value: session } = await sessionFor(context);
      const taskId =
        typeof context.step.input['taskId'] === 'string'
          ? context.step.input['taskId']
          : session.taskId;
      if (!taskId)
        return { kind: 'blocked', reason: 'Choose an assignment before gathering its resources.' };
      const db = await openDatabase();
      const links = (await courseLinkRepository(db).byIndex('byTask', taskId)).records;
      const urls = links.flatMap((link) =>
        typeof link.to.url === 'string' && isOpenableUrl(link.to.url) ? [link.to.url] : [],
      );
      return urls.length === 0
        ? { kind: 'skipped', reason: 'Motion has no observed resources for this assignment yet.' }
        : {
            kind: 'done',
            result: `Found ${urls.length} observed resource${urls.length === 1 ? '' : 's'} for this assignment.`,
            sourcesVisited: urls,
          };
    },
  };
}

/** The closed worker capability set; there is deliberately no generic DOM or scripting operation. */
export function buildCapabilities(
  tabs: TabsCapability = new ChromeTabs(),
  overrides: Partial<CapabilityServices> = {},
): StepCapability[] {
  const services = { ...defaults(tabs), ...overrides, tabs: overrides.tabs ?? tabs };
  return [
    readPageCapability(services),
    openTabCapability(services),
    createTabGroupCapability(services),
    navigateOwnedTabCapability(services),
    gatherMaterialCapability(),
    snapshotCapability(services),
    actorCapability('scroll-to', services),
    actorCapability('focus-element', services),
    actorCapability('fill-form-field', services),
    actorCapability('select-option', services),
    actorCapability('toggle-control', services),
    actorCapability('click-element', services),
    actorCapability('save-remote-draft', services),
    actorCapability('submit-assignment', services),
    actorCapability('post-discussion', services),
    actorCapability('finalize-remote-draft', services),
    actorCapability('prepare-discussion-response', services),
    providerCapability('generate-draft', services),
    providerCapability('summarize', services),
    providerCapability('analyze-rubric', services),
    checklistCapability(services),
    noteCapability(services),
    deadlinesCapability(),
  ];
}

/** Compatibility export for the original workspace workflow. */
export function openSourcesCapability(tabs: TabsCapability): StepCapability {
  const execute = async (context: StepContext): Promise<StepOutcome> => {
    const urls = requireUrls(context.step.input);
    const tabIds: number[] = [];
    for (const [index, url] of urls.entries()) {
      if (!(await context.stillCurrent()))
        return { kind: 'skipped', reason: 'Stopped before finishing.' };
      tabIds.push((await tabs.open(url, `${context.intentKey}:${index}`)).tabId);
    }
    if (!(await context.stillCurrent()))
      return { kind: 'skipped', reason: 'Stopped before finishing.' };
    const courseCode =
      typeof context.step.input['courseCode'] === 'string'
        ? context.step.input['courseCode']
        : null;
    const label =
      typeof context.step.input['label'] === 'string' ? context.step.input['label'] : null;
    const title = groupTitle([courseCode, label]);
    const groupId = await tabs.ensureGroup({ title, color: 'blue' }, tabIds);
    return {
      kind: 'done',
      result: `Opened ${tabIds.length} page${tabIds.length === 1 ? '' : 's'} in "${title}".`,
      sourcesVisited: urls,
      evidence: { groupId, tabIds, sessionKey: await tabs.sessionKey() },
    };
  };
  return {
    action: 'open-tab',
    execute,
    async reconcile(context) {
      const urls = requireUrls(context.step.input);
      return (
        await Promise.all(
          urls.map((_, index) => tabs.findByOperation(`${context.intentKey}:${index}`)),
        )
      ).some(Boolean)
        ? execute(context)
        : null;
    },
  };
}
