/**
 * The synthetic course the demo reads. Every name, date and sentence here is
 * made up. The host uses the reserved `.example` domain, so it can never
 * resolve to a real site.
 *
 * `scripts/store-package.mjs` treats this host as a marker that must never
 * appear in an extension package. Keep the two in step.
 */
export const DEMO_HOST = 'lms.motion-demo.example';
export const DEMO_ORIGIN = `https://${DEMO_HOST}`;

export const COURSE_NAME = 'TEST 101 Field Methods';
export const ASSIGNMENT_TITLE = 'Site Survey Report';
export const SECOND_ASSIGNMENT_TITLE = 'Sampling Plan';

const COURSE_ID = '101';
const ASSIGNMENT_ID = '11';
const SECOND_ASSIGNMENT_ID = '12';

export const PAGES = {
  syllabus: `${DEMO_ORIGIN}/d2l/le/content/${COURSE_ID}/viewContent/21/View`,
  assignments: `${DEMO_ORIGIN}/d2l/lms/dropbox/user/folders_list.d2l?ou=${COURSE_ID}`,
  assignment: `${DEMO_ORIGIN}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=${COURSE_ID}&db=${ASSIGNMENT_ID}`,
  secondAssignment: `${DEMO_ORIGIN}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=${COURSE_ID}&db=${SECOND_ASSIGNMENT_ID}`,
  quizzes: `${DEMO_ORIGIN}/d2l/lms/quizzing/user/quizzes_list.d2l?ou=${COURSE_ID}`,
  quizAttempt: `${DEMO_ORIGIN}/d2l/lms/quizzing/user/attempt/31/quiz_start_frame_auto.d2l?ou=${COURSE_ID}&qi=31`,
} as const;

export type PageName = keyof typeof PAGES;

/** Edits the made-up instructor can make while the demo runs. */
export interface CourseChanges {
  samplingPlanMoved: boolean;
}
const UNCHANGED: CourseChanges = { samplingPlanMoved: false };
const samplingPlanDays = ({ samplingPlanMoved }: CourseChanges) => (samplingPlanMoved ? 13 : 16);

const DAY_MS = 24 * 60 * 60 * 1000;

/** Always in the future, so the demo never shows an overdue deadline. */
export function dueText(daysAhead: number, zone: '' | ' UTC', now: Date = new Date()): string {
  const day = new Date(now.getTime() + daysAhead * DAY_MS).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return `Due on ${day} 11:59 PM${zone}`;
}

const shell = (body: string) => `
  <div class="d2l-navigation">
    <d2l-navigation-link><d2l-navigation-link-text>${COURSE_NAME}</d2l-navigation-link-text></d2l-navigation-link>
    <nav aria-label="Course">
      <a href="${PAGES.syllabus}">Syllabus</a>
      <a href="${PAGES.assignments}">Assignments</a>
      <a href="${PAGES.quizzes}">Quizzes</a>
    </nav>
  </div>
  <main class="d2l-page-main">${body}</main>
  <footer>Synthetic course page written for this demo. Not a real course, school or LMS.</footer>`;

const submission = (action: string) => `
  <form id="submission" method="post" action="${action}">
    <h2>Submission</h2>
    <label for="comments">Comments</label>
    <input id="comments" name="comments" type="text" autocomplete="off">
    <button id="submit-work" type="submit">Submit</button>
  </form>
  <p id="submission-result" role="status"></p>`;

