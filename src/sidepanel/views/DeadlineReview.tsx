import { useId, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import type { CourseTask, DeadlineReading } from '../../core/domain';
import {
  civilTime,
  ledgerOf,
  openReadingIds,
  reconcileDeadline,
  usableZone,
  type DeadlineVerdict,
} from '../../core/deadlines';
import {
  byDue,
  deadlineHeadline,
  deadlineInUse,
  deadlineNeedsAnswer,
  deadlineNotes,
  sentenceCase,
  SET_ASIDE_TEXT,
  sourceName,
} from '../../core/view/explainDeadline';
import { statusRevision } from '../../core/status';
import { needsCompletionCheck } from '../../core/view/coursework';
import { dueDateLabel } from '../../core/view/dueLabel';
import { Button, Field, SourceLink, TextInput } from '../../ui/components';
import type { MotionCommand } from '../bridge';

/**
 * Dates that need the student: sources that disagree, and dates that moved.
 *
 * Nothing is settled here. Each button sends one narrow command, and the
 * worker checks that the evidence is still what was on screen.
 */

type Send = (command: MotionCommand) => void | Promise<boolean>;
type Resolution = Extract<MotionCommand, { type: 'resolve-deadline' }>['resolution'];

const FIRST_SHOWN = 5;

function readAgo(value: string, now: Date): string {
  const minutes = Math.floor(Math.max(0, now.getTime() - Date.parse(value)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

function ReadingDetail({ reading, now, note }: { reading: DeadlineReading; now: Date; note?: string }) {
  const own = reading.source === 'student';
  return (
    <div className="grid gap-0.5 text-xs text-ink-muted">
      <p className="font-medium text-ink">{sentenceCase(sourceName(reading))}</p>
      {own ? null : <blockquote className="text-sm leading-snug text-ink text-pretty break-words">“{reading.due.raw}”</blockquote>}
      {reading.match && reading.standing === 'observed' ? <p className="text-pretty">{reading.match}</p> : null}
      {note ? <p className="text-sm text-pretty text-attention">{note}</p> : null}
      <p>
        {own ? 'Set' : 'Read'} {readAgo(reading.lastObservedAt, now)}
      </p>
      {own ? null : (
        <SourceLink href={reading.provenance.sourceUrl} pageTitle={reading.provenance.pageTitle} quote={reading.due.raw} />
      )}
    </div>
  );
}

function DateColumn({ label, tone, children }: { label: ReactNode; tone?: 'used'; children: ReactNode }) {
  return (
    <li className={`flex min-w-0 flex-col gap-2 rounded border bg-surface p-2 ${tone === 'used' ? 'border-signal' : 'border-rule'}`}>
      <p className="text-sm font-medium leading-snug text-ink text-pretty">{label}</p>
      {children}
    </li>
  );
}

const COLUMNS = 'grid grid-cols-[repeat(auto-fit,minmax(min(8.5rem,100%),1fr))] gap-2';

const pad = (value: number) => String(value).padStart(2, '0');

/** A date and an optional time, in the student's own zone. */
export function CorrectDate({
  task,
  timeZone,
  resolve,
}: {
  task: CourseTask;
  timeZone: string;
  resolve: (resolution: Resolution) => Promise<boolean>;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  /** What was on record when editing began. A date read while the student types was not considered. */
  const [seen, setSeen] = useState<string[]>([]);

  const toggle = () => {
    if (!open) {
      const { due } = task;
      const current = due.iso ? civilTime(due.iso, usableZone(due.timeAssumed ? due.timeZone : undefined, timeZone)) : null;
      setDate(current ? new Date(current.day * 86_400_000).toISOString().slice(0, 10) : '');
      setTime(current && !due.timeAssumed ? `${pad(Math.floor(current.minute / 60))}:${pad(current.minute % 60)}` : '');
      setSeen(openReadingIds(ledgerOf(task).readings));
    }
    setOpen(!open);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!date) return;
    if (await resolve({ kind: 'correct', date, time: time || null, seen })) setOpen(false);
  };

  return (
    <div className="grid justify-items-start gap-2">
      <Button variant="quiet" aria-expanded={open} aria-controls={`${id}-form`} onClick={toggle}>
        Set the date myself
      </Button>
      {open ? (
        <form id={`${id}-form`} onSubmit={save} className="grid w-full gap-2" aria-label={`Set the date for ${task.title}`}>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(8.5rem,100%),1fr))] gap-2">
            <Field label="Date" htmlFor={`${id}-date`}>
              <TextInput id={`${id}-date`} type="date" required value={date} onChange={(event) => setDate(event.target.value)} />
            </Field>
            <Field label="Time (optional)" htmlFor={`${id}-time`}>
              <TextInput id={`${id}-time`} type="time" value={time} onChange={(event) => setTime(event.target.value)} />
            </Field>
          </div>
          <p className="text-xs text-ink-muted text-pretty">
            In {timeZone}. Your date stays when Motion reads the course again. If the course states a new date later, Motion tells you.
          </p>
          <div>
            <Button type="submit" variant="primary">
              Save date
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

/** Every date on record for one task, with what was used and what was not. */
export function DeadlineEvidence({ task, now, timeZone, send }: { task: CourseTask; now: Date; timeZone: string; send: Send }) {
  const verdict = reconcileDeadline(task, { now, timeZone });
  const resolve = async (resolution: Resolution) => (await send({ type: 'resolve-deadline', taskId: task.id, resolution })) !== false;
  const rows = [
    ...verdict.groups.flatMap((group) => group.readings.map((reading) => ({ reading, note: undefined as string | undefined }))),
    ...verdict.setAside.map(({ reading, reason }) => ({ reading, note: SET_ASIDE_TEXT[reason] })),
  ];
  return (
    <div className="mt-2 grid gap-2">
      {rows.length > 1 ? (
        <ul className={COLUMNS} aria-label="Dates on record">
          {rows.map(({ reading, note }) => (
            <DateColumn key={reading.id} label={dueDateLabel(reading.due, timeZone)}>
              <ReadingDetail reading={reading} now={now} note={note} />
            </DateColumn>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-start gap-2">
        <CorrectDate task={task} timeZone={timeZone} resolve={resolve} />
        {verdict.decidedByStudent ? (
          <Button variant="quiet" onClick={() => void resolve({ kind: 'reopen' })}>
            Undo my choice
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function ReviewCard({
  task,
  courseLabel,
  headline,
  children,
}: {
  task: CourseTask;
  courseLabel: string;
  headline: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <li className="grid gap-2 rounded border border-attention bg-surface p-3" aria-labelledby={id}>
      <div>
        <h4 className="text-sm font-medium text-ink text-pretty" id={id}>
          {task.title}
        </h4>
        <p className="text-xs text-ink-muted">{courseLabel}</p>
      </div>
      <p className="text-sm text-ink text-pretty">{headline}.</p>
      {children}
    </li>
  );
}

function DateQuestion({
  task,
  verdict,
  courseLabel,
  now,
  timeZone,
  resolve,
}: {
  task: CourseTask;
  verdict: DeadlineVerdict;
  courseLabel: string;
  now: Date;
  timeZone: string;
  resolve: (resolution: Resolution) => Promise<boolean>;
}) {
  const seen = openReadingIds(ledgerOf(task).readings);
  const { move } = verdict;
  const notes = deadlineNotes(verdict);
  return (
    <ReviewCard task={task} courseLabel={courseLabel} headline={deadlineHeadline(verdict) ?? 'This date needs a look'}>
      {verdict.state === 'conflict' ? (
        <ul className={COLUMNS} aria-label="What each source says">
          {verdict.groups.map((group) => {
            const label = dueDateLabel(group.lead.due, timeZone);
            const used = group.lead.id === verdict.driver?.id;
            return (
              <DateColumn key={group.lead.id} tone={used ? 'used' : undefined} label={<>{label}{group.passed ? ' (passed)' : ''}</>}>
                {group.readings.map((reading) => (
                  <ReadingDetail key={reading.id} reading={reading} now={now} />
                ))}
                <Button className="mt-auto" onClick={() => void resolve({ kind: 'use-source', readingId: group.lead.id, seen })}>
                  {group.lead.source === 'student' ? 'Keep my date' : 'Use this date'}
                  <span className="sr-only">
                    {' '}{label}, from {group.readings.map(sourceName).join(' and ')}
                  </span>
                </Button>
              </DateColumn>
            );
          })}
        </ul>
      ) : move ? (
        <ul className={COLUMNS} aria-label="Before and after">
          <DateColumn label={<><span className="font-normal text-ink-muted">Before </span><del>{dueDateLabel(move.from.due, timeZone)}</del></>}>
            <ReadingDetail reading={move.from} now={now} />
          </DateColumn>
          <DateColumn tone="used" label={<><span className="font-normal text-ink-muted">Now </span>{dueDateLabel(move.to.due, timeZone)}</>}>
            <ReadingDetail reading={move.to} now={now} />
          </DateColumn>
        </ul>
      ) : null}
      <p className="text-sm text-ink-muted text-pretty">
        {deadlineInUse(verdict, timeZone)}
        {move && verdict.state === 'moved' ? ` Noticed ${readAgo(move.noticedAt, now)}.` : ''}
      </p>
      {notes.length > 0 ? (
        <details className="text-sm text-ink-muted">
          <summary className="min-h-6 cursor-pointer content-center">What Motion took into account</summary>
          <ul className="mt-1 list-disc pl-5">
            {notes.map((note) => (
              <li key={note} className="text-pretty">{note}</li>
            ))}
          </ul>
        </details>
      ) : null}
      <div className="flex flex-wrap items-start gap-2">
        {verdict.state === 'moved' && move ? (
          <Button variant="primary" onClick={() => void resolve({ kind: 'acknowledge-move', readingId: move.to.id })}>
            Got it
            <span className="sr-only"> about {task.title}</span>
          </Button>
        ) : null}
        <CorrectDate task={task} timeZone={timeZone} resolve={resolve} />
      </div>
    </ReviewCard>
  );
}

export interface DeadlineReviewProps {
  tasks: CourseTask[];
  courseNames: ReadonlyMap<string, string>;
  now: Date;
  timeZone: string;
  send: Send;
  /** Takes focus when an answered card disappears. */
  focusAfter: RefObject<HTMLElement>;
}

export function DeadlineReview({ tasks, courseNames, now, timeZone, send, focusAfter }: DeadlineReviewProps) {
  const titleId = useId();
  const [showAll, setShowAll] = useState(false);
  const [saved, setSaved] = useState('');
  const answer = async (command: MotionCommand, done: string): Promise<boolean> => {
    setSaved('');
    const ok = (await send(command)) !== false;
    if (ok) {
      setSaved(done);
      focusAfter.current?.focus();
    }
    return ok;
  };
  const resolver = (task: CourseTask) => (resolution: Resolution) =>
    answer({ type: 'resolve-deadline', taskId: task.id, resolution }, `Saved for ${task.title}.`);

  const reviewed = [...tasks].sort(byDue).map((task) => ({ task, verdict: reconcileDeadline(task, { now, timeZone }) }));
  const questions = reviewed
    .filter(({ verdict }) => deadlineNeedsAnswer(verdict, now, timeZone))
    .sort((a, b) => Number(b.verdict.state === 'conflict') - Number(a.verdict.state === 'conflict'));
  const completions = tasks.filter(needsCompletionCheck).sort(byDue);
  const offers = reviewed.flatMap(({ task, verdict }) => verdict.suggestions.map((reading) => ({ task, reading })));
  const label = (task: CourseTask) => courseNames.get(task.courseId) ?? 'Unknown course';
  const shown = showAll ? questions : questions.slice(0, FIRST_SHOWN);

  const confirm = (task: CourseTask, handedIn: boolean) =>
    answer(
      { type: 'confirm-completion', taskId: task.id, handedIn, seen: statusRevision(task) },
      handedIn ? `${task.title} marked as handed in.` : `${task.title} is back on your list.`,
    );

  return (
    <>
      <p className="sr-only" role="status">{saved}</p>
      {questions.length > 0 ? (
        <section className="grid gap-2" aria-labelledby={`${titleId}-dates`}>
          <h3 className="text-sm font-medium text-ink" id={`${titleId}-dates`}>
            Check these dates · {questions.length}
          </h3>
          <ul className="grid gap-3">
            {shown.map(({ task, verdict }) => (
              <DateQuestion
                key={task.id} task={task} verdict={verdict} courseLabel={label(task)} now={now} timeZone={timeZone} resolve={resolver(task)}
              />
            ))}
          </ul>
          {shown.length < questions.length ? (
            <Button onClick={() => setShowAll(true)}>Show {questions.length - shown.length} more</Button>
          ) : null}
        </section>
      ) : null}
      {completions.length > 0 ? (
        <section className="grid gap-2" aria-labelledby={`${titleId}-done`}>
          <h3 className="text-sm font-medium text-ink" id={`${titleId}-done`}>
            Did you hand these in? · {completions.length}
          </h3>
          <p className="text-xs text-ink-muted text-pretty">
            An earlier version of Motion marked these complete without keeping why. They stay in your list until you answer.
          </p>
          <ul className="grid gap-2">
            {completions.map((task) => (
              <li key={task.id} className="grid gap-2 rounded border border-rule bg-surface p-3">
                <div>
                  <p className="text-sm font-medium text-ink text-pretty">{task.title}</p>
                  <p className="text-xs text-ink-muted">{label(task)} · {dueDateLabel(task.due, timeZone)}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => void confirm(task, true)}>
                    Yes, handed in<span className="sr-only"> for {task.title}</span>
                  </Button>
                  <Button onClick={() => void confirm(task, false)}>
                    Not yet<span className="sr-only"> for {task.title}</span>
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {offers.length > 0 ? (
        <details className="rounded border border-rule bg-surface p-3">
          <summary className="min-h-6 cursor-pointer content-center text-sm font-medium text-ink">
            Dates that may belong to your work · {offers.length}
          </summary>
          <p className="mt-1 text-xs text-ink-muted text-pretty">
            Motion found these in course text but is not sure what they are for, so it has not used them.
          </p>
          <ul className="mt-2 grid gap-3">
            {offers.map(({ task, reading }) => (
              <li key={`${task.id}|${reading.id}`} className="grid gap-2 border-t border-rule pt-2">
                <p className="text-sm text-ink text-pretty">
                  {task.title}: {dueDateLabel(reading.due, timeZone)}?
                </p>
                <p className="text-sm text-attention text-pretty">{reading.match}</p>
                <ReadingDetail reading={reading} now={now} />
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => void resolver(task)({ kind: 'accept-suggestion', readingId: reading.id })}>
                    Yes, it is for this<span className="sr-only"> for {task.title}</span>
                  </Button>
                  <Button variant="quiet" onClick={() => void resolver(task)({ kind: 'dismiss-suggestion', readingId: reading.id })}>
                    Dismiss<span className="sr-only"> the date for {task.title}</span>
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}
