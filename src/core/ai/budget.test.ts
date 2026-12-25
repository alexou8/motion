import { describe, expect, it, vi } from 'vitest';
import { AnthropicProvider } from '@/platform/ai/anthropic';
import type { FetchLike } from '@/platform/ai/http';
import { OpenAIProvider } from '@/platform/ai/openai';
import type { SecretStore } from '@/platform/ai/secrets';
import { MAX_REQUEST_CHARS, fitPrompt, recentTurns } from './budget';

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