const BODIES: Record<PageName, (now: Date, changes: CourseChanges) => { title: string; html: string }> = {
  syllabus: (now) => ({
    title: `Syllabus - ${COURSE_NAME}`,
    html: `
      <h1 class="d2l-page-title">Syllabus</h1>
      <p>Field Methods introduces survey, sampling and record keeping outdoors.</p>
      <h2>Assessment</h2>
      <table class="d2l-table">
        <thead><tr><th>Item</th><th>Weight</th><th>Due date</th></tr></thead>
        <tbody>
          <tr><td>${ASSIGNMENT_TITLE}</td><td>20%</td><td>${dueText(7, '', now).replace('Due on ', '')}</td></tr>
          <tr><td>Weekly field notes</td><td>30%</td><td>Every Friday</td></tr>
        </tbody>
      </table>`,
  }),
  assignments: (now, changes) => ({
    title: `Assignments - ${COURSE_NAME}`,
    html: `
      <h1 class="d2l-page-title">Assignments</h1>
      <table class="d2l-table">
        <thead><tr><th>Assignment</th><th>Weight</th><th>Due</th></tr></thead>
        <tbody>
          <tr class="d2l-datalist-item">
            <td><a href="${PAGES.assignment}">${ASSIGNMENT_TITLE}</a></td>
            <td>20%</td>
            <td><span class="d2l-dates-text">${dueText(9, ' UTC', now)}</span></td>
          </tr>
          <tr class="d2l-datalist-item">
            <td><a href="${PAGES.secondAssignment}">${SECOND_ASSIGNMENT_TITLE}</a></td>
            <td>10%</td>
            <td><span class="d2l-dates-text">${dueText(samplingPlanDays(changes), '', now)}</span></td>
          </tr>
        </tbody>
      </table>`,
  }),
  assignment: (now) => ({
    title: `${ASSIGNMENT_TITLE} - ${COURSE_NAME}`,
    html: `
      <h1><a href="${PAGES.assignment}">${ASSIGNMENT_TITLE}</a></h1>
      <p class="d2l-dates-text">${dueText(9, ' UTC', now)}</p>
      <h2>Instructions</h2>
      <p>Choose one outdoor site you can visit twice. Describe the site and explain why it suits a field survey.</p>
      <ul>
        <li>Write between 900 and 1200 words, not counting the reference list.</li>
        <li>Include a labelled sketch map with a scale bar.</li>
        <li>Compare your two visits in a single table.</li>
        <li>Cite at least 3 sources in APA style.</li>
      </ul>
      <p>Bring questions to the Tuesday workshop. Submit one PDF, and name your file with your group number.</p>
      <h2>Rubric</h2>
      <table class="d2l-table">
        <tbody>
          <tr><td>Quality of observations: 40 points</td></tr>
          <tr><td>Clarity of the comparison table: 35 points</td></tr>
        </tbody>
      </table>
      ${submission(PAGES.assignment)}`,
  }),
  secondAssignment: (now, changes) => ({
    title: `${SECOND_ASSIGNMENT_TITLE} - ${COURSE_NAME}`,
    html: `
      <h1><a href="${PAGES.secondAssignment}">${SECOND_ASSIGNMENT_TITLE}</a></h1>
      <p class="d2l-dates-text">${dueText(samplingPlanDays(changes), '', now)}</p>
      <h2>Instructions</h2>
      <p>Describe how you would sample plant cover across a 50 metre transect.</p>
      <ul>
        <li>Justify your sample size in no more than 300 words.</li>
        <li>Include a diagram of the transect.</li>
      </ul>
      ${submission(PAGES.secondAssignment)}`,
  }),
  quizzes: () => ({
    title: `Quizzes - ${COURSE_NAME}`,
    html: `
      <h1 class="d2l-page-title">Quizzes</h1>
      <p>Map Reading Check. 5 questions, 20 minutes, 1 attempt.</p>
      <p><a class="button" href="${PAGES.quizAttempt}">Start quiz</a></p>`,
  }),
  quizAttempt: () => ({
    title: `Map Reading Check - Attempt 1 - ${COURSE_NAME}`,
    html: `
      <h1 class="d2l-page-title">Map Reading Check, attempt 1</h1>
      <p class="timer">Time left: 19:42 (frozen for the demo)</p>
      <fieldset>
        <legend>Question 1 of 5. On a 1:50,000 map, two huts are 4 cm apart. How far apart are they on the ground?</legend>
        <label><input type="radio" name="q1" value="a"> 200 m</label>
        <label><input type="radio" name="q1" value="b"> 2 km</label>
        <label><input type="radio" name="q1" value="c"> 20 km</label>
      </fieldset>`,
  }),
};

/** What makes two URLs the same page. Motion adds its own marker to tabs it opens. */
function identity(url: string): string {
  const { origin, pathname, searchParams } = new URL(url);
  return `${origin}${pathname}?${['ou', 'db', 'qi'].map((key) => searchParams.get(key) ?? '')}`;
}

export const samePage = (first: string, second: string) => identity(first) === identity(second);

/** Which synthetic page a URL names. */
export function pageAt(url: string): PageName | null {
  const wanted = identity(url);
  const found = Object.entries(PAGES).find(([, page]) => identity(page) === wanted);
  return found ? (found[0] as PageName) : null;
}

export function renderPage(
  url: string,
  now: Date = new Date(),
  changes: CourseChanges = UNCHANGED,
): { title: string; html: string } {
  const name = pageAt(url);
  if (!name)
    return {
      title: `Not in this demo - ${COURSE_NAME}`,
      html: shell('<h1>This page is not part of the demo</h1><p>Use the course links above.</p>'),
    };
  const { title, html } = BODIES[name](now, changes);
  return { title, html: shell(html) };
}
