import { describe, expect, it, vi } from 'vitest';
import { AnthropicProvider } from '@/platform/ai/anthropic';
import type { FetchLike } from '@/platform/ai/http';
import { OpenAIProvider } from '@/platform/ai/openai';
import type { SecretStore } from '@/platform/ai/secrets';
import { MAX_PROMPT_CHARS, MAX_REQUEST_CHARS, fitPrompt, recentTurns } from './budget';

const secrets: SecretStore = {
  persistence: 'session', get: async () => 'synthetic-key', set: async () => {}, forget: async () => {}, has: async () => true,
};

describe('the size of one request', () => {
  it.each([OpenAIProvider, AnthropicProvider])('is checked by the adapter itself, before anything is sent', async (Provider) => {
    const fetchImpl = vi.fn();
    const provider = new Provider({ secrets, fetchImpl: fetchImpl as unknown as FetchLike });
    // Neither part is over the limit alone.
    const request = {
      system: 's'.repeat(MAX_REQUEST_CHARS - 1_000), model: 'synthetic',
      messages: [{ role: 'user' as const, content: 'u'.repeat(1_001) }],
    };
    await expect(provider.generate(request)).rejects.toThrow(/24,000 characters.*nothing was sent/);
    await expect((async () => { for await (const _ of provider.stream(request)); })()).rejects.toThrow(/24,000/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [OpenAIProvider, { status: 'completed', output_text: '{}' }],
    [AnthropicProvider, { type: 'message', stop_reason: 'end_turn', content: [{ type: 'text', text: '{}' }] }],
  ])('covers what the adapter adds, in the body it really sends', async (Provider, reply) => {
    const fetchImpl = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(JSON.stringify(reply), { headers: { 'content-type': 'application/json' } }));
    const provider = new Provider({ secrets, fetchImpl: fetchImpl as unknown as FetchLike });
    const ask = (total: number) => provider.generate({
      system: 's'.repeat(total - 1_000), model: 'synthetic', json: true, messages: [{ role: 'user', content: 'u'.repeat(1_000) }],
    });
    await ask(MAX_PROMPT_CHARS);
    // Fits as asked, but not once an adapter has added its instruction.
    await ask(MAX_REQUEST_CHARS).catch((error: Error) => expect(error.message).toMatch(/nothing was sent/));
    expect(fetchImpl).toHaveBeenCalled();
    for (const [, init] of fetchImpl.mock.calls) {
      const { instructions = '', system = '', input = [], messages = [] } = JSON.parse(String(init?.body));
      const text = instructions + system + [...input, ...messages].map(({ content }: { content: string }) => content).join('');
      expect(text.length).toBeLessThanOrEqual(24_000);
    }
  });

  it('keeps the newest turns, and never opens on Motion’s own words', () => {
    const turn = (role: 'user' | 'assistant', name: string, size: number) => ({ role, content: name.padEnd(size, '.') });
    const turns = [turn('user', 'one', 3_000), turn('assistant', 'two', 3_000), turn('user', 'three', 3_000), turn('assistant', 'four', 900), turn('user', 'five', 900)];
    expect(recentTurns(turns).map(({ content }) => content.replace(/\./g, ''))).toEqual(['three', 'four', 'five']);
    expect(recentTurns([turn('user', 'long', 9_000)])[0]?.content).toHaveLength(4_000);
  });

  it('gives up material, not the frame around it', () => {
    const prompt = fitPrompt((chars) => `rules ${'m'.repeat(chars)} question`, 500);
    expect(prompt.length).toBeLessThanOrEqual(500);
    expect(prompt).toMatch(/^rules m+ question$/);
  });
});
