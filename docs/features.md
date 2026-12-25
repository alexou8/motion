# What Motion does

[ROADMAP.md](ROADMAP.md) tracks what is implemented and what is only scaffolded.

## Coursework

- **Reads the page you are on.** D2L Brightspace: brightspace.com and
  desire2learn.com subdomains, and Laurier's mylearningspace.wlu.ca. Other
  institution domains are not supported yet.
- **Extracts deadlines with their receipts.** Every due date keeps the raw text
  it came from, the page, when it was read, and how confident the parser was.
  Ambiguous dates are marked for review instead of being presented as fact.
- **Tells you when your course contradicts itself.** Motion compares the dates
  you have read on assignment pages, the calendar, syllabus text and
  announcements. It shows disagreements and moved dates with the exact wording
  of each, and reminds you by the earliest until you choose. Weak matches in
  text are only suggested.
- **Keeps coursework in one view.** Browse saved assignments, quizzes,
  discussions and lecture materials by course, type, status or title. Slides
  and handouts without deadlines stay visible without invented due dates. Read
  a content module or a supported topic to add its items.
- **Turns an assignment into a checklist.** Every item links to the sentence it
  came from. If the page states no requirements, Motion says so. Read the page
  again and your ticks stay, your own items stay, and changed instructions are flagged.
- **Keeps notes attached to their source.** A note remembers the course, page
  and URL it came from, and separates what you wrote from what was captured
  from a page and what was generated.
- **Searches inside lecture files.** Library indexes selectable PDF text and
  PowerPoint (.pptx) slide text locally, with page and slide references. Choose
  a file exposed by the current LMS topic or import a downloaded copy. Files can
  be up to 20 MB. Motion reports partial or image-only content. OCR and legacy
  `.ppt` files are not supported. Indexing sends nothing to AI.

## Drafting

- **Drafts the work with you.** Outlines, first drafts, sections, discussion
  replies and revisions, from the on-device model or the cloud provider you
  configure. Anything the material could not support comes back marked
  `[needs a source]`.
- **Lets you choose the model.** Settings lists named OpenAI and Claude models,
  including economical choices for routine work. Refreshing checks which models
  your API account can use. An unavailable choice is blocked, not replaced.
- **Checks a draft against the rubric**, and says where it compared wording only
  rather than pretending to grade you.

In cloud mode, only during a model turn and only after you accept the
disclosure, Motion sends your message, session plan and state labels, relevant
notes, and bounded excerpts from pages Motion read for that session. Each source
excerpt is at most 8,000 characters. A whole request, including the instructions
and earlier messages, is at most 24,000. When a draft is too long to review in
one request, Motion says how much it sent. Excluded sources are left out. See [DATA.md](DATA.md) and
[ADR 0005](adr/0005-ai-provider-abstraction-and-byok.md).

## Working in the background

- **Long jobs survive** the browser suspending the extension, and show
  completed, active, pending, blocked and failed steps.
- **Consequential actions stop.** Submitting, posting, uploading and sending
  need a fresh, single-use confirmation for a specific target and effect.

## Principles

1. **Visible progress.** Every long job shows its state and its blockers.
2. **Student control.** Consequential actions can be reviewed before they happen.
3. **Source provenance.** An extracted fact you cannot trace is a rumour.
4. **Local-first privacy.** There is no Motion server and no telemetry.
5. **Adapter isolation.** LMS quirks stay behind one boundary.
6. **Resumable reliability.** Built for a service worker that dies mid-task.
7. **Learning before automation.** Motion helps you understand and prepare. It
   does not stand in for you.
8. **Calm clarity.** A side panel beside a busy LMS should recede, not compete.
