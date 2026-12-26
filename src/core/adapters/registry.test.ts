import { describe, expect, it } from 'vitest';
import { getSupportedHosts, resolveAdapter, samePage, supportedHosts } from './registry';

describe('adapter registry', () => {
  it('resolves D2L hosts and rejects unrelated hosts', () => {
    expect(resolveAdapter('https://school.brightspace.com/d2l/home')?.id).toBe('d2l');
    expect(resolveAdapter('https://lms.example.edu/course')).toBeNull();
  });

  it.each([
    ['folderId', '/d2l/lms/dropbox/user/folder_submit_files.d2l'],
    ['db', '/d2l/lms/dropbox/user/folder_submit_files.d2l'],
    ['quizId', '/d2l/lms/quizzing/user/quiz_summary.d2l'],
    ['qi', '/d2l/lms/quizzing/user/quiz_summary.d2l'],
    ['fid', '/d2l/lms/discussions/list.d2l'],
    ['tid', '/d2l/lms/discussions/messageLists/frame.d2l'],
  ])('tells pages apart by %s', (param, path) => {
    const page = (id: number, extra = '') => `https://school.brightspace.com${path}?ou=363&${param}=${id}${extra}`;
    expect(samePage(page(11), page(12))).toBe(false);
    expect(samePage(page(11), page(11, '&isprv=0'))).toBe(true);
  });

  it('knows one assignment under either spelling of its id', () => {
    const page = 'https://school.brightspace.com/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=363';
    expect(samePage(`${page}&db=11`, `${page}&folderId=11`)).toBe(true);
    expect(samePage(`${page}&db=11`, `${page}&folderId=12`)).toBe(false);
  });

  it('exposes supported hosts for permissions UI', () => {
    expect(getSupportedHosts()).toEqual(supportedHosts);
    expect(supportedHosts).toEqual(['*.brightspace.com', '*.desire2learn.com', 'mylearningspace.wlu.ca']);
  });
});

