# Data

Motion stores coursework and session state in the browser, in IndexedDB, under
the extension's origin. There is no Motion server. In local mode, model turns
use Chrome's local runtime. In BYOK cloud mode, only the selected provider is
contacted after disclosure and just-in-time permission; see [ADR 0005](adr/0005-ai-provider-abstraction-and-byok.md).

Deadline reminder preferences (`motion.reminderPreferences`) and the
deterministic IDs of reminders already sent (`motion.reminders.sent`) are also
stored in `chrome.storage.local`. Reminders are off by default and are only
created after the student opts in. Notification text is generated from the
locally stored task title and due date; it is not uploaded. A reminder that
lands in overnight quiet hours (default 11:00 pm–8:00 am) moves to the end of
quiet hours. If that would be after the due time, it is skipped.

When the student explicitly enables course deadline scanning for a Learn host,
`chrome.storage.local` also keeps that host-level preference and the last local
scan summary. While the student is on that host, the content script makes
credentialed same-origin **GET** requests to Learn's documented enrollment and
calendar endpoints. Responses become local course/task records through the
normal merge path; no response, cookie, token, or deadline data is uploaded.

The deadline panel displays saved records when the active page is signed out,
unsupported, awaiting permission, or idle. It labels those records as saved
and displays the latest deadline observation time. No scan is initiated by
viewing these cached records. Restricted assessment mode still shows only its
boundary screen. List and week views share course filtering and retain uncertain
dates in Needs review. Exact known times use the browser's displayed time zone;
assumed times are not presented as certain clock times.

## Stores

| Store | Holds | Key | Indexes |
| --- | --- | --- | --- |
| `courses` | Course identity and term | `id` | `byPlatform` |
| `tasks` | Assignments, quizzes, discussions with due dates | `id` | `byCourse`, `byDue` |
| `notes` | Source-linked notes, block by block | `id` | `byCourse`, `byTask` |
| `checklists` | Requirements extracted from instructions | `id` | `byTask` |
| `workflows` | Workflow state and step history | `id` | `byStatus`, `byUpdatedAt` |
| `sessions` | AgentSession goals, plans, blockers, context references, artifacts and activity | `id` | `byStatus`, `byUpdatedAt` |
| `documents` | Local PDF/PPTX text with page/slide numbers, course, file/topic source and capture time | `id` | `byCourse`, `bySource`, `byCapturedAt` |
| `approvals` | Approval requests and their decisions | `id` | `byWorkflow`, `byStatus` |
| `auditEvents` | Browser actions and consequential decisions | `seq` (auto) | `byAt`, `byWorkflow` |
| `meta` | Schema and housekeeping values | `key` | — |

Schema version and migrations: `src/core/storage/schema.ts`. Migrations are an
ordered, replayable list so a database at any older version applies only the
steps it missed; a build-time invariant keeps the version equal to the migration
count. Migration replay from version 0 and row survival across reopen are tested.

## Provenance

Every extracted record carries where it came from:

```
sourceUrl          canonical page URL
pageTitle          the page's title at capture time
platformId         which adapter produced it (e.g. "d2l")
pageType           normalized page kind
capturedAt         when it was read
extractionVersion  which parser version produced it
strategy           which extraction strategy matched
```

`extractionVersion` exists so a later, better parser can identify rows produced
by an older one and offer to re-verify them, rather than silently trusting them.

## Due dates keep their evidence

A due date is not just an instant. Motion stores:

- `raw` — the exact page text, always, even when parsing succeeded
- `iso` — the resolved instant, or `null` when nothing parseable was found
- `zoneEvidence` — `explicit` when the page named a zone, `assumed-local`
  otherwise, `none` when nothing parsed
- `timeAssumed` — true when the page gave a date but no clock time
- `confidence` — `confirmed` / `high` / `medium` / `low`

LMS pages rarely state a timezone. Recording that the zone was _assumed_ rather
than quietly resolving against the browser's zone is the difference between a
time a student can trust and one that is wrong twice a year — and around a DST
boundary, a "11:59 PM" deadline can land an hour off.

A date below `high`, or with an assumed zone, is presented as needing review until
another source settles it, not as fact.

## Every date is kept, and compared on read

`tasks.deadlineReadings` holds one entry per date per source: assignment page,
course calendar, content text, announcement, or the student. Each entry has:

```
source, channel     who said it, and the page or field that can replace it
due                 the parsed date, its exact wording and confidence
standing            observed, suggested (offered only) or dismissed
match               why text was matched to this task
provenance          the page it came from
firstObservedAt     when Motion first and last read it
lastObservedAt
supersededAt / By   set when the same source later gave another date
```

