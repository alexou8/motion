/** Longest quote sent whole. Past this, only its first and last words are used. */
const MAX_WHOLE_QUOTE = 160;
const EDGE_WORDS = 6;

/** `-`, `,` and `&` separate the parts of a text directive, so they are always escaped. */
function encodeDirective(text: string): string {
  return encodeURIComponent(text).replace(/-/g, '%2D');
}

/**
 * Points a source URL at the sentence a fact came from.
 *
 * Uses a standard text fragment (`#:~:text=`), so the browser scrolls to and
 * highlights the quote itself. Motion needs no extra permission or page script
 * for it, and the page is never told what was looked up. When the wording has
 * changed since Motion read it, the link still opens the page, unhighlighted.
 */
export function sourceQuoteUrl(href: string, quote: string | undefined): string {
  const text = quote?.replace(/\s+/g, ' ').trim();
  if (!text) return href;
  const words = text.split(' ');
  const directive =
    text.length <= MAX_WHOLE_QUOTE || words.length <= EDGE_WORDS * 2
      ? encodeDirective(text)
      : `${encodeDirective(words.slice(0, EDGE_WORDS).join(' '))},${encodeDirective(words.slice(-EDGE_WORDS).join(' '))}`;
  return `${href}${href.includes('#') ? '' : '#'}:~:text=${directive}`;
}
