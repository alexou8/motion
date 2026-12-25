import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendToContentScript } from './contentBridge';

describe('asking a page that may still be loading', () => {
  let status: 'loading' | 'complete';
  let ready: boolean;
  const sendMessage = vi.fn(async () => {
    if (!ready) throw new Error('Receiving end does not exist.');
    return { content: 'synthetic' };
  });

  beforeEach(() => {
    vi.useFakeTimers();
    sendMessage.mockClear();
    status = 'loading';
    ready = false;
    vi.stubGlobal('chrome', { tabs: { sendMessage, get: async () => ({ id: 7, status }) } });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('waits for a page Motion has just opened', async () => {
    const answer = sendToContentScript(7, { type: 'motion:extract-content' });
    await vi.advanceTimersByTimeAsync(4_000);
    status = 'complete';
    ready = true;
    await vi.advanceTimersByTimeAsync(200);
    await expect(answer).resolves.toEqual({ content: 'synthetic' });
  });

  it('gives up quickly on a loaded page without Motion', async () => {
    status = 'complete';
    const answer = sendToContentScript(7, { type: 'motion:extract-content' });
    const refused = expect(answer).rejects.toThrow('Receiving end');
    await vi.advanceTimersByTimeAsync(1_000);
    await refused;
    expect(sendMessage).toHaveBeenCalledTimes(3);
  });

  it('does not wait for ever', async () => {
    const answer = sendToContentScript(7, { type: 'motion:extract-content' });
    const refused = expect(answer).rejects.toThrow('Receiving end');
    await vi.advanceTimersByTimeAsync(20_000);
    await refused;
  });
});
