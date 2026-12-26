/**
 * Waits for the settings page Motion opens when it is first installed.
 *
 * Chrome puts it in the active blank tab a moment after the worker starts. A
 * suite that has just opened a blank tab of its own would have that one taken
 * over, and its first navigation interrupted.
 */
export async function firstRunSettings(context, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const page = context.pages().find((candidate) => candidate.url().includes('/src/options/index.html'));
    if (page) {
      await page.waitForLoadState('domcontentloaded');
      return page;
    }
    await new Promise((settle) => setTimeout(settle, 50));
  }
  throw new Error('Motion did not open its first-run settings after installation.');
}
