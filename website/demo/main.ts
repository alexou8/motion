/** The landing page's simulated browser window and guide. */
import '@/assets/fonts.css';
import '@/ui/tokens.css';
import '../landing.css';
import { DemoBrowser, NO_GROUP, type BrowserView, type TabInfo } from './browser';
import { DEMO_ORIGIN, PAGES } from './course';
import { createPanelDriver, until } from './panelDriver';
import { SCENES, type Scene, type SceneContext } from './scenes';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

const pages = get('pages');
const done = new Set<string>();
let current: Scene | null = SCENES[0]!;
let running = false;
let browser: DemoBrowser;
let visitorTab = 0;

const say = (message: string) => {
  get('status').textContent = message;
};

const view: BrowserView = {
  showTab(tab, frameUrl) {
    const frame = element('iframe', 'page');
    frame.title = 'Synthetic course page';
    frame.dataset.tab = String(tab.id);
    frame.src = frameUrl;
    pages.querySelector(`[data-tab="${tab.id}"]`)?.remove();
    pages.append(frame);
  },
  removeTab: (tabId) => pages.querySelector(`[data-tab="${tabId}"]`)?.remove(),
  notify: say,
};

const panel = createPanelDriver(() => document.querySelector<HTMLIFrameElement>('#panel iframe'));

const context: SceneContext = {
  get browser() {
    return browser;
  },
  panel,
  say,
  showRow(text) {
    get('split').classList.add('is-row');
    const frame = pages.querySelector<HTMLIFrameElement>('iframe:not(.is-hidden)');
    const row = [...(frame?.contentDocument?.querySelectorAll('tr') ?? [])].find((entry) => entry.textContent?.includes(text));
    const { scrollX, scrollY } = window;
    // With its headings when they fit, so the date is not a cell without a name.
    row?.closest('table')?.scrollIntoView({ block: 'start' });
    if (row && row.getBoundingClientRect().bottom > frame!.clientHeight) row.scrollIntoView({ block: 'center' });
    window.scrollTo(scrollX, scrollY);
  },
  async visit(page, { reload = false } = {}) {
    get('split').classList.remove('is-row');
    if (!browser.listTabs().some((tab) => tab.id === visitorTab))
      visitorTab = browser.createTab(PAGES[page], true).id;
    else if (reload || browser.tab(visitorTab).url !== PAGES[page]) browser.navigate(visitorTab, PAGES[page]);
    browser.activate(visitorTab);
    await until(() => browser.tab(visitorTab).status === 'complete', 'the course page');
  },
};

function start(): void {
  browser?.dispose();
  pages.replaceChildren();
  browser = new DemoBrowser(view, {
    // There are no other courses to scan here, so that offer starts declined.
    [`motion.discovery:${DEMO_ORIGIN}`]: { optedIn: false },
  });
  window.motionDemoBrowser = browser;
  browser.watch(render);
  visitorTab = browser.createTab(PAGES.assignments, true).id;

  const worker = element('iframe');
  worker.title = 'Motion background worker';
  worker.src = 'demo/worker.html';
  get('worker').replaceChildren(worker);
  const side = element('iframe');
  side.title = 'Motion side panel';
  side.src = 'demo/panel.html';
  get('panel').replaceChildren(side);

  done.clear();
  current = SCENES[0]!;
  say('');
  render();
}

function tabButton(tab: TabInfo): HTMLElement {
  const button = element('button', 'tab', tab.title.split(' - ')[0] || 'Loading');
  button.type = 'button';
  if (tab.active) button.setAttribute('aria-current', 'page');
  button.addEventListener('click', () => browser.activate(tab.id));
  return button;
}

function renderBrowser(): void {
  const tabs = browser.listTabs();
  const strip: HTMLElement[] = tabs.filter((tab) => tab.groupId === NO_GROUP).map(tabButton);
  for (const group of browser.listGroups()) {
    const box = element('span', 'group');
    box.append(element('span', 'group-name', group.title || 'Group'));
    box.append(...tabs.filter((tab) => tab.groupId === group.id).map(tabButton));
    strip.push(box);
  }
  const tabStrip = get('tabs');
  tabStrip.replaceChildren(...strip);
  const shown = tabStrip.querySelector<HTMLElement>('[aria-current]');
  if (shown) tabStrip.scrollLeft = shown.offsetLeft - tabStrip.clientWidth / 2;
  const active = browser.activeTab();
  get('address').textContent = active?.url.replace('https://', '') ?? '';
  for (const frame of pages.querySelectorAll<HTMLIFrameElement>('iframe')) {
    const hidden = frame.dataset.tab !== String(active?.id);
    // Hidden with visibility, not display, so Motion can still read the layout.
    frame.classList.toggle('is-hidden', hidden);
    frame.inert = hidden;
  }
}

