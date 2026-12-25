import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resolveAdapter } from '@/core/adapters';
import { HOST_PATTERNS } from '@/core/adapters/d2lHosts';
import { sourceQuoteUrl } from '@/core/view/sourceQuote';
import { HOSTS_MODULE, SUBSTITUTIONS, contentSecurityPolicy, substitute } from '../vite.config';
import { DEMO_ORIGIN, PAGES, dueText, pageAt, renderPage } from './course';
import { HOST_PATTERNS as DEMO_HOSTS } from './hosts';
import { SCRIPTED_LABEL, scriptedReply } from './scriptedModel';
import { findQuotedText, parseTextFragment } from './textFragment';

describe('build substitutions', () => {
  it.each(SUBSTITUTIONS.flatMap(({ files }) => [...files]))('still applies to %s', (path) => {
    const source = readFileSync(path, 'utf8');
    expect(substitute(path, source)).not.toBe(source);
  });

  it('fails the build when the source no longer matches', () => {
    expect(() => substitute('src/content/observer.ts', 'const url = here();')).toThrow(/no longer matches/);
  });

  it('leaves every other file alone', () => {
    expect(substitute('src/core/policy/approval.ts', 'window.location')).toBe('window.location');
  });

  it('is not how the demo host becomes readable: the adapter imports its hosts from one module', () => {
    const imports = [...readFileSync('src/core/adapters/d2l.ts', 'utf8').matchAll(/from '([^']+)'/g)].map((match) => match[1]!);
    expect(imports.filter((path) => HOSTS_MODULE.find.test(path))).toEqual(['./d2lHosts']);
    expect(DEMO_HOSTS.some((pattern) => pattern.test(new URL(DEMO_ORIGIN).hostname))).toBe(true);
    expect(DEMO_HOSTS).toEqual(expect.arrayContaining([...HOST_PATTERNS]));
  });

  it('leaves the real adapter refusing the demo host', () => {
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

  it('contradicts itself on purpose, and moves a date only when told to', () => {
    const now = new Date('2026-12-25T12:00:00Z');
    expect(renderPage(PAGES.syllabus, now).html).toContain('Jan 1, 2027 11:59 PM');
    expect(renderPage(PAGES.assignments, now).html).toContain('Due on Jan 3, 2027 11:59 PM UTC');
    expect(renderPage(PAGES.assignments, now).html).toContain('Jan 10, 2027');
    expect(renderPage(PAGES.assignments, now, { samplingPlanMoved: true }).html).toContain('Jan 7, 2027');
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
