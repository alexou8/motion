import { d2lAdapter } from './d2l';
import { assessOpenPage } from './frames';
import type { LearningPlatformAdapter } from './types';
import type { AssessmentAssessment } from '../policy/assessment';

export const adapters: readonly LearningPlatformAdapter[] = [d2lAdapter];

function displayHostPattern(pattern: RegExp): string {
  const subdomainPattern = pattern.source.match(/^\(\^\|\\\.\)(.+)\$$/);
  if (subdomainPattern?.[1]) return `*.${subdomainPattern[1].replace(/\\\./g, '.')}`;
  const exactPattern = pattern.source.match(/^\^(.+)\$$/);
  if (exactPattern?.[1]) return exactPattern[1].replace(/\\\./g, '.');
  return pattern.source;
}

export const supportedHosts: readonly string[] = Array.from(
  new Set(adapters.flatMap((adapter) => adapter.hostPatterns.map(displayHostPattern))),
);

export function resolveAdapter(url: string): LearningPlatformAdapter | null {
  return adapters.find((adapter) => adapter.matchesHost(url)) ?? null;
}

/**
 * Whether Motion must stand back from the page in front of the student. The
 * only place this is decided for a live page, whether to read it or act on it.
 */
export function assessPage(document: Document, url: string): AssessmentAssessment {
  const adapter = resolveAdapter(url);
  const detection = adapter?.detectPage({
    url, document, now: new Date(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  return assessOpenPage({
    document, url, pageType: detection?.pageType ?? 'unsupported',
    classify: (address) => resolveAdapter(address)?.classifyUrl(address) ?? null,
  });
}

/** Whether both URLs name the same course page. Unsupported pages never match. */
export function samePage(a: string, b: string): boolean {
  const adapter = resolveAdapter(a);
  const identity = adapter?.pageIdentity(a) ?? null;
  return identity !== null && adapter === resolveAdapter(b) && adapter?.pageIdentity(b) === identity;
}

/** Whether one address names a different item than the other, such as another assignment. */
export function namesAnotherItem(a: string, b: string): boolean {
  const theirs = resolveAdapter(b)?.itemIds(b);
  const ours = resolveAdapter(a)?.itemIds(a);
  return [...(ours ?? [])].some(([name, ids]) => {
    const other = theirs?.get(name);
    return other !== undefined && new Set([...ids, ...other]).size > 1;
  });
}

export function adapterById(id: string): LearningPlatformAdapter | null {
  return adapters.find((adapter) => adapter.id === id) ?? null;
}

export function getSupportedHosts(): readonly string[] {
  return supportedHosts;
}
