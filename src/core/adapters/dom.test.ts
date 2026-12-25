import { describe, expect, it } from 'vitest';
import { canonicalUrl } from './dom';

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