function renderTrace(): void {
  get('trace-count').textContent = String(browser.trace.length);
  get('trace').replaceChildren(
    ...browser.trace.map((entry) => {
      const row = element('li', entry.outcome);
      row.append(element('span', '', entry.from), element('code', '', entry.type), element('span', 'outcome', entry.outcome));
      if (entry.detail) row.append(element('q', '', entry.detail));
      return row;
    }),
  );
}

async function run(scene: Scene): Promise<void> {
  if (running) return;
  running = true;
  current = scene;
  say('Working in the panel…');
  // Whatever the guide is about to show should not be below the fold.
  const frame = document.querySelector('.window')!;
  const { top, bottom } = frame.getBoundingClientRect();
  if (top < 0 || bottom > window.innerHeight) frame.scrollIntoView({ block: 'start' });
  renderGuide();
  try {
    await scene.run(context);
  } catch (error) {
    console.error(error);
    say('That step did not finish. Restart the demo and try again.');
  } finally {
    running = false;
    renderGuide();
  }
}

function renderGuide(): void {
  for (const scene of SCENES) if (browser && scene.isDone(context)) done.add(scene.id);
  for (const [index, scene] of SCENES.entries()) {
    const item = get('steps').children[index] as HTMLElement;
    item.classList.toggle('is-done', done.has(scene.id));
    item.classList.toggle('is-current', scene === current);
    item.querySelector('.step-title')!.setAttribute('aria-expanded', String(scene === current));
    item.querySelector<HTMLElement>('.step-body')!.hidden = scene !== current;
    item.querySelector('.step-state')!.textContent = done.has(scene.id) ? 'Done' : '';
    item.querySelector<HTMLButtonElement>('.step-run')!.disabled = running;
  }
  renderNext();
}

const upNext = () => SCENES.find((scene) => !done.has(scene.id));

function renderNext(): void {
  const scene = upNext();
  const next = get<HTMLButtonElement>('next');
  // Offered only once the visitor has started, and never as a repeat.
  next.hidden = !scene || done.size === 0;
  next.disabled = running;
  if (scene) next.textContent = `Next: ${scene.title.toLowerCase()}`;
}

function buildGuide(): void {
  get('steps').replaceChildren(
    ...SCENES.map((scene, index) => {
      const item = element('li', 'step');
      const heading = element('h3');
      const title = element('button', 'step-title');
      title.type = 'button';
      title.append(element('span', 'step-number', String(index + 1)), element('span', '', scene.title), element('span', 'step-state'));
      title.addEventListener('click', () => {
        current = scene === current ? null : scene;
        renderGuide();
      });
      heading.append(title);
      const body = element('div', 'step-body');
      const action = element('button', 'step-run', scene.action);
      action.type = 'button';
      action.addEventListener('click', () => void run(scene));
      body.append(element('p', '', scene.body), action);
      item.append(heading, body);
      return item;
    }),
  );
}

let scheduled = false;
function render(): void {
  if (scheduled) return;
  scheduled = true;
  setTimeout(() => {
    scheduled = false;
    renderBrowser();
    renderTrace();
    renderGuide();
  }, 0);
}

/** Narrow screens show the current step alone; this brings back the rest. */
function showAllSteps(open: boolean): void {
  const toggle = get('all-steps');
  get('steps').classList.toggle('is-open', open);
  toggle.setAttribute('aria-expanded', String(open));
  toggle.textContent = open ? 'Show only this step' : `Show all ${SCENES.length} steps`;
}

buildGuide();
showAllSteps(false);
get('all-steps').addEventListener('click', () => showAllSteps(!get('steps').classList.contains('is-open')));
get('restart').addEventListener('click', start);
get('next').addEventListener('click', () => {
  const scene = upNext();
  if (scene) void run(scene);
});
start();
// Panel-only changes (an opened receipt, a dialog) do not pass through the browser.
setInterval(renderGuide, 400);
