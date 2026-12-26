import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { d2lAdapter } from './d2l';

/** Synthetic rows only: every title, id, date and grade here is invented. */
const URL_LIST = 'https://school.brightspace.com/d2l/lms/dropbox/user/folders_list.d2l?ou=363';
const row = (cells: string) =>
  `<main><table class="d2l-table"><tbody><tr class="d2l-datalist-item">
    <td><a href="/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=363&amp;db=101">Synthetic Essay</a>
    <span class="d2l-dates-text">Due on Oct 14, 2025 11:59 PM</span></td>${cells}</tr></tbody></table></main>`;

function read(cells: string) {
  const [task] = d2lAdapter.extractTasks({
    url: URL_LIST,
    document: new DOMParser().parseFromString(row(cells), 'text/html'),
    now: new Date('2025-10-01T12:00:00.000Z'),
    timeZone: 'America/Toronto',
  });
  return task!;
}

describe('D2L completion wording', () => {
  it.each([
    'Not submitted',
    'Not Submitted',
    'Not yet submitted',
    'Unsubmitted',
    '0 Submissions',
    '0 submissions, 0 files',
    'No submissions',
    'No submission yet',
    'Not graded',
    'Not yet graded',
    'Ungraded',
    'Unevaluated',
    'Not completed',
    'Not evaluated',
    'Submitted: No',
    'Submitted: 0',
    'Must be submitted online',
    'To be submitted',
    'Will be graded in class',
    'Graded out of 10',
    'Graded assignment',
    'Your work has not been submitted',
    'Nothing has been submitted or graded',
  ])('never reads "%s" as complete', (wording) => {
    for (const markup of [
      `<td>${wording}</td>`,
      `<td><strong>${wording.split(' ')[0]}</strong> ${wording.split(' ').slice(1).join(' ')}</td>`,
      `<td>Worth 10% — ${wording}</td>`,
    ]) {
      const { status } = read(markup);
      expect(['submitted', 'graded'], markup).not.toContain(status);
    }
  });

  it.each([
    ['<td>Submitted</td>', 'submitted'],
    ['<td>Worth 10% — Submitted</td>', 'submitted'],
    ['<td>Submitted on Oct 3, 2025 4:12 PM</td>', 'submitted'],
    ['<td>Status: Submitted</td>', 'submitted'],
    ['<td>Graded</td>', 'graded'],
    ['<td>Completed</td>', 'graded'],
    ['<td>Submitted</td><td>Not graded</td>', 'submitted'],
  ])('reads %s as %s and keeps the wording as evidence', (cells, status) => {
    const task = read(cells);
    expect(task.status).toBe(status);
    expect(task.statusEvidence?.[0]).toMatchObject({ claim: status, source: 'lms-page' });
    expect(task.statusEvidence?.[0]?.raw).toMatch(/submitted|graded|completed/i);
    expect(task.statusEvidence?.[0]?.observedAt).toBe('2025-10-01T12:00:00.000Z');
  });

  it('reads the submission-history link as its own signal', () => {
    const history = (label: string) =>
      `<td><a href="/d2l/lms/dropbox/user/folders_history.d2l?db=101&amp;ou=363">${label}</a></td>`;
    expect(read(history('1 Submission, 1 File')).status).toBe('submitted');
    expect(read(history('0 Submissions, 0 Files')).statusEvidence?.[0]?.claim).toBe('not-submitted');
  });

  it('prefers the safe reading when a row contradicts itself', () => {
    expect(read('<td>Not submitted</td><td>Graded</td>').status).toBe('todo');
  });

  it('keeps explicit negatives and reopenings as evidence, and unknown wording as none', () => {
    expect(read('<td>Not submitted</td>').statusEvidence?.[0]?.claim).toBe('not-submitted');
    expect(read('<td>Reopened</td>').statusEvidence?.[0]?.claim).toBe('reopened');
    expect(read('<td>Resubmission required</td>').statusEvidence?.[0]?.claim).toBe('reopened');
    expect(read('<td>See the submitted sample</td>').statusEvidence).toBeUndefined();
  });

  it('ignores completion words inside instructions, rubrics and titles', () => {
    expect(
      read('<td><section><p>Submitted</p></section><ul><li>Graded</li></ul></td>').status,
    ).toBe('todo');
  });

  it('recognises the live deployment shape of a closed, evaluated folder', () => {
    const html = readFileSync(
      resolve(process.cwd(), 'src/test/fixtures/d2l/mylearningspace-dropbox-list.html'),
      'utf8',
    );
    const tasks = d2lAdapter.extractTasks({
      url: URL_LIST,
      document: new DOMParser().parseFromString(html, 'text/html'),
      now: new Date('2025-10-01T12:00:00.000Z'),
      timeZone: 'America/Toronto',
    });
    expect(tasks.map((task) => task.status)).toEqual(['graded', 'submitted']);
  });
});

describe('D2L due field', () => {
  it('reads the due field, not a different date in the instructions below it', () => {
    const task = read('<td><section><p>Drafts are due October 3, 2025.</p></section></td>');
    expect(task.due.raw).toBe('Due on Oct 14, 2025 11:59 PM');
    expect(task.due.iso).toBe('2025-10-15T03:59:00.000Z');
  });
});
