/**
 * The simulated browser behind the web demo.
 *
 * It plays the part Chrome plays for the installed extension: it owns tabs,
 * tab groups, extension storage, alarms and message routing. It contains no
 * Motion behaviour. Motion's own worker, content script and side panel run
 * unmodified in separate same-origin frames and reach this object through the
 * `chrome` API each frame builds for itself (see `chromeApi.ts`).
 *
 * Values cross between frames as JSON text, as Chrome serialises them, so each
 * frame only ever holds objects of its own realm and nothing can share state
 * by reference.
 */
import { samePage, type CourseChanges } from './course';

export const EXTENSION_ID = 'motiondemomotiondemomotiondemomo';
export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`;
export const WORKER_PATH = 'service-worker-loader.js';
export const WINDOW_ID = 1;
export const NO_GROUP = -1;

export type ContextKind = 'worker' | 'panel' | 'tab';
export type StorageArea = 'local' | 'session';

export interface TabInfo {
  id: number;
  windowId: number;
  url: string;
  title: string;
  status: 'loading' | 'complete';
  active: boolean;
  groupId: number;
  lastAccessed: number;
}

export interface GroupInfo {
  id: number;
  windowId: number;
  title: string;
  color: string;
}

export interface SenderInfo {
  id: string;
  url: string;
  frameId?: number;
  tab?: TabInfo;
}

/** One end of a port, as seen by the frame that holds it. */
export interface PortEnd {
  name: string;
  sender: SenderInfo;
  receive(handlers: { message(json: string): void; disconnect(): void }): void;
  post(json: string): void;
  disconnect(): void;
}

/** What a frame registers so the simulated browser can reach its listeners. */
export interface ContextHandle {
  kind: ContextKind;
  tabId?: number;
  /** Resolves to the reply as JSON, or null when no listener answered. */
  message(json: string, senderJson: string): Promise<string | null>;
  connect(port: PortEnd): void;
  event(name: string, argsJson: string): void;
}

export interface TraceEntry {
  id: number;
  from: string;
  type: string;
  outcome: 'accepted' | 'refused';
  detail: string;
}

export interface BrowserView {
  /** Shows, replaces or removes the frame that renders a tab. */
  showTab(tab: TabInfo, frameUrl: string): void;
  removeTab(tabId: number): void;
  notify(message: string): void;
}

function portPair(name: string, sender: SenderInfo): [PortEnd, PortEnd] {
  type Side = { handlers: { message(json: string): void; disconnect(): void } | null; queue: string[] };
  const sides: [Side, Side] = [
    { handlers: null, queue: [] },
    { handlers: null, queue: [] },
  ];
  let open = true;
  const end = (mine: Side, theirs: Side): PortEnd => ({
    name,
    sender,
    receive(handlers) {
      mine.handlers = handlers;
      for (const json of mine.queue.splice(0)) queueMicrotask(() => handlers.message(json));
    },
    post(json) {
      if (!open) throw new Error('Attempting to use a disconnected port object');
      if (theirs.handlers) queueMicrotask(() => theirs.handlers?.message(json));
      else theirs.queue.push(json);
    },
    disconnect() {
      if (!open) return;
      open = false;
      queueMicrotask(() => theirs.handlers?.disconnect());
    },
  });
  return [end(sides[0], sides[1]), end(sides[1], sides[0])];
}

export class DemoBrowser {
  /** Distinguishes this run's IndexedDB database from any other open demo. */
  readonly runId = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
  readonly trace: TraceEntry[] = [];

  private readonly contexts = new Set<ContextHandle>();
  private readonly tabs = new Map<number, TabInfo>();
  private readonly groups = new Map<number, GroupInfo>();
  private readonly storage: Record<StorageArea, Map<string, string>> = {
    local: new Map(),
    session: new Map(),
  };
  private readonly alarms = new Map<string, { when: number; timer: ReturnType<typeof setTimeout> }>();
  private readonly watchers = new Set<() => void>();
  private readonly sources = new Map<number, (url: string) => boolean>();
  private pendingSource: { tabId: number; url: string } | null = null;
  /** Facts the guide checks off. They are only ever set by what really happened. */
  readonly shownSources: string[] = [];
  submissions = 0;
  /** What the made-up instructor has changed; pages read it when they load. */
  readonly course: CourseChanges = { samplingPlanMoved: false };
  private nextId = 1;
  private frameSequence = 0;
  private workerReady!: () => void;
  private readonly worker = new Promise<void>((resolve) => {
    this.workerReady = resolve;
  });

  constructor(
    private readonly view: BrowserView,
    preferences: Record<string, unknown>,
  ) {
    for (const [key, value] of Object.entries(preferences))
      this.storage.local.set(key, JSON.stringify(value));
  }

  /* ---- frames ---- */

  register(context: ContextHandle): void {
    this.contexts.add(context);
  }

  /** Chrome holds messages while a service worker starts; so does this. */
  markWorkerReady(): void {
    this.workerReady();
  }

  watch(listener: () => void): () => void {
    this.watchers.add(listener);
    return () => this.watchers.delete(listener);
  }

  private changed(): void {
    for (const watcher of this.watchers) watcher();
  }

  dispose(): void {
    for (const { timer } of this.alarms.values()) clearTimeout(timer);
    this.contexts.clear();
    this.watchers.clear();
  }

  private context(kind: ContextKind, tabId?: number): ContextHandle | undefined {
    return [...this.contexts].find((item) => item.kind === kind && item.tabId === tabId);
  }

  private emit(name: string, args: unknown[], kinds: ContextKind[] = ['worker', 'panel']): void {
    const json = JSON.stringify(args);
    for (const context of this.contexts)
      if (kinds.includes(context.kind)) queueMicrotask(() => context.event(name, json));
  }

  private senderOf(from: ContextHandle): SenderInfo {
    if (from.kind === 'worker')
      return { id: EXTENSION_ID, url: `${EXTENSION_ORIGIN}/${WORKER_PATH}` };
    if (from.kind === 'panel')
      return { id: EXTENSION_ID, url: `${EXTENSION_ORIGIN}/src/sidepanel/index.html` };
    const tab = this.tabs.get(from.tabId!);
    if (!tab) throw new Error('This tab has been closed.');
    return { id: EXTENSION_ID, url: tab.url, frameId: 0, tab };
  }

  /* ---- messaging ---- */

  async sendToWorker(from: ContextHandle, json: string): Promise<string | null> {
    const sender = JSON.stringify(this.senderOf(from));
    await this.worker;
    const worker = this.context('worker');
    if (!worker) throw new Error('Could not establish connection. Receiving end does not exist.');
    const reply = await worker.message(json, sender);
    this.record(from, json, reply);
    return reply;
  }

  /**
   * Sends a toolbar command for the current tab, as the extension's own popup
   * would, and returns the worker's answer word for word.
   */
  async commandFromGuide(action: string): Promise<string> {
    const panel = this.context('panel');
    const tabId = this.activeTab()?.id;
    if (!panel || tabId === undefined) throw new Error('The demo is still starting.');
    const message = { type: 'popup-command', action, tabId, sessionId: null };
    const reply = await this.sendToWorker(panel, JSON.stringify(message));
    const answer = JSON.parse(reply ?? 'null') as { ok?: boolean; error?: string } | null;
    return answer?.ok === false ? (answer.error ?? 'No reason given.') : 'The command was accepted.';
  }

  async sendToTab(from: ContextHandle, tabId: number, json: string): Promise<string | null> {
    const target = this.context('tab', tabId);
    if (!target) throw new Error('Could not establish connection. Receiving end does not exist.');
    return target.message(json, JSON.stringify(this.senderOf(from)));
  }

  connectToWorker(from: ContextHandle, name: string): PortEnd {
    const [mine, theirs] = portPair(name, this.senderOf(from));
    void this.worker.then(() => this.context('worker')?.connect(theirs));
    return mine;
  }

  connectToTab(from: ContextHandle, tabId: number, name: string): PortEnd {
    const target = this.context('tab', tabId);
    if (!target) throw new Error('Could not establish connection. Receiving end does not exist.');
    const [mine, theirs] = portPair(name, this.senderOf(from));
    queueMicrotask(() => target.connect(theirs));
    return mine;
  }

  private record(from: ContextHandle, json: string, reply: string | null): void {
    const { type } = JSON.parse(json) as { type?: unknown };
    // State polls would drown the messages worth reading.
    if (type === 'get-state') return;
    const answer = reply ? (JSON.parse(reply) as { ok?: boolean; error?: string } | null) : null;
    const refused = answer?.ok === false;
    this.trace.push({
      id: this.trace.length + 1,
      from: from.kind === 'tab' ? `Course tab ${from.tabId}` : 'Side panel',
      type: String(type),
      outcome: refused ? 'refused' : 'accepted',
      detail: refused ? (answer.error ?? '') : '',
    });
    this.changed();
  }

  /* ---- storage ---- */

  storageRead(area: StorageArea, keys: string[] | null): string {
    const store = this.storage[area];
    const entries = (keys ?? [...store.keys()]).flatMap((key) => {
      const value = store.get(key);
      return value === undefined ? [] : [`${JSON.stringify(key)}:${value}`];
    });
    return `{${entries.join(',')}}`;
  }

  storageWrite(area: StorageArea, json: string): void {
    const changes: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(JSON.parse(json) as Record<string, unknown>)) {
      const next = JSON.stringify(value);
      const previous = this.storage[area].get(key);
      if (next === undefined || next === previous) continue;
      this.storage[area].set(key, next);
      changes[key] = {
        newValue: value,
        ...(previous === undefined ? {} : { oldValue: JSON.parse(previous) }),
      };
    }
    if (Object.keys(changes).length > 0) this.emit('storage.onChanged', [changes, area]);
  }

  storageRemove(area: StorageArea, keys: string[] | null): void {
    const changes: Record<string, unknown> = {};
    for (const key of keys ?? [...this.storage[area].keys()]) {
      const previous = this.storage[area].get(key);
      if (previous === undefined) continue;
      this.storage[area].delete(key);
      changes[key] = { oldValue: JSON.parse(previous) };
    }
    if (Object.keys(changes).length > 0) this.emit('storage.onChanged', [changes, area]);
  }

  /* ---- tabs ---- */

  listTabs(): TabInfo[] {
    return [...this.tabs.values()].map((tab) => ({ ...tab }));
  }

  listGroups(): GroupInfo[] {
    return [...this.groups.values()].map((group) => ({ ...group }));
  }

  tab(tabId: number): TabInfo {
    const tab = this.tabs.get(tabId);
    if (!tab) throw new Error(`No tab with id: ${tabId}.`);
    return tab;
  }

  activeTab(): TabInfo | undefined {
    return [...this.tabs.values()].find((tab) => tab.active);
  }

  createTab(url: string, active: boolean): TabInfo {
    const tab: TabInfo = {
      id: this.nextId++,
      windowId: WINDOW_ID,
      url: '',
      title: '',
      status: 'loading',
      active: false,
      groupId: NO_GROUP,
      lastAccessed: Date.now(),
    };
    this.tabs.set(tab.id, tab);
    this.navigate(tab.id, url);
    if (active) this.activate(tab.id);
    return tab;
  }

  navigate(tabId: number, url: string): TabInfo {
    const tab = this.tab(tabId);
    for (const context of this.contexts) if (context.tabId === tabId) this.contexts.delete(context);
    tab.url = url;
    tab.status = 'loading';
    this.emit('tabs.onUpdated', [tabId, { status: 'loading', url }, tab]);
    this.frameSequence += 1;
    this.view.showTab(tab, `demo/course.html?tab=${tabId}&load=${this.frameSequence}`);
    this.changed();
    return tab;
  }

  tabLoaded(tabId: number, title: string): void {
    const tab = this.tab(tabId);
    tab.title = title;
    tab.status = 'complete';
    if (this.pendingSource?.tabId === tabId) this.showSource(tabId, this.pendingSource.url);
    this.emit('tabs.onUpdated', [tabId, { status: 'complete', title }, tab]);
    this.changed();
  }

  /* ---- source links ---- */

  onSource(tabId: number, show: (url: string) => boolean): void {
    this.sources.set(tabId, show);
  }

  private showSource(tabId: number, url: string): void {
    this.pendingSource = null;
    if (this.sources.get(tabId)?.(url)) this.shownSources.push(url);
    this.changed();
  }

  /** Follows a source link from the panel to the tab already showing that page. */
  openSource(url: string): void {
    const page = url.split('#')[0]!;
    const open = [...this.tabs.values()].find((tab) => samePage(tab.url, page));
    if (open) {
      this.activate(open.id);
      this.showSource(open.id, url);
      return;
    }
    this.pendingSource = { tabId: this.createTab(page, true).id, url };
  }

  submitted(): void {
    this.submissions += 1;
    this.view.notify('Submit was pressed on the made-up page. Nothing was sent, and an approval works only once.');
    this.changed();
  }

  activate(tabId: number): TabInfo {
    const next = this.tab(tabId);
    if (!next.active) {
      for (const tab of this.tabs.values()) tab.active = tab.id === tabId;
      next.lastAccessed = Date.now();
      this.emit('tabs.onActivated', [{ tabId, windowId: WINDOW_ID }]);
      this.changed();
    }
    return next;
  }

  closeTab(tabId: number): void {
    const tab = this.tab(tabId);
    for (const context of this.contexts) if (context.tabId === tabId) this.contexts.delete(context);
    this.tabs.delete(tabId);
    this.view.removeTab(tabId);
    this.pruneGroups();
    this.emit('tabs.onRemoved', [tabId, { windowId: WINDOW_ID, isWindowClosing: false }]);
    const [first] = this.tabs.keys();
    if (tab.active && first !== undefined) this.activate(first);
    this.changed();
  }

  group(tabIds: number[], groupId?: number): number {
    const tabs = tabIds.map((id) => this.tab(id));
    const id = groupId ?? this.nextId++;
    if (groupId === undefined)
      this.groups.set(id, { id, windowId: WINDOW_ID, title: '', color: 'grey' });
    else if (!this.groups.has(id)) throw new Error(`No group with id: ${id}.`);
    for (const tab of tabs) tab.groupId = id;
    this.pruneGroups();
    this.changed();
    return id;
  }

  ungroup(tabIds: number[]): void {
    for (const id of tabIds) this.tab(id).groupId = NO_GROUP;
    this.pruneGroups();
    this.changed();
  }

  updateGroup(groupId: number, patch: { title?: string; color?: string }): GroupInfo {
    const group = this.groups.get(groupId);
    if (!group) throw new Error(`No group with id: ${groupId}.`);
    Object.assign(group, patch);
    this.changed();
    return group;
  }

  private pruneGroups(): void {
    const used = new Set([...this.tabs.values()].map((tab) => tab.groupId));
    for (const id of this.groups.keys()) if (!used.has(id)) this.groups.delete(id);
  }

  /* ---- everything else the extension asks Chrome for ---- */

  createAlarm(name: string, when: number): void {
    this.clearAlarm(name);
    const timer = setTimeout(() => {
      this.alarms.delete(name);
      this.emit('alarms.onAlarm', [{ name, scheduledTime: when }], ['worker']);
    }, Math.max(0, when - Date.now()));
    this.alarms.set(name, { when, timer });
  }

  clearAlarm(name: string): boolean {
    const alarm = this.alarms.get(name);
    if (alarm) clearTimeout(alarm.timer);
    return this.alarms.delete(name);
  }

  listAlarms(): { name: string; scheduledTime: number }[] {
    return [...this.alarms].map(([name, { when }]) => ({ name, scheduledTime: when }));
  }

  notify(message: string): void {
    this.view.notify(message);
  }
}

declare global {
  interface Window {
    motionDemoBrowser?: DemoBrowser;
  }
}

/** The simulated browser this frame belongs to. */
export function hostBrowser(): DemoBrowser {
  const browser = window.parent.motionDemoBrowser;
  if (!browser || window.parent === window)
    throw new Error('This page only works inside the Motion demo.');
  return browser;
}
