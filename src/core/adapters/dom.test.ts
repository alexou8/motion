import { describe, expect, it } from 'vitest';
import { d2lAdapter } from './d2l';
import { canonicalUrl, readablePageText } from './dom';

const LMS = 'https://school.brightspace.com';

describe('canonicalUrl', () => {
  it('keeps the numeric ids that say which course and item a page is', () => {
    expect(canonicalUrl(`${LMS}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=101&db=11`)).toBe(
      `${LMS}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=101&db=11`,
    );
  });

  it.each(['folderId=11', 'quizId=11', 'tid=11', 'fid=11'])('keeps %s, which names the item just as well', (id) => {
    expect(canonicalUrl(`${LMS}/d2l/lms/page.d2l?ou=101&${id}`)).toBe(`${LMS}/d2l/lms/page.d2l?ou=101&${id}`);
  });

  it('drops session, tracking and view parameters, and the fragment', () => {
    expect(
      canonicalUrl(`${LMS}/d2l/lms/dropbox/user/folders_list.d2l?ou=101&isprv=0&d2l_token=secret&motion_op=x#row`),
    ).toBe(`${LMS}/d2l/lms/dropbox/user/folders_list.d2l?ou=101`);
  });

  it('drops an identity parameter that is not a plain id', () => {
    expect(canonicalUrl(`${LMS}/d2l/lms/dropbox/user/folders_list.d2l?ou=student%40example.com`)).toBe(
      `${LMS}/d2l/lms/dropbox/user/folders_list.d2l`,
    );
  });

  it('drops an id the path already states', () => {
    expect(canonicalUrl(`${LMS}/d2l/le/content/101/home?ou=101`)).toBe(`${LMS}/d2l/le/content/101/home`);
  });

  it('returns an unparseable value unchanged', () => {
    expect(canonicalUrl('not a url')).toBe('not a url');
  });
});

describe('readablePageText', () => {
  const DRAFT = 'My private draft';
  const page = (html: string) => new DOMParser().parseFromString(html, 'text/html');

  it.each([
    ['the only thing on the page is an editor', `<main><div contenteditable="true">${DRAFT}</div></main>`],
    ['the only thing on the page is a text box', `<main><textarea>${DRAFT}</textarea></main>`],
    ['the main region is the editor', `<main contenteditable="true"><p>${DRAFT}</p></main>`],
    ['the main region is inside an editor', `<div contenteditable="plaintext-only"><main><p>${DRAFT}</p></main></div>`],
    ['the body is the editor', `<body contenteditable=""><p>${DRAFT}</p></body>`],
  ])('returns nothing when %s', (_what, html) => {
    expect(readablePageText(page(html)).text).toBe('');
  });

  it('returns nothing from a document that is one editor', () => {
    const document = page(`<main><p>${DRAFT}</p></main>`);
    Object.defineProperty(document, 'designMode', { value: 'on' });
    expect(readablePageText(document).text).toBe('');
  });

  it('still reads course text drawn by a component, without the draft beside it', () => {
    const document = page('<main><d2l-html-block></d2l-html-block></main>');
    document.querySelector('d2l-html-block')!.attachShadow({ mode: 'open' }).innerHTML =
      `<p>Compare two sources.</p><div contenteditable="true">${DRAFT}</div><textarea>${DRAFT}</textarea>`;
    expect(readablePageText(document).text).toBe('Compare two sources.');
  });

  it('keeps the draft out of everything read from a page', () => {
    const url = `${LMS}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=101&db=11`;
    const document = page(`<main><h1>Report</h1><p>Compare two sources. <span contenteditable="true">${DRAFT}</span></p>
      <table><tr><td><textarea>${DRAFT}</textarea></td></tr></table>
      <div contenteditable="true"><h2>${DRAFT}</h2><p>${DRAFT}</p><ul><li>${DRAFT}</li></ul><a href="/d2l/home/101">${DRAFT}</a></div></main>`);
    const content = d2lAdapter.extractPageContent({ url, document, now: new Date('2026-09-01T12:00:00.000Z'), timeZone: 'America/Toronto' });
    expect(content.text).toContain('Compare two sources.');
    expect(content.headings).toEqual(['Report']);
    expect(content.instructionBlocks.map(({ text }) => text)).toEqual(['Report', 'Compare two sources.']);
    expect(JSON.stringify(content)).not.toContain(DRAFT);
  });
});
