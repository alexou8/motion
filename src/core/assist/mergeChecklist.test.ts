import { describe, expect, it } from 'vitest';
import type { Checklist, Requirement } from '../domain';
import { describeMerge, findChecklist, mergeRequirements } from './mergeChecklist';

/* Every requirement below is made up. */
const NOW = '2026-10-01T12:00:00.000Z';
const LATER = '2026-10-02T12:00:00.000Z';
const URL = 'https://lms.example/assignment/1';
let next = 0;
const item = (text: string, extra: Partial<Requirement> = {}): Requirement => ({
  id: `item-${(next += 1)}`,
  text,
  done: false,
  manual: false,
  provenance: {
    sourceUrl: URL, pageTitle: 'Synthetic', platformId: 'd2l', pageType: 'assignment', capturedAt: NOW, extractionVersion: 2,
  },
  ...extra,
});
const merge = (existing: Requirement[], fresh: Requirement[], complete = true, noticedAt = NOW) =>
  mergeRequirements(existing, fresh, { noticedAt, complete });

describe('reading an assignment again', () => {
  it('leaves an unchanged checklist alone, whatever the spacing and case', () => {
    const old = item('Cite at least 3 sources.', { done: true });
    const result = merge([old], [item('cite at  least 3 sources.')]);
    expect(result.items).toEqual([old]);
    expect(describeMerge(result)).toBe('Read the page again. The checklist is unchanged.');
  });

  it('keeps the tick on a reworded item and shows the wording it replaced', () => {
    const old = item('Write between 900 and 1200 words.', { done: true });
    const { items } = merge([old], [item('Write between 1000 and 1500 words.')]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: old.id,
      done: true,
      text: 'Write between 1000 and 1500 words.',
      change: { kind: 'reworded', previousText: 'Write between 900 and 1200 words.', reviewed: false },
    });
  });

  it('flags a reversed instruction instead of treating it as the same one', () => {
    const { items } = merge([item('Do not use APA style.')], [item('Use APA style.')]);
    expect(items.every(({ change }) => change)).toBe(true);
  });

  it('keeps comparing with the last wording the student accepted', () => {
    const once = merge([item('Write at least 900 words.')], [item('Write at least 1000 words.')]).items;
    const twice = merge(once, [item('Write at least 1100 words.')], true, LATER).items;
    expect(twice[0]!.change?.previousText).toBe('Write at least 900 words.');
    expect(merge(twice, [item('Write at least 900 words.')]).items[0]!.change).toBeNull();
  });

  it('pairs nothing when two items fit equally well', () => {
    const { items } = merge(
      [item('Submit part one as a PDF.')],
      [item('Submit part two as a PDF.'), item('Submit part three as a PDF.')],
    );
    expect(items.map(({ change }) => change?.kind)).toEqual(['missing', 'new', 'new']);
  });

  it('asks once about an item the page dropped, and withdraws it if the item returns', () => {
    const [missing] = merge([item('Include a map.')], [item('Upload one PDF file.')]).items;
    const reviewed = { ...missing!, change: { ...missing!.change!, reviewed: true } };
    const again = merge([reviewed], [item('Upload one PDF file.')], true, LATER);
    expect(again.items[0]).toEqual(reviewed);
    expect(again.missing).toBe(0);
    expect(merge([reviewed], [item('Include a map.')]).items[0]!.change).toBeNull();
  });

  it('does not call an item missing when the reading was cut short', () => {
    const old = item('Include a map.');
    expect(merge([old], [item('Upload one PDF file.')], false).items[0]).toEqual(old);
  });

  it('never touches an item the student added, even one the page also states', () => {
    const own = item('Upload one PDF file.', { manual: true, done: true });
    const { items } = merge([own], [item('Upload one PDF file.')]);
    expect(items[0]).toEqual(own);
    expect(items).toHaveLength(2);
  });
});

describe('finding the checklist to update', () => {
  const list = (id: string, taskId: string | null, url = URL, updatedAt = NOW): Checklist => ({
    id, courseId: 'c', taskId, title: 'Synthetic', createdAt: NOW, updatedAt,
    items: [item('Include a map.', { provenance: { ...item('x').provenance, sourceUrl: url } })],
  });
  const samePage = () => false;

  it('takes the newest for the same page', () => {
    expect(findChecklist([list('a', null), list('b', null, URL, LATER)], { url: URL, taskId: 't', samePage })?.id).toBe('b');
  });

  it('refuses another task or another page', () => {
    const lists = [list('a', 'other'), list('b', 't', 'https://lms.example/assignment/2')];
    expect(findChecklist(lists, { url: URL, taskId: 't', samePage })).toBeNull();
  });
});
