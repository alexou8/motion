/**
 * How a Brightspace address says which course or item it is: in the query for
 * assignments and quizzes, in the path for discussions and content.
 *
 * One definition, used by page identity, stored addresses, task ids and the
 * check that a form sends to the item it is on. When these kept separate lists,
 * two assignments told apart by `folderId` counted as the same page, and two
 * discussion topics told apart by their path as the same item.
 */
const ALIASES: Readonly<Record<string, readonly string[]>> = {
  ou: ['ou', 'orgUnitId'],
  db: ['db', 'folderId'],
  qi: ['qi', 'quizId'],
  topicId: ['topicId', 'tid', 'topic'],
  forumId: ['forumId', 'fid', 'forum'],
  threadId: ['threadId'],
};

const PATHS: readonly (readonly [D2lIdentifier, RegExp])[] = [
  ['ou', /\/d2l\/(?:home|le\/content|le\/lessons|le\/calendar|le)\/(\d+)(?:\/|$)/i],
  ['topicId', /\/(?:discussions\/topics|viewContent|navigateContent|lessons\/\d+\/topics)\/(\d+)(?:\/|$)/i],
  ['forumId', /\/discussions\/forums\/(\d+)(?:\/|$)/i],
  ['threadId', /\/discussions\/threads\/(\d+)(?:\/|$)/i],
];

export type D2lIdentifier = 'ou' | 'db' | 'qi' | 'topicId' | 'forumId' | 'threadId';

const CANONICAL = new Map(
  Object.entries(ALIASES).flatMap(([name, aliases]) => aliases.map((alias) => [alias.toLowerCase(), name as D2lIdentifier] as const)),
);

/** The identifier a query parameter states, whatever its spelling, or null. */
export function identifierOf(param: string): D2lIdentifier | null {
  return CANONICAL.get(param.toLowerCase()) ?? null;
}

export function aliasesOf(name: D2lIdentifier): readonly string[] {
  return ALIASES[name]!;
}

/** The identifiers an address states in its path. */
export function pathIdentifiers(pathname: string): Map<D2lIdentifier, string> {
  return new Map(PATHS.flatMap(([name, pattern]) => {
    const id = pathname.match(pattern)?.[1];
    return id ? [[name, id] as const] : [];
  }));
}

/** Whether a query identifier only repeats what the path already says. */
export function repeatsPath(url: URL, name: D2lIdentifier, value: string): boolean {
  const stated = pathIdentifiers(url.pathname);
  if (stated.has(name)) return stated.get(name) === value;
  // An unfamiliar route: the number may be this id, unless it is known to be another.
  return url.pathname.split('/').includes(value) && ![...stated.values()].includes(value);
}

/**
 * Every identifier an address states, wherever it states it. An address that
 * gives one name two values keeps both, so it matches neither.
 */
export function identifiersIn(url: URL): Map<D2lIdentifier, ReadonlySet<string>> {
  const found = new Map<D2lIdentifier, Set<string>>();
  const add = (name: D2lIdentifier, value: string) => found.set(name, (found.get(name) ?? new Set()).add(value));
  for (const [name, value] of pathIdentifiers(url.pathname)) add(name, value);
  for (const [key, raw] of url.searchParams) {
    const name = identifierOf(key);
    const value = raw.trim();
    if (name && value) add(name, value);
  }
  return found;
}
