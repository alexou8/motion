import { useMemo } from 'react';
import { sourceQuoteUrl } from '../../core/view/sourceQuote';
import { cn } from './cn';

export interface SourceLinkProps {
  href: string;
  pageTitle: string;
  /** The sentence this fact came from; the browser highlights it on the page. */
  quote?: string;
  className?: string;
}

/**
 * Names the page a fact came from. The destination host is announced to
 * assistive technology and shown on hover rather than printed as a raw URL.
 */
export function SourceLink({ href, pageTitle, quote, className }: SourceLinkProps) {
  const source = useMemo(() => {
    try {
      const url = new URL(href);
      if (url.protocol !== 'https:') return null;
      return { href: sourceQuoteUrl(url.toString(), quote), host: url.host, page: url.toString() };
    } catch {
      return null;
    }
  }, [href, quote]);

  if (!source) return null;

  return (
    <a
      className={cn(
        'inline-flex min-h-6 max-w-full items-center gap-x-1 text-xs text-signal underline underline-offset-2 focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
        className,
      )}
      href={source.href}
      target="_blank"
      rel="noreferrer"
      title={source.page}
    >
      <span className="min-w-0 truncate">{pageTitle || 'Source page'}</span>
      <span className="sr-only"> on {source.host}, opens in a new tab</span>
      <svg
        aria-hidden="true"
        viewBox="0 0 12 12"
        className="size-2.5 shrink-0"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
      >
        <path d="M4.5 2.5h-2v7h7v-2M6.5 2h3.5v3.5M10 2 5.5 6.5" />
      </svg>
    </a>
  );
}
