# ADR 0011 — Keep dates and completion as evidence, and reconcile them on read

- **Status:** Accepted
- **Date:** 2026-12-25

## Context

A task had one due date and one status, and the latest reading replaced both.
That hid the two things a student most needs to hear: that the course
contradicts itself, and that a date moved. It also made mistakes permanent. A
row reading "Not submitted" or "0 submissions" contains the word "submitted",
so it could mark work complete and silence its reminders.

## Decision

**Dates.** Every date is kept as a separate reading with its source, exact
wording, page, first and last time seen, and parser confidence. A source that
changes its date closes the old reading and opens a new one. `src/core/deadlines`
compares the readings and returns one verdict. It is a pure module: no model, no
network, no clock of its own.

| Verdict | Meaning |
| --- | --- |
| Agreed | Every current source gives the same date, and the time zone is stated or two sources give the same time |
| Conflict | Current sources differ; the verdict says which and by how much |
| Moved | One source changed its date; both dates and the time it was noticed are kept |
| Uncertain | Only a date without a time, no time zone, or an ambiguous format |

While sources conflict, the earliest date that has not passed drives reminders.
An early reminder costs less than a late one. The student can pick a source or
set one field. That answer survives rescans, and a new date from the course
after it is raised again instead of being hidden. The student's own date is never
explained away as a time zone mix-up. Undoing the only date leaves none.

Two times a few hours apart count as one deadline only when exactly one of them
names a zone. That is a guess about a pair, so it is not carried further: it does
not join two stated times that differ, and does not make a new LMS date a repeat
of one the student replaced. Choosing a time that could be either of two stated
ones settles on the group it was shown in; the date shown apart from it is set
aside. A source that gives only a day agrees with a time on that day but says
nothing about its zone, so the missing zone stays in question. When two dates were
read off different clocks, the gap is given as elapsed time instead of calendar
days. A stated offset or abbreviation is a clock of its own: `+00:00` is `Z`.

A bare date never answers for a time. When a time is read for a day the student
had already weighed, it is a new date and is raised, whether another source gives it
or the same page adds it. It is not reported as a move, because the day is the same.

The verdict also decides what needs review. The deadline lists, the coursework
count and the badges ask it, so a conflict or an open doubt is in review and a date
two sources agree on is not. A conflict whose dates passed over a week ago is left
as history.

**Text.** Dates in a syllabus, announcement or instructions are applied only
when a sentence has one date, wording that says it is a deadline, and one task
named by its whole title or by a link. Anything weaker is offered as a suggestion and never applied.

**Completion.** Status is a list of claims with wording, source and time.
Newer evidence outranks older, an explicit reopening restores the task and
outlives any submission seen before it, and a
page Motion cannot read adds no claim, so it never silences a reminder.

**Old records.** Migration 5 re-derives evidence where the original wording was
kept. A completion with no evidence is flagged for the student to confirm. Motion
does not guess. Dates an old record had already replaced are imported as closed
history, never as current evidence.

**Approvals and checklists** follow the same idea. An approval stores a
fingerprint of the control and of what pressing it would send, as the browser
builds it (see T6 in the [threat model](../THREAT_MODEL.md)). The content script compares it immediately before acting, and
a difference voids the approval and asks again. Reading an assignment again
updates its checklist in place: ticks and the student's own items stay, and
changed instructions are flagged.

## Consequences

- Task records are larger. Readings are capped at 60 per task and status claims at 10.
- "Earliest" can remind a student too soon until they answer the conflict.
- Verdicts are computed on read, so a rule change needs no migration.

## Limits

- Only pages the student opens and reads count. There is no crawling, and dates
  in PDFs and slides are not compared.
- A date in text read before its task is known is not kept. Reading that page
  again after the task exists picks it up.
- Discussion posts are not used as evidence, because students write them.
- The approval fingerprint cannot see inside an editor in a cross-origin frame.
  It detects a changed page. It is not a signature against a compromised browser.
- Checklist items are matched by wording. A heavily rewritten instruction shows
  as one dropped item and one new one.

## Verification

`src/core/deadlines/*.test.ts`, `src/core/status/reconcile.test.ts`,
`src/core/assist/mergeChecklist.test.ts`, the migration tests in
`src/core/storage`, and three suites against the built extension:
`npm run test:deadlines`, `npm run test:checklist` and `npm run test:agent`. All
course content in them is synthetic. No live course has been used to check these rules.
