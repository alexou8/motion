import { describe, expect, it } from 'vitest';
import { courseTaskSchema, EXTRACTION_VERSION, type CourseTask, type Provenance } from '../domain';
import { courseLinkSchema, type CourseLink } from '../graph';
import { agentSessionSchema } from '../session';
import { mergeExtractedTask } from '../storage/repositories';
import { buildStepContext } from './context';
import { buildAgentPrompt } from './prompt';
import { buildTrustedRefs } from './refs';

/** Synthetic. Stands for draft text a page's title was read from before Motion told the two apart. */
const DRAFT = 'SYNTHETIC-DRAFT-SENTENCE';
const NOW = '2026-10-05T12:00:00.000Z';
const URL_ = 'https://school.brightspace.com/d2l/le/content/363/viewContent/1/View';
const read = (extractionVersion: number, strategy?: string): Provenance =>
  ({ sourceUrl: URL_, pageTitle: DRAFT, platformId: 'd2l', pageType: 'assignment', capturedAt: NOW, extractionVersion, ...(strategy ? { strategy } : {}) });

const task = (fields: Partial<CourseTask> = {}) => courseTaskSchema.parse({
  id: 'task-1', courseId: 'c1', title: DRAFT, kind: 'assignment', provenance: read(1), createdAt: NOW, updatedAt: NOW,
  due: { iso: null, raw: '', zoneEvidence: 'none', confidence: 'low' }, ...fields,
});

function promptFor({ version, tasks = [], links = [] }: { version?: number; tasks?: CourseTask[]; links?: CourseLink[] }): string {
  const session = agentSessionSchema.parse({
    id: 's1', title: 'CP363', goal: 'Plan this week', createdAt: NOW, updatedAt: NOW,
    context: { sources: [{ url: URL_, title: DRAFT, kind: 'instructions', provenance: URL_, excerpt: `Compare two sources. ${DRAFT}`, ...(version ? { extractionVersion: version } : {}) }] },
  });
  const link = courseLinkSchema.parse({
    id: 'l1', courseId: 'c1', taskId: null, relation: 'has-reading', from: { kind: 'course', id: 'c1' },
    to: { kind: 'page', url: URL_, title: DRAFT }, confidence: 'medium', provenance: read(version ?? 1), userOverride: null,
  });
  const refs = buildTrustedRefs(session, { links: [link, ...links], tabs: [], tasks, notes: [] });
  return buildAgentPrompt({ session, goalText: 'Plan this week', refs, stepContext: buildStepContext(session, []) });
}

describe('what an earlier version of Motion stored', () => {
  it.each([undefined, 1, 2])('keeps titles and text read by version %s out of the prompt, and says the page has to be read again', (version) => {
    const prompt = promptFor({ ...(version ? { version } : {}) });
    expect(prompt).not.toContain(DRAFT);
    expect(prompt).toMatch(/Read by an earlier version.*S1/);
  });

  it('names each link by its reference, so a withheld title cannot be taken for the next one', () => {
    const rubric = courseLinkSchema.parse({
      id: 'l2', courseId: 'c1', taskId: null, relation: 'has-reading', from: { kind: 'course', id: 'c1' },
      to: { kind: 'page', url: `${URL_}?rubric`, title: 'Rubric' }, confidence: 'medium', provenance: read(EXTRACTION_VERSION), userOverride: null,
    });
    const prompt = promptFor({ links: [rubric] });
    const ref = /(\S+): Rubric/.exec(prompt)?.[1];
    expect(ref).toBe('L2');
  });

  it('sends them again once the page has been read by this version', () => {
    const prompt = promptFor({ version: EXTRACTION_VERSION });
    expect(prompt).toContain(`source: ${DRAFT}`);
    expect(prompt).toContain('Compare two sources.');
    expect(prompt).not.toMatch(/Read by an earlier version/);
  });

  it('names a task only by a title that cannot be a draft', () => {
    const correction = (field: string) => ({ field, correctedAt: NOW });
    expect(promptFor({ tasks: [task()] })).not.toContain(DRAFT);
    // Edited, but not the title, so the title is still the one that was read.
    expect(promptFor({ tasks: [task({ studentEdited: true, corrections: [correction('weight')] })] })).not.toContain(DRAFT);
    expect(promptFor({ tasks: [task({ studentEdited: true, provenance: read(1, 'lms-api') })] })).not.toContain(DRAFT);
    for (const known of [
      task({ provenance: read(EXTRACTION_VERSION) }),
      task({ provenance: read(1, 'lms-api') }),
      task({ manual: true }),
      task({ studentEdited: true, corrections: [correction('title')] }),
    ]) expect(promptFor({ tasks: [known] })).toContain(DRAFT);
  });

  it('still says what kind of task it is and when it is due', () => {
    const due = { iso: '2026-10-14T13:00:00.000Z', raw: '', zoneEvidence: 'explicit', confidence: 'high' } as CourseTask['due'];
    expect(promptFor({ tasks: [task({ due })] })).toMatch(/untitled assignment[^\n]*\n2026-10-14T13:00:00.000Z/);
  });

  it('does not call an old title newly read when a weight the student set keeps it in place', () => {
    const old = task({ studentEdited: true, weight: 20, corrections: [{ field: 'weight', correctedAt: NOW }] });
    const merged = mergeExtractedTask(old, task({ title: 'Report', provenance: read(EXTRACTION_VERSION) }));
    expect(merged.title).toBe(DRAFT);
    expect(promptFor({ tasks: [merged] })).not.toContain(DRAFT);
    const reread = mergeExtractedTask(task(), task({ title: 'Report', provenance: read(EXTRACTION_VERSION) }));
    expect(promptFor({ tasks: [reread] })).toContain('Report');
  });
});
