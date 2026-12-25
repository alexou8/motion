/** Hosts Motion's real background worker, unmodified. */
import { hostBrowser } from './browser';
import { installChromeApi } from './chromeApi';
import { isolateDatabase } from './runDatabase';

const browser = hostBrowser();
isolateDatabase(browser.runId);
installChromeApi(browser, 'worker');
await import('@/background/service-worker');
browser.markWorkerReady();

export {};
