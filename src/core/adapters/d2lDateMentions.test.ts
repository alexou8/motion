import { describe, expect, it } from 'vitest';
import { d2lAdapter } from './d2l';

/** Synthetic pages in the shapes Brightspace uses. */
const NOW = new Date('2026-10-01T16:00:00.000Z');
const ORIGIN = 'https://school.brightspace.com';
const TOPIC = `${ORIGIN}/d2l/le/content/363/viewContent/9/View`;
const NEWS = `${ORIGIN}/d2l/lms/news/main.d2l?ou=363`;

function mentions(body: string, url = TOPIC, prepare?: (document: Document) => void) {
  const document = new DOMParser().parseFromString(`<title>Synthetic page</title><body>${body}</body>`, 'text/html');
  prepare?.(document);
  return d2lAdapter.extractDateMentions({ url, document, now: NOW, timeZone: 'America/Toronto' });
}

describe('course text with dates', () => {
  it('reads a syllabus table with its own column names, leaving out weights', () => {
    const found = mentions(`<main><table>
      <tr><th>Week</th><th>Assessment</th><th>Weight</th><th>Due date</th></tr>
      <tr><td>5</td><td>Lab 3</td><td>10%</td><td>October 14, 2026</td></tr>
      <tr><td>6</td><td>Lab 4</td><td>10%</td><td>To be announced</td></tr>
    </table></main>`);
    expect(found.map((entry) => entry.text)).toEqual(['Lab 3 | Due: October 14, 2026']);
    expect(found[0]).toMatchObject({ courseId: 'd2l:363', provenance: { pageType: 'content-topic', sourceUrl: TOPIC } });
  });

  it('keeps an announcement with its heading and links', () => {
    const [found] = mentions(`<main><article><h2>Lab 3 extended</h2>
      <p>Submit <a href="/d2l/lms/dropbox/user/folder_submit_files.d2l?db=101&ou=363">Lab 3</a> by October 21, 2026.</p></article></main>`, NEWS);
    expect(found).toMatchObject({
      heading: 'Lab 3 extended', text: 'Submit Lab 3 by October 21, 2026.', links: [{ taskId: 'd2l:363:assignment:101', label: 'Lab 3' }],
      provenance: { pageType: 'announcements', sourceUrl: NEWS },
    });
  });

  it('ignores a link into another course', () => {
    const [found] = mentions('<p>See <a href="/d2l/lms/dropbox/user/folder_submit_files.d2l?db=101&ou=999">Lab 3</a>, due October 21, 2026.</p>', NEWS);
    expect(found?.links).toEqual([]);
  });

  it('knows which assignment a page belongs to', () => {
    const [found] = mentions('<main><p>Due October 21, 2026.</p></main>', `${ORIGIN}/d2l/lms/dropbox/user/folder_submit_files.d2l?db=101&ou=363`);
    expect(found?.ownTaskId).toBe('d2l:363:assignment:101');
  });

  it('leaves out navigation, hidden text and Brightspace\u2019s own date fields', () => {
    expect(mentions(`
      <nav><p>Due October 1, 2026</p></nav>
      <p hidden>Due October 2, 2026</p>
      <ul><li class="d2l-datalist-item">Lab 3 <span class="d2l-dates-text">Due on October 3, 2026</span></li></ul>
      <div><p>Due October 4, 2026</p></div>`).map((entry) => entry.text)).toEqual(['Due October 4, 2026']);
  });

  it('separates lines, so one item does not take the next one\u2019s date', () => {
    expect(mentions('<p>Lab 3 due October 14, 2026<br>Lab 4 due October 28, 2026</p>').map((entry) => entry.text))
      .toEqual(['Lab 3 due October 14, 2026', 'Lab 4 due October 28, 2026']);
  });

  it('reads web components and a syllabus shown inside the page', () => {
    const [shadow] = mentions('<main><d2l-html-block></d2l-html-block></main>', TOPIC, (document) => {
      document.querySelector('d2l-html-block')!.attachShadow({ mode: 'open' }).innerHTML = '<p>Lab 3 due October 14, 2026</p>';
    });
    expect(shadow?.text).toBe('Lab 3 due October 14, 2026');
    const [framed] = mentions('<main><iframe></iframe></main>', TOPIC, (document) => {
      const inner = new DOMParser().parseFromString('<p>Lab 4 due October 28, 2026</p>', 'text/html');
      Object.defineProperty(document.querySelector('iframe'), 'contentDocument', { value: inner });
    });
    expect(framed?.text).toBe('Lab 4 due October 28, 2026');
  });

  it.each<[string, string, (inner: Document) => void]>([
    ['the address of an attempt', `${ORIGIN}/d2l/lms/quizzing/user/attempt/201?ou=363`, () => undefined],
    ['the text of a timed attempt', `${ORIGIN}/tools/practice`, (inner) => { inner.body.append('Time remaining: 10:00'); }],
    ['an editor holding the student\u2019s own words', `${ORIGIN}/d2l/editor`, (inner) => { inner.body.setAttribute('contenteditable', 'true'); }],
  ])('reads nothing from a frame with %s', (_what, url, change) => {
    const found = mentions('<main><p>Lab 3 due October 14, 2026</p><iframe></iframe></main>', TOPIC, (document) => {
      const inner = new DOMParser().parseFromString('<p>Lab 4 due October 28, 2026</p>', 'text/html');
      Object.defineProperty(inner, 'URL', { value: url });
      change(inner);
      Object.defineProperty(document.querySelector('iframe'), 'contentDocument', { value: inner });
    });
    expect(found.map((entry) => entry.text)).toEqual(['Lab 3 due October 14, 2026']);
  });

  it('does not take what the student is writing for something the course said', () => {
    expect(mentions('<div contenteditable="true"><p>Lab 3 due October 14, 2026</p></div>')).toEqual([]);
  });

  it.each([
    ['a line', '<p>Lab 3 due October 14, 2026 <span contenteditable="true">or October 20, 2026</span></p>', 'Lab 3 due October 14, 2026'],
    ['a line with breaks', '<p>Lab 3 due October 14, 2026<br><span contenteditable>Mine: October 20, 2026</span></p>', 'Lab 3 due October 14, 2026'],
    ['a plain-text box', '<p>Lab 3 due October 14, 2026 <span contenteditable="plaintext-only">October 20, 2026</span></p>', 'Lab 3 due October 14, 2026'],
    ['a text field', '<p>Lab 3 due October 14, 2026 <textarea>October 20, 2026</textarea></p>', 'Lab 3 due October 14, 2026'],
    ['a table row', '<table><tr><th>Item</th><th>Due</th></tr><tr><td>Lab 3 <span contenteditable="TRUE">by October 20, 2026</span></td><td>October 14, 2026</td></tr></table>', 'Lab 3 | Due: October 14, 2026'],
  ])('leaves the student\u2019s own words out of %s', (_what, html, text) => {
    expect(mentions(html).map((entry) => entry.text)).toEqual([text]);
  });

  it('reads nothing from a component or a frame that sits inside an editor', () => {
    expect(mentions('<div contenteditable="plaintext-only"><x-note></x-note></div>', TOPIC, (document) => {
      document.querySelector('x-note')!.attachShadow({ mode: 'open' }).innerHTML = '<p>Lab 3 due October 14, 2026</p>';
    })).toEqual([]);
    expect(mentions('<div contenteditable="true"><iframe></iframe></div>', TOPIC, (document) => {
      const inner = new DOMParser().parseFromString('<p>Lab 4 due October 28, 2026</p>', 'text/html');
      const frame = document.querySelector('iframe')!;
      Object.defineProperty(inner, 'defaultView', { value: { frameElement: frame, getComputedStyle: window.getComputedStyle.bind(window) } });
      Object.defineProperty(frame, 'contentDocument', { value: inner });
    })).toEqual([]);
  });

  it.each([
    ['a discussion, where other students write', `${ORIGIN}/d2l/le/363/discussions/topics/8/View`],
    ['a quiz attempt', `${ORIGIN}/d2l/lms/quizzing/user/attempt/201?ou=363`],
    ['the grades page', `${ORIGIN}/d2l/lms/grades/my_grades/main.d2l?ou=363`],
  ])('reads nothing from %s', (_what, url) => {
    expect(mentions('<main><p>Lab 3 due October 14, 2026</p></main>', url)).toEqual([]);
  });

  it('is bounded and drops a line too long to keep whole', () => {
    const many = Array.from({ length: 300 }, (_, index) => `<p>Item ${index} due October 14, 2026</p>`).join('');
    expect(mentions(many)).toHaveLength(100);
    expect(mentions(`<p>${'word '.repeat(200)} due October 14, 2026</p>`)).toEqual([]);
  });
});
