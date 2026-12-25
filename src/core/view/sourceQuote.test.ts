import { describe, expect, it } from 'vitest';
import { sourceQuoteUrl } from './sourceQuote';

const PAGE = 'https://lms.example.test/course/1/assignment';

describe('sourceQuoteUrl', () => {
  it('leaves the URL alone when there is nothing to quote', () => {
    expect(sourceQuoteUrl(PAGE, undefined)).toBe(PAGE);
    expect(sourceQuoteUrl(PAGE, '  \n ')).toBe(PAGE);
  });

  it('escapes the characters that separate text directive parts', () => {
    expect(sourceQuoteUrl(PAGE, 'Use APA-style, & cite')).toBe(
      `${PAGE}#:~:text=Use%20APA%2Dstyle%2C%20%26%20cite`,
    );
  });

  it('collapses the whitespace a page used for layout', () => {
    expect(sourceQuoteUrl(PAGE, ' Due\n   Friday ')).toBe(`${PAGE}#:~:text=Due%20Friday`);
  });

  it('keeps an existing fragment', () => {
    expect(sourceQuoteUrl(`${PAGE}#rubric`, 'Cite')).toBe(`${PAGE}#rubric:~:text=Cite`);
  });

  it('matches a long passage by its first and last words', () => {
    const words = Array.from({ length: 60 }, (_, index) => `word${index}`);
    expect(sourceQuoteUrl(PAGE, words.join(' '))).toBe(
      `${PAGE}#:~:text=${words.slice(0, 6).join('%20')},${words.slice(-6).join('%20')}`,
    );
  });
});
