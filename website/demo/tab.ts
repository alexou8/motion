/** One simulated tab: a synthetic course page with Motion's real content script. */
import './course.css';
import { hostBrowser } from './browser';
import { installChromeApi } from './chromeApi';
import { DEMO_ORIGIN, renderPage } from './course';
import { findQuotedText, parseTextFragment } from './textFragment';

const browser = hostBrowser();
const tabId = Number(new URLSearchParams(window.location.search).get('tab'));
const { url } = browser.tab(tabId);
const page = renderPage(url, new Date(), browser.course);

document.title = page.title;
document.body.innerHTML = page.html;

function follow(target: string): void {
  if (new URL(target, url).origin === DEMO_ORIGIN) browser.navigate(tabId, new URL(target, url).href);
}

document.addEventListener('click', (event) => {
  const link = (event.target as Element).closest('a[href]');
  if (!link) return;
  event.preventDefault();
  follow(link.getAttribute('href')!);
});

document.addEventListener('submit', (event) => {
  event.preventDefault();
  document.querySelector('#submission-result')!.textContent =
    'Simulated submission received. Nothing left your browser.';
  window.scrollTo({ top: document.body.scrollHeight });
  browser.submitted();
});

browser.onSource(tabId, (source) => {
  const quote = parseTextFragment(source);
  const range = quote && findQuotedText(document.querySelector('main')!, quote);
  if (!range) return false;
  const block = range.startContainer.parentElement!.closest('li, td, p, h1, h2') ?? document.body;
  if ('highlights' in CSS) CSS.highlights.set('motion-source', new Highlight(range));
  else block.classList.add('source-block');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  block.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
  return true;
});

// The one thing a frame cannot fake natively: which site it is on. The site
// build points `window.location` inside src/content at this object.
Object.defineProperty(globalThis, '__MOTION_DEMO_LOCATION__', {
  value: { href: url, origin: DEMO_ORIGIN, assign: follow },
});
// Course-wide discovery asks the LMS for more pages. There is no LMS here.
window.fetch = async () => new Response('', { status: 404 });

installChromeApi(browser, 'tab', tabId);
await import('@/content/content-script');
browser.tabLoaded(tabId, page.title);

export {};
