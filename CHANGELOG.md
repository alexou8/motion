# Changelog

What changed for students and maintainers. Versions follow `package.json`.
Releases before 0.2.0 are described on the
[releases page](https://github.com/alexou8/motion/releases).

## 0.2.1 - 2026-12-25

- Two times a minute apart, such as 5:00 PM and 5:01 PM, are shown as a
  disagreement. Only 11:59 PM and the 12:00 AM after it count as one deadline.
- Coursework names each active filter as a label you can remove, and says how many
  of your saved items it is showing.
- Approvals are tied to what they allow with SHA-256 instead of a 32-bit digest. A
  question left open from 0.2.0 is asked once more after you answer it.
- `npm run test:coverage` runs again.

## 0.2.0 - 2026-12-25

### Deadlines

- Motion keeps the dates it reads on assignment pages, the calendar,
  announcements and course text apart, and compares them. Pages that disagree
  are shown side by side with their wording and how far apart they are.
- When a page changes its date, the old one stays beside the new one, with the
  time Motion noticed.
- You choose a source or set the date yourself. The choice survives reading the
  pages again, and a new date from the course is raised instead of hidden.
- A time with no zone stays marked for review until a second source gives the
  same time, and then leaves Needs review. A page that names only the day does not
  settle it.
- A time read later for a day you had already checked is raised, not taken as a
  repeat.
- "Not submitted" and "0 submissions" no longer mark work as handed in.

### Checklists

- Reading a page again keeps your ticks and your own items, and flags
  instructions that were added, reworded or removed.
- Items link to the sentence they came from.

### Coursework

- Search stays in view and the other filters sit behind one button that counts
  the active ones, so saved items start on the first screen.

### Safety

- An approval covers one control and exactly what it would send. If the page
  changes either, Motion asks again. The question lists every answer the form
  holds and counts what the page keeps hidden, including fields out of reach and
  hidden parts of an editor.
- Motion checks where a link or form leads right before every press. It does not
  open attempts, other items or sign-out and delete pages, asked or not.
- Motion stands back when any frame in a page looks like a graded attempt, or
  when a page has more frames than it can check.
- A tab becomes yours as soon as you navigate it away from what Motion opened.
  One that Brightspace sends somewhere Motion did not ask for, such as a sign-in
  page, leaves the workspace until you add it again.
- A plan can press a form's own button, such as Search or Continue, after asking
  you. A step Motion cannot do is left out instead of stopping the plan.
- What you are writing on a page is left out of everything Motion sends to a
  model about that page, titles and button names included.
- A request to a cloud model stays within the stated 24,000 characters,
  including text Motion adds.

### Project

- A [live demo](https://alexou8.github.io/motion/) runs the extension's own code
  on a made-up course.
- `npm run test:approvals`, `test:deadlines` and `test:checklist` run in Chromium.
- MIT licence file, and a declared range of supported Node versions.
- Zod 4.6.7, which fixes GHSA-mrhx-c7xc-m3w5 (memory exhaustion while validating
  oversized input). Records saved by earlier versions still open.
- CI fails when a shipped dependency has a known high or critical advisory.

### Upgrading

Local data moves from schema 4 to 5 the first time this version opens it. Old
dates and completions are kept. A completion with no evidence behind it is put
to you to confirm. Going back to 0.1.x afterwards is not supported, because it
cannot open the newer database.

Earlier versions could store what you were writing as a page's title or text.
Nothing is deleted, but those titles and excerpts are not sent to a model until
Motion reads the page again.

### Limits

The comparison has been tested on synthetic courses only. Dates inside PDFs and
slides are not compared.
