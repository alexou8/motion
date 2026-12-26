/** Hosts Motion's real side panel, unmodified. */
import { hostBrowser } from './browser';
import { installChromeApi } from './chromeApi';
import { DEMO_ORIGIN } from './course';
import { installScriptedModel } from './scriptedModel';

const browser = hostBrowser();
installChromeApi(browser, 'panel');
installScriptedModel();

// A real browser would open the synthetic host. Show its page in a tab instead.
document.addEventListener(
  'click',
  (event) => {
    const link = (event.target as Element).closest?.('a[href]');
    const href = link?.getAttribute('href');
    if (!href?.startsWith(`${DEMO_ORIGIN}/`)) return;
    event.preventDefault();
    browser.openSource(href);
  },
  true,
);

await import('@/sidepanel/main');

export {};
