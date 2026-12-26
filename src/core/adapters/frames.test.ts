import { describe, expect, it } from 'vitest';
import { assessPage } from './registry';

// Synthetic pages throughout.
const LMS = 'https://school.brightspace.com';
const HOME = `${LMS}/d2l/home/363`;
const ATTEMPT = `${LMS}/d2l/lms/quizzing/user/attempt/201?ou=363`;

function page(html = '<h1>Synthetic course</h1>', url = HOME): Document {
  const document = new DOMParser().parseFromString(html, 'text/html');
  Object.defineProperty(document, 'URL', { value: url });
  return document;
}

/** Shows `inner` in a frame of `outer`. Without it the frame belongs to another site. */
function embed(outer: Document, inner: Document | null, attributes: Record<string, string> = {}): HTMLIFrameElement {
  const frame = outer.createElement('iframe');
  for (const [name, value] of Object.entries(attributes)) frame.setAttribute(name, value);
  outer.body.append(frame);
  Object.defineProperty(frame, 'contentDocument', { value: inner });
  return frame;
}

const restricted = (document: Document) => assessPage(document, HOME).restricted;

describe('frames whose content came with the page', () => {
  const attempt = '<p>Time remaining: 10:00</p><p>Question 3 of 10</p>';

  it.each([
    ['srcdoc', 'about:srcdoc', { srcdoc: attempt }],
    ['srcdoc beside a listing address, which the browser ignores', 'about:srcdoc', { srcdoc: attempt, src: `${LMS}/d2l/home/363` }],
    ['a blank frame a script wrote into', 'about:blank', {}],
    ['a blank frame that names itself', 'about:blank', { src: 'about:blank' }],
    ['a frame that has not reached its listing address', 'about:blank', { src: `${LMS}/d2l/home/363` }],
  ])('does not borrow the listing around it for %s', (_what, url, attributes) => {
    const outer = page();
    embed(outer, page(attempt, url), attributes);
    expect(restricted(outer)).toBe(true);
  });

  it('reads a sandboxed inline frame from its markup, which is all there is to read', () => {
    const outer = page();
    embed(outer, null, { sandbox: '', srcdoc: '<p>Welcome to the course.</p>' });
    expect(restricted(outer)).toBe(false);
    embed(outer, null, { sandbox: '', srcdoc: attempt });
    expect(restricted(outer)).toBe(true);
  });

  it.each([
    ['an attempt\u2019s address', '<p>Reading</p><iframe src="/d2l/lms/quizzing/user/attempt/201?ou=363"></iframe>'],
    ['an address its own base completes', `<base href="${LMS}/d2l/lms/quizzing/user/"><p>Reading</p><iframe src="attempt/201?ou=363"></iframe>`],
    ['an attempt written into it', `<p>Reading</p><iframe srcdoc="${attempt}"></iframe>`],
    ['an attempt two frames further in', `<iframe srcdoc="<iframe srcdoc='${attempt}'></iframe>"></iframe>`],
  ])('looks inside a sandboxed inline frame for %s', (_what, srcdoc) => {
    const outer = page();
    embed(outer, null, { sandbox: '', srcdoc: '<p>Reading</p><iframe src="https://media.example/video/1"></iframe>' });
    expect(restricted(outer)).toBe(false);
    embed(outer, null, { sandbox: '', srcdoc });
    expect(restricted(outer)).toBe(true);
  });

  it('restricts a page whose inline markup holds more frames than are checked', () => {
    const outer = page();
    embed(outer, null, { sandbox: '', srcdoc: '<iframe src="https://media.example/video/1"></iframe>'.repeat(250) });
    expect(restricted(outer)).toBe(true);
  });

  it('still judges a frame by the address it was sent to', () => {
    const outer = page();
    embed(outer, page('', 'about:blank'), { src: ATTEMPT });
    expect(restricted(outer)).toBe(true);
  });

  it('resolves an address inside an inline frame against the page around it', () => {
    const outer = page();
    const inline = page('<p>Reading</p>', 'about:srcdoc');
    embed(outer, inline, { srcdoc: '<p>Reading</p>' });
    embed(inline, null, { src: '/d2l/lms/quizzing/user/attempt/201?ou=363' });
    expect(restricted(outer)).toBe(true);
  });

  it('leaves an ordinary inline frame and a real listing frame alone', () => {
    const outer = page();
    embed(outer, page('<p>Welcome to the course.</p>', 'about:srcdoc'), { srcdoc: '<p>Welcome</p>' });
    embed(outer, page('<p>Test 1 - Requires Respondus LockDown Browser</p>', `${LMS}/d2l/lms/quizzing/user/quizzes_list.d2l?ou=363`));
    expect(restricted(outer)).toBe(false);
  });
});

describe('pages with many frames', () => {
  const nest = (outer: Document, depth: number): Document => {
    let inmost = outer;
    for (let level = 0; level < depth; level += 1) {
      const inner = page('<p>Reading</p>', `${LMS}/tools/reading`);
      embed(inmost, inner);
      inmost = inner;
    }
    return inmost;
  };

  it('finds an attempt after twenty ordinary frames', () => {
    const outer = page();
    for (let index = 0; index < 20; index += 1) embed(outer, null, { src: `https://media.example/video/${index}` });
    embed(outer, null, { src: ATTEMPT });
    expect(restricted(outer)).toBe(true);
  });

  it('finds an attempt four frames deep', () => {
    const outer = page();
    embed(nest(outer, 4), null, { src: ATTEMPT });
    expect(restricted(outer)).toBe(true);
  });

  it('reads a page of ordinary embeds as an ordinary page', () => {
    const outer = page();
    for (let index = 0; index < 60; index += 1) embed(outer, null, { src: `https://media.example/video/${index}` });
    for (let index = 0; index < 20; index += 1) embed(outer, page('<p>Reading</p>', `${LMS}/tools/reading-${index}`));
    nest(outer, 5);
    expect(restricted(outer)).toBe(false);
  });

  it.each([
    ['more frames than it looks at', (outer: Document) => { for (let index = 0; index < 400; index += 1) embed(outer, null, { src: `https://media.example/video/${index}` }); }],
    ['more frames in total, however they are spread', (outer: Document) => {
      for (let index = 0; index < 20; index += 1) {
        const inner = page('<p>Reading</p>', `${LMS}/tools/reading-${index}`);
        embed(outer, inner);
        for (let nested = 0; nested < 20; nested += 1) embed(inner, null, { src: `https://media.example/video/${nested}` });
      }
    }],
    ['frames nested deeper than it looks', (outer: Document) => { nest(outer, 12); }],
  ])('stands back, and says why, from %s', (_what, build) => {
    const outer = page();
    build(outer);
    expect(assessPage(outer, HOME)).toMatchObject({ restricted: true, reason: expect.stringMatching(/more embedded content than Motion can check/) });
  });
});
