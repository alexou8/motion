/**
 * Builds the `chrome.*` surface Motion uses, inside one demo frame, on top of
 * the simulated browser. Only the calls the extension makes are present: an
 * unsupported call fails loudly instead of pretending to work.
 */
import {
  EXTENSION_ID,
  EXTENSION_ORIGIN,
  WINDOW_ID,
  WORKER_PATH,
  type ContextHandle,
  type ContextKind,
  type DemoBrowser,
  type PortEnd,
  type SenderInfo,
  type StorageArea,
  type TabInfo,
} from './browser';
import { DEMO_ORIGIN } from './course';

type Listener = (...args: never[]) => unknown;

function createEvent() {
  const listeners = new Set<Listener>();
  return {
    addListener: (listener: Listener) => void listeners.add(listener),
    removeListener: (listener: Listener) => void listeners.delete(listener),
    hasListener: (listener: Listener) => listeners.has(listener),
    emit: (...args: unknown[]) => [...listeners].map((listener) => listener(...(args as never[]))),
  };
}

/** Re-creates a value in this frame's realm, exactly as message passing would. */
const local = <T>(value: T): T =>
  value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);

function wrapPort(end: PortEnd) {
  const onMessage = createEvent();
  const onDisconnect = createEvent();
  const port = {
    name: end.name,
    sender: local(end.sender),
    onMessage,
    onDisconnect,
    postMessage: (message: unknown) => end.post(JSON.stringify(message)),
    disconnect: () => end.disconnect(),
  };
  end.receive({
    message: (json) => void onMessage.emit(JSON.parse(json), port),
    disconnect: () => void onDisconnect.emit(port),
  });
  return port;
}

