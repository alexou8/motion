/**
 * Stands in for Chrome's on-device model. It is a lookup, not a model: it
 * proposes the same two steps for a submit request and says so in every reply.
 * Whatever it proposes still goes through Motion's real plan parser, tool
 * guard, policy and approval gate, which treat it as untrusted.
 */
export const SCRIPTED_LABEL = 'Scripted demo reply (no AI is running).';

const answer = (reply: string, plan: unknown[] = []): string =>
  JSON.stringify({ reply: `${SCRIPTED_LABEL} ${reply}`, plan });

export function scriptedReply(prompt: string, message: string): string {
  if (!/\bsubmi(t|ssion)\b/i.test(message))
    return answer('This demo only answers the messages the guide sends. Everything else in the panel is live.');

  const labels = [...prompt.matchAll(/snapshot labels \((T\d+)\)([\s\S]*?)(?=\n<|\n\[|$)/g)];
  for (const [, tabRef, text = ''] of labels) {
    const handle = /(e\d+): Submit\b/.exec(text)?.[1];
    if (handle)
      return answer('I found the Submit button. Submitting is yours to confirm.', [
        { title: 'Submit the assignment', call: { tool: 'submit_assignment', tabRef, handle } },
      ]);
  }
  const tabRef = /\bT\d+\b/.exec(prompt)?.[0] ?? 'T1';
  return answer('First I will look at the controls on this page.', [
    { title: 'Look at the submission form', call: { tool: 'snapshot_tab', tabRef } },
  ]);
}

interface Prompt {
  role: string;
  content: string;
}

export function installScriptedModel(): void {
  const model = {
    availability: async () => 'available',
    create: async ({ initialPrompts = [] }: { initialPrompts?: Prompt[] } = {}) => {
      const earlier = initialPrompts.map((item) => item.content).join('\n');
      const reply = (input: string) => scriptedReply(`${earlier}\n${input}`, input);
      return {
        prompt: async (input: string) => reply(input),
        async *promptStreaming(input: string) {
          yield reply(input);
        },
        destroy: () => undefined,
      };
    },
  };
  // Always replaces a real on-device model: the demo must behave the same
  // everywhere and must never run one.
  Object.defineProperty(globalThis, 'LanguageModel', { value: model, configurable: true });
}
