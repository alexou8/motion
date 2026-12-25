import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resolveAdapter } from '@/core/adapters';
import { sourceQuoteUrl } from '@/core/view/sourceQuote';
import { SUBSTITUTIONS, contentSecurityPolicy, substitute } from '../vite.config';
import { DEMO_ORIGIN, PAGES, dueText, pageAt, renderPage } from './course';
import { SCRIPTED_LABEL, scriptedReply } from './scriptedModel';
import { findQuotedText, parseTextFragment } from './textFragment';

describe('build substitutions', () => {
  it.each(SUBSTITUTIONS.flatMap(({ files }) => [...files]))('still applies to %s', (path) => {
    const source = readFileSync(path, 'utf8');
    expect(substitute(path, source)).not.toBe(source);
  });

  it('fails the build when the source no longer matches', () => {
    expect(() => substitute('src/core/adapters/d2l.ts', 'const HOSTS = [];')).toThrow(/no longer matches/);
  });

  it('leaves every other file alone', () => {
    expect(substitute('src/core/policy/approval.ts', 'window.location')).toBe('window.location');
  });

  it('is what makes the demo host readable: the real adapter refuses it', () => {
    expect(resolveAdapter(PAGES.assignment)).toBeNull();
  });
});

describe('site policy', () => {
  it.each(['website/index.html', 'website/demo/panel.html', 'website/demo/worker.html', 'website/demo/course.html'])(
    'gives %s no network access',
    (page) => {
      const policy = contentSecurityPolicy(page);
      expect(policy).toContain("connect-src 'none'");
      expect(policy).not.toMatch(/unsafe|https?:/);
    },
  );
});

describe('synthetic course', () => {
  it('uses a host that cannot exist', () => {
    expect(new URL(DEMO_ORIGIN).hostname).toMatch(/\.example$/);
  });

  it('labels every page as synthetic', () => {
    for (const url of [...Object.values(PAGES), `${DEMO_ORIGIN}/d2l/elsewhere`])
      expect(renderPage(url).html).toContain('Synthetic course page');
  });

  it('recognises a page after Motion adds its own marker to the address', () => {
    expect(pageAt(`${PAGES.assignment}&motion_op=abc#:~:text=x`)).toBe('assignment');
    expect(pageAt(`${DEMO_ORIGIN}/d2l/lms/dropbox/user/folder_submit_files.d2l`)).toBeNull();
  });

  it('dates its deadlines from today', () => {
    expect(dueText(9, ' UTC', new Date('2026-12-25T12:00:00Z'))).toBe('Due on Jan 3, 2027 11:59 PM UTC');
  });
});

describe('source highlighting', () => {
  const page = document.createElement('main');
  page.innerHTML = renderPage(PAGES.assignment).html;

  it.each([
    'Compare your two visits in a single table.',
    'Describe the site and explain why it suits a field survey.',
    'Quality of observations: 40 points',
  ])('finds the sentence a real source link quotes: %s', (sentence) => {
    const quote = parseTextFragment(sourceQuoteUrl(PAGES.assignment, sentence));
    expect(findQuotedText(page, quote!)?.toString()).toBe(sentence);
  });

  it('matches the first and last words of a long quote', () => {
    const range = findQuotedText(page, { start: 'choose one outdoor', end: 'field survey.' });
    expect(range?.toString()).toMatch(/^Choose one outdoor .* field survey\.$/);
  });

  it('highlights nothing when the text is not on the page', () => {
    expect(findQuotedText(page, { start: 'not on this page', end: null })).toBeNull();
    expect(parseTextFragment(PAGES.assignment)).toBeNull();
  });
});

describe('scripted replies', () => {
  const labels = 'source="snapshot labels (T2)"\ne1: Comments\ne2: Submit\n----END';

  it('says it is scripted in every reply', () => {
    for (const [prompt, message] of [['', 'hello'], ['T1', 'Look at the submission form'], [labels, 'Submit it for me']] as const)
      expect(JSON.parse(scriptedReply(prompt, message)).reply).toContain(SCRIPTED_LABEL);
  });

  it('proposes a submission only for a Submit button Motion has already seen', () => {
    expect(JSON.parse(scriptedReply('T1', 'Submit it')).plan[0].call.tool).toBe('snapshot_tab');
    expect(JSON.parse(scriptedReply(labels, 'Submit it')).plan[0].call).toEqual({
      tool: 'submit_assignment',
      tabRef: 'T2',
      handle: 'e2',
    });
  });
});