`deadlineDecision` records which reading the student settled on and which ones
they had seen, so a later date is raised again. The verdict (agreed, conflict,
moved or uncertain) is not stored. `src/core/deadlines` works it out from the
readings. `undatedDue` keeps what the row said before it had any date, so undoing
the only one leaves the task undated again.

Migration 5 imports `dueHistory` as closed readings, each linked to the date that
replaced it. Only the last date Learn showed, and the student's own, stay open. A task keeps at most 60. See
[ADR 0011](adr/0011-deadlines-and-completion-as-evidence.md).

## Completion is evidence too

`tasks.statusEvidence` holds up to 10 claims (submitted, graded, in progress,
not submitted, reopened), each with its wording, source and time. A page with no
recognisable status adds nothing. Migration 5 re-derived claims for old records
where the wording was kept. A completion without any is marked
`statusReview: unverified-completion` until the student answers. A submission
seen before a reopening never completes the task again, whichever page showed it.

## Answers carry what was on screen

An answer about a completion, a deadline or a changed checklist item includes
the evidence the panel was showing. The worker compares it inside the same
transaction and refuses it if a page has been read since.

## What an approval keeps

While a question is open, `approvals.sends` holds the names and up to 300
characters of each value the form would send, for the dialog to show. Values in
password fields, hidden fields and fields the page keeps out of sight are never
copied; up to 20 are named and `approvals.sendsMore` counts the rest. The list is removed when the student answers
or the question expires. The stored fingerprint is a digest and contains no text.

## Checklists follow their page

Reading an assignment again updates its checklist. An item keeps its tick and
gains `change` (`new`, `reworded` or `missing`, with the earlier wording) until
the student settles it. Items with `manual: true` were added by the student and
are never changed by a rescan.

## Corrections are additive

When a student fixes an extracted value, the original is kept:

```
corrections: [{ field, originalValue, correctedValue, correctedAt }]
studentEdited: true
```

A later rescan does not overwrite the corrected field. Correcting one field does
not freeze the others. The
original is retained so a mistaken correction is recoverable, and so Motion can
tell whether its parser or the student was right when they later disagree.

## Notes distinguish who wrote what

Note blocks carry an `origin` of `captured`, `student`, or `generated`, with
`generatedBy` naming the model for generated blocks. This is what makes "clearly
label AI-generated content" a property of the data rather than a UI convention
that a future screen might forget.

## What is never stored

LMS passwords. Session tokens or cookies copied from pages. Page HTML. Browsing
history unrelated to a supported course page. Anything from a page detected as
a graded attempt. Provider keys default to `chrome.storage.session` in trusted
extension contexts and disappear when the browser restarts. Explicit opt-in
may store them only in the OS credential vault through the optional companion
([ADR 0009](adr/0009-optional-os-keychain-companion.md)); browser local/sync
storage and IndexedDB never contain keys. Keys are never logged or fake-encrypted.

## Cloud model turns

After disclosure acceptance and just-in-time permission, Motion sends to the
selected provider only the student's goal or message, trusted session state,
and bounded excerpts of pages, notes, or sources relevant to that step. Motion
does not proxy the request, silently fall back, or send telemetry.

## Retention and deletion

The material library retains extracted text, not the original file bytes. It
holds at most 100 documents, each capped at 200 units, 200,000 characters total
and 12,000 characters per page/slide. Individual local indexes can be removed;
Privacy & data deletion also removes the documents store. Indexed text is not
automatically added to AI context or uploaded to a provider.

Document source choices and import tickets in trusted session storage are valid
for five minutes. Expired metadata is pruned on later issuance; page-bound
metadata is also removed on tab navigation or closure. Local tickets are pruned
on later imports. A content-free random lifecycle epoch remains in session storage
after deleting local data, so imports started before deletion cannot recreate
their data afterward. It contains no file, course, key or student information.

Saved course history and document indexes do not expire automatically.
Deletion removes the IndexedDB database outright, which is covered by a test so
"delete my data" is verified rather than asserted. Export is planned alongside
the options UI.

## Encryption

Local data is **not** encrypted beyond the protections the browser profile
already provides, and Motion does not claim otherwise. Encrypting it inside the
extension would require the extension to hold the key too, which protects
against very little while making recovery worse. Someone with the unlocked
device and profile can read it. That is stated in
[`THREAT_MODEL.md`](THREAT_MODEL.md) under accepted risks rather than hidden.