export function installChromeApi(browser: DemoBrowser, kind: ContextKind, tabId?: number): void {
  const events = {
    'tabs.onActivated': createEvent(),
    'tabs.onUpdated': createEvent(),
    'tabs.onRemoved': createEvent(),
    'storage.onChanged': createEvent(),
    'storage.local.onChanged': createEvent(),
    'storage.session.onChanged': createEvent(),
    'alarms.onAlarm': createEvent(),
  };
  const onMessage = createEvent();
  const onConnect = createEvent();

  const context: ContextHandle = {
    kind,
    ...(tabId === undefined ? {} : { tabId }),
    message: (json, senderJson) =>
      new Promise((resolve, reject) => {
        let settled = false;
        const respond = (value?: unknown) => {
          if (settled) return;
          settled = true;
          resolve(value === undefined ? null : JSON.stringify(value));
        };
        const results = onMessage.emit(JSON.parse(json), JSON.parse(senderJson) as SenderInfo, respond);
        // Like Chrome, a frame whose script has not started has no receiving end.
        if (results.length === 0)
          return reject(new Error('Could not establish connection. Receiving end does not exist.'));
        // A listener keeps the channel open by returning true.
        if (!results.includes(true)) respond();
      }),
    connect: (port) => void onConnect.emit(wrapPort(port)),
    event: (name, argsJson) => {
      const args = JSON.parse(argsJson) as unknown[];
      events[name as keyof typeof events]?.emit(...args);
      if (name === 'storage.onChanged')
        events[`storage.${args[1] as StorageArea}.onChanged`].emit(args[0]);
    },
  };
  browser.register(context);

  const reply = (json: string | null): unknown => (json === null ? undefined : JSON.parse(json));

  const storageArea = (area: StorageArea) => ({
    onChanged: events[`storage.${area}.onChanged`],
    setAccessLevel: async () => undefined,
    get: async (query?: string | string[] | Record<string, unknown> | null) => {
      const defaults = query && typeof query === 'object' && !Array.isArray(query) ? query : {};
      const keys =
        query === null || query === undefined
          ? null
          : typeof query === 'string'
            ? [query]
            : Array.isArray(query)
              ? query
              : Object.keys(query);
      const stored = JSON.parse(browser.storageRead(area, keys)) as Record<string, unknown>;
      return { ...defaults, ...stored };
    },
    set: async (items: Record<string, unknown>) => browser.storageWrite(area, JSON.stringify(items)),
    remove: async (keys: string | string[]) =>
      browser.storageRemove(area, typeof keys === 'string' ? [keys] : keys),
    clear: async () => browser.storageRemove(area, null),
  });

  const matches = (tab: TabInfo, query: chrome.tabs.QueryInfo) =>
    (query.active === undefined || tab.active === query.active) &&
    (query.groupId === undefined || tab.groupId === query.groupId) &&
    (query.windowId === undefined || tab.windowId === query.windowId);

  const allIds = (ids: number | number[]) => (Array.isArray(ids) ? ids : [ids]);

  const api = {
    runtime: {
      id: EXTENSION_ID,
      lastError: undefined,
      onMessage,
      onConnect,
      onInstalled: createEvent(),
      onStartup: createEvent(),
      getURL: (path: string) => `${EXTENSION_ORIGIN}/${path.replace(/^\//, '')}`,
      getManifest: () => ({ background: { service_worker: WORKER_PATH } }),
      openOptionsPage: async () =>
        browser.notify('Settings is not part of this demo. It opens a full page in the extension.'),
      sendMessage: async (message: unknown) =>
        reply(await browser.sendToWorker(context, JSON.stringify(message))),
      connect: ({ name = '' }: { name?: string } = {}) =>
        wrapPort(browser.connectToWorker(context, name)),
    },
    storage: {
      local: storageArea('local'),
      session: storageArea('session'),
      onChanged: events['storage.onChanged'],
    },
    tabs: {
      onActivated: events['tabs.onActivated'],
      onUpdated: events['tabs.onUpdated'],
      onRemoved: events['tabs.onRemoved'],
      query: async (query: chrome.tabs.QueryInfo) =>
        local(browser.listTabs().filter((tab) => matches(tab, query))),
      get: async (id: number) => local(browser.tab(id)),
      create: async ({ url = '', active = true }: chrome.tabs.CreateProperties) =>
        local(browser.createTab(url, active)),
      update: async (id: number, { url, active }: chrome.tabs.UpdateProperties) => {
        if (url) browser.navigate(id, url);
        if (active) browser.activate(id);
        return local(browser.tab(id));
      },
      reload: async (id: number) => void browser.navigate(id, browser.tab(id).url),
      remove: async (ids: number | number[]) => allIds(ids).forEach((id) => browser.closeTab(id)),
      group: async ({ tabIds, groupId }: chrome.tabs.GroupOptions) =>
        browser.group(allIds(tabIds as number | number[]), groupId),
      ungroup: async (ids: number | number[]) => browser.ungroup(allIds(ids)),
      sendMessage: async (id: number, message: unknown) =>
        reply(await browser.sendToTab(context, id, JSON.stringify(message))),
      connect: (id: number, { name = '' }: { name?: string } = {}) =>
        wrapPort(browser.connectToTab(context, id, name)),
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      query: async ({ title, windowId }: chrome.tabGroups.QueryInfo) =>
        local(
          browser
            .listGroups()
            .filter(
              (group) =>
                (title === undefined || group.title === title) &&
                (windowId === undefined || group.windowId === windowId),
            ),
        ),
      get: async (id: number) => {
        const group = browser.listGroups().find((item) => item.id === id);
        if (!group) throw new Error(`No group with id: ${id}.`);
        return local(group);
      },
      update: async (id: number, patch: chrome.tabGroups.UpdateProperties) =>
        local(browser.updateGroup(id, patch as { title?: string; color?: string })),
    },
    windows: { update: async () => ({ id: WINDOW_ID }) },
    sidePanel: { open: async () => undefined },
    alarms: {
      onAlarm: events['alarms.onAlarm'],
      create: async (name: string, info: chrome.alarms.AlarmCreateInfo) =>
        browser.createAlarm(name, info.when ?? Date.now() + (info.delayInMinutes ?? 1) * 60_000),
      get: async (name: string) => browser.listAlarms().find((alarm) => alarm.name === name),
      getAll: async () => local(browser.listAlarms()),
      clear: async (name: string) => browser.clearAlarm(name),
      clearAll: async () => browser.listAlarms().forEach(({ name }) => browser.clearAlarm(name)),
    },
    notifications: {
      onClicked: createEvent(),
      onClosed: createEvent(),
      onButtonClicked: createEvent(),
      getAll: async () => ({}),
      create: async () => '',
      clear: async () => false,
    },
    permissions: {
      onAdded: createEvent(),
      onRemoved: createEvent(),
      // Only the synthetic course site. Cloud providers and the native
      // companion are never granted, so neither can be reached from here.
      contains: async ({ origins = [], permissions = [] }: chrome.permissions.Permissions) =>
        permissions.length === 0 && origins.every((origin) => origin === `${DEMO_ORIGIN}/*`),
      getAll: async () => ({ origins: [`${DEMO_ORIGIN}/*`], permissions: [] }),
      request: async () => false,
      remove: async () => false,
    },
  };

  // Replaces the inert `chrome` object an ordinary Chrome page already has.
  Object.defineProperty(globalThis, 'chrome', { value: api, configurable: true, writable: true });
}

/**
 * Gives this demo run its own database, so a second tab or a restart never
 * sees earlier records. Databases left by finished runs are removed.
 */
export function isolateDatabase(runId: string): void {
  const real = globalThis.indexedDB;
  const prefix = 'motion-demo-';
  const nameFor = (name: string) => `${prefix}${runId}-${name}`;
  const DAY_MS = 24 * 60 * 60 * 1000;
  void real
    .databases?.()
    .then((databases) => {
      for (const { name } of databases) {
        if (!name?.startsWith(prefix)) continue;
        const startedAt = Number.parseInt(name.slice(prefix.length).split('-')[0] ?? '', 36);
        if (Date.now() - startedAt > DAY_MS) real.deleteDatabase(name);
      }
    })
    .catch(() => undefined);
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
