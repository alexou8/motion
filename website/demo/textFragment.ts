/**
 * Emulates Chrome's scroll-to-text-fragment (`#:~:text=start,end`) for the
 * simulated tab, because a frame cannot navigate to the synthetic host.
 */
export interface QuotedText {
  start: string;
  end: string | null;
}

export function parseTextFragment(url: string): QuotedText | null {
  const directive = /#.*?:~:text=([^&]+)/.exec(url)?.[1];
  if (!directive) return null;
  const [start, end] = directive.split(',').map(decodeURIComponent);
  return start ? { start, end: end ?? null } : null;
}

const BLOCK = 'li, td, th, p, h1, h2, h3, h4, legend, label';

/** Finds the quoted text on the page as a DOM range, ignoring case and spacing. */
export function findQuotedText(root: Element, { start, end }: QuotedText): Range | null {
  let text = '';
  const positions: { node: Text; offset: number }[] = [];
  let block: Element | null = null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const parent = node.parentElement?.closest(BLOCK) ?? null;
    // Text in two blocks reads as separate words.
    if (parent !== block && text !== '' && !text.endsWith(' ')) {
      text += ' ';
      positions.push({ node, offset: 0 });
    }
    block = parent;
    for (let offset = 0; offset < node.data.length; offset += 1) {
      const character = node.data[offset]!;
      const isSpace = /\s/.test(character);
      if (isSpace && (text === '' || text.endsWith(' '))) continue;
      text += isSpace ? ' ' : character;
      positions.push({ node, offset });
    }
  }
  const page = text.toLowerCase();
  const wanted = (value: string) => value.replace(/\s+/g, ' ').trim().toLowerCase();
  const from = page.indexOf(wanted(start));
  if (from < 0) return null;
  let last = from + wanted(start).length;
  if (end !== null) {
    const tail = page.indexOf(wanted(end), last);
    if (tail < 0) return null;
    last = tail + wanted(end).length;
  }
  const first = positions[from]!;
  const final = positions[last - 1]!;
  const range = document.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(final.node, final.offset + 1);
  return range;
}
