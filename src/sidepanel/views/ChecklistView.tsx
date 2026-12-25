import { useState, type FormEvent } from 'react';
import type { Checklist, Requirement } from '../../core/domain';
import { Button, SourceLink, StatusMarker, TextInput, Track } from '../../ui/components';
import { cn } from '../../ui/components/cn';
import type { MotionCommand } from '../bridge';

export interface ChecklistViewProps {
  checklist: Checklist | null;
  send: (command: MotionCommand) => void | Promise<void>;
  building?: boolean;
  /** Omits the title when the surrounding view already names the checklist. */
  embedded?: boolean;
  className?: string;
}

function requirementKind(requirement: Requirement): string {
  const kind = requirement.provenance.strategy?.replace(/^requirement:/, '');
  return kind || 'requirement';
}

function requirementKindLabel(requirement: Requirement): string {
  const kind = requirementKind(requirement);
  return `${kind.charAt(0).toUpperCase()}${kind.slice(1)}`;
}

/** What a new reading of the page changed on this item, kept until the student settles it. */
function ChangeNotice({ requirement, onReview }: { requirement: Requirement; onReview: (decision: 'keep' | 'remove') => void }) {
  const { change } = requirement;
  if (!change || change.reviewed) return null;
  const missing = change.kind === 'missing';
  return (
    <div className="mt-2 grid gap-2 rounded border border-attention p-2 text-xs">
      {change.kind === 'new' ? <p>New on the page since this checklist was made.</p> : null}
      {missing ? <p>Motion no longer finds this on the page. Check the source before you drop it.</p> : null}
      {change.kind === 'reworded' ? (
        <p>
          The instructions changed{requirement.done ? ' after you ticked this' : ''}. Before: <q>{change.previousText}</q>
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => onReview('keep')}>
          {missing ? 'Keep it' : 'Got it'}
          <span className="sr-only"> for {requirement.text}</span>
        </Button>
        {missing ? (
          <Button onClick={() => onReview('remove')} variant="quiet">
            Remove<span className="sr-only"> {requirement.text}</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function AddItem({ onAdd }: { onAdd: (text: string) => void }) {
  const [text, setText] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    onAdd(text.trim());
    setText('');
  };
  return (
    <form className="grid gap-2" onSubmit={submit}>
      <TextInput label="Add your own item" maxLength={320} onChange={(event) => setText(event.target.value)} value={text} />
      <div>
        <Button disabled={!text.trim()} type="submit">
          Add item
        </Button>
      </div>
    </form>
  );
}

function ChecklistItem({
  checklistId,
  requirement,
  onToggle,
  onReview,
}: {
  checklistId: string;
  requirement: Requirement;
  onToggle: (requirement: Requirement, done: boolean) => void;
  onReview: (decision: 'keep' | 'remove') => void;
}) {
  const checkboxId = `requirement-${checklistId}-${requirement.id}`;

  return (
    <li className="motion-track-item">
      <StatusMarker state={requirement.done ? 'done' : 'pending'} label={requirement.done ? 'Done' : 'Pending'} />
      <div className="min-w-0 pb-4">
        <label className="flex min-h-6 items-start gap-2 text-sm text-ink" htmlFor={checkboxId}>
          <input
            checked={requirement.done}
            className="mt-1 size-4 shrink-0 accent-signal"
            id={checkboxId}
            onChange={(event) => onToggle(requirement, event.target.checked)}
            type="checkbox"
          />
          <span className="text-pretty">{requirement.text}</span>
        </label>
        {requirement.manual ? (
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
            <span>Added by you</span>
            <Button onClick={() => onReview('remove')} variant="quiet">
              Remove<span className="sr-only"> {requirement.text}</span>
            </Button>
          </div>
        ) : (
          <>
            <p className="mt-1 text-xs text-ink-muted">Kind: {requirementKindLabel(requirement)}</p>
            <SourceLink
              href={requirement.provenance.sourceUrl}
              pageTitle={`Find in ${requirement.provenance.pageTitle || 'the source page'}`}
              quote={requirement.text}
            />
          </>
        )}
        <ChangeNotice onReview={onReview} requirement={requirement} />
      </div>
    </li>
  );
}

export function ChecklistView({ checklist, send, building = false, embedded = false, className }: ChecklistViewProps) {
  const items = checklist?.items ?? [];

  if (!checklist || items.length === 0) {
    return (
      <section className={cn('grid gap-3 rounded border border-rule bg-surface p-4', className)} aria-labelledby="checklist-empty-title">
        <div>
          <h1 className="text-lg font-medium text-balance" id="checklist-empty-title">
            Assignment checklist
          </h1>
          <p className="mt-1 text-sm text-ink-muted text-pretty">
            Motion found nothing stated as a requirement on this page. Open the assignment instructions or another course page and try again.
          </p>
        </div>
        <div>
          <Button disabled={building} onClick={() => send({ type: 'build-checklist' })} variant="primary">
            {building ? 'Building checklist' : 'Build from a different page'}
          </Button>
        </div>
      </section>
    );
  }

  const currentChecklist = checklist;

  return (
    <section
      className={cn('grid gap-3', className)}
      {...(embedded
        ? { 'aria-label': checklist.title || 'Assignment checklist' }
        : { 'aria-labelledby': 'checklist-title' })}
    >
      <div>
        {embedded ? null : (
          <h1 className="text-lg font-medium text-balance" id="checklist-title">
            {checklist.title || 'Assignment checklist'}
          </h1>
        )}
        <p className="mt-1 text-sm text-ink-muted text-pretty">
          Items come from the assignment instructions unless you added them. Check the source when you need the original wording.
        </p>
      </div>
      <Track label="Assignment requirements">
        {items.map((requirement) => (
          <ChecklistItem
            checklistId={currentChecklist.id}
            key={requirement.id}
            onReview={(decision) => send({
              type: 'review-requirement',
              checklistId: currentChecklist.id,
              requirementId: requirement.id,
              decision,
              seen: { text: requirement.text, noticedAt: requirement.change?.noticedAt ?? null },
            })}
            onToggle={(item, done) => send({
              type: 'toggle-requirement',
              checklistId: currentChecklist.id,
              requirementId: item.id,
              done,
            })}
            requirement={requirement}
          />
        ))}
      </Track>
      <AddItem onAdd={(text) => send({ type: 'add-requirement', checklistId: currentChecklist.id, text })} />
    </section>
  );
}
