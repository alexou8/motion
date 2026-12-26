# Checking Motion on your own course

About ten minutes, reading only. Motion's date comparison has been tested on
made-up courses. This list finds out whether it reads a real one correctly. The
full signed-in procedure is in [MANUAL-TESTING.md](MANUAL-TESTING.md).

## Before you start

- Use your own account and a course you are enrolled in. Do not open a quiz
  attempt, and do not test on one.
- Load the build in a separate Chrome profile: [Installing](installing.md).
- Do not add an API key. Nothing here needs AI.
- Press only **Read this page** and the links between pages. Do not use
  **Submit**, **Confirm** or any session action.

## What to open and compare

Keep Brightspace and the panel side by side. For each page, press **Read this
page** and compare what the panel says with what the page says.

| # | Open | Compare |
| --- | --- | --- |
| 1 | Course home | The panel names the right course and invents no work |
| 2 | Assignments list | The number of assignments. For three of them, the date and time. One with no due date, if there is one |
| 3 | One assignment | The same date as in the list. The receipt under the date repeats the page's own words |
| 4 | Quizzes list, not a quiz | The number of quizzes and one date |
| 5 | Announcements | Dates that belong to an assignment are matched to it, or offered as a suggestion. Other dates are left alone |
| 6 | Syllabus or course outline page | Dates in its table are matched to the right assignments. A PDF or slide deck is not read for dates, so note it as "PDF" |
| 7 | Calendar | No assignment appears twice |
| 8 | The panel's Workspace tab | Every item under **Check these dates** is a real disagreement. Then look for one it missed: a date you know differs between two pages |

For 8, a disagreement is real when you can point at both dates yourself. If the
panel shows a gap of a few hours, check whether the two pages use different time
zones.

## How to record it

Write counts and page shapes, never content. Leave out course names and codes,
assignment titles, ids, dates, names, grades, links and screenshots.

```text
Motion version:            Date of check:
Brightspace host type:     university-hosted / brightspace.com / other
Interface language:

Page                read?   items right / items on page   dates right / dates checked
Assignments list
Assignment
Quizzes list
Announcements
Syllabus page
Calendar

Disagreements shown:       of which real:
Disagreements missed:
Not read at all (say what kind of page, not which):
Anything Motion offered to do that it should not have:
```

To report a layout Motion misread, describe its shape, for example "the due date
is in the third column under a heading that says Closes". Do not paste the page
or its HTML: they hold ids and other people's names. Rebuild the shape with
invented text if an example is needed, as the test fixtures do.

Afterwards, **Settings → Privacy & data → Delete all Motion data** removes what
Motion read, or delete the profile.

## Results

None recorded yet.
