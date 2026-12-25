/**
 * The query parameters Brightspace uses to say which course or item a page is.
 *
 * One table, used by page identity, stored addresses and task ids alike. When
 * these kept separate lists, two assignments told apart by `folderId` counted
 * as the same page.
 */
const ALIASES: Readonly<Record<string, readonly string[]>> = {
  ou: ['ou', 'orgUnitId'],
  db: ['db', 'folderId'],
  qi: ['qi', 'quizId'],
  topicId: ['topicId', 'tid', 'topic'],
  forumId: ['forumId', 'fid', 'forum'],
};

export type D2lIdentifier = 'ou' | 'db' | 'qi' | 'topicId' | 'forumId';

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

/** Every identifier an address states in its query. */
export function identifiersIn(url: URL): Map<D2lIdentifier, string> {
  const found = new Map<D2lIdentifier, string>();
  for (const [key, raw] of url.searchParams) {
    const name = identifierOf(key);
    const value = raw.trim();
    if (name && value && !found.has(name)) found.set(name, value);
  }
  return found;
}
