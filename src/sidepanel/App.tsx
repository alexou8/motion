import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { EMPTY_PANEL_STATE, type PanelState } from '../core/view/state';
import { cn } from '../ui/components/cn';
import { Button, Callout, MotionMark } from '../ui/components';
import { FixedNowContext, useNow } from '../ui/useNow';
import { motionCommandSchema, type MotionBridge, type MotionCommand } from './bridge';
import { z } from 'zod';
import { Home, SessionView } from './views';
import { MESSAGE_MAX_LENGTH } from './views/SessionView';
import { CourseworkView } from './views/CourseworkView';
import { LibraryView } from './views/LibraryView';

export interface AppProps {
  bridge: MotionBridge;
  /** A fixed clock (tests). Omitted, relative times tick on their own. */
  now?: Date;
  className?: string;
}

/** Relative copy ("read just now", "2m ago") is minute-granular. */
const CLOCK_INTERVAL_MS = 30_000;

function usePanelState(bridge: MotionBridge): PanelState {
  return useSyncExternalStore(bridge.subscribe, bridge.getState, bridge.getState);
}

function IconButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex size-8 items-center justify-center rounded-sm text-ink-muted hover:bg-sunken hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-40"
    >
      {children}
    </button>
  );
}

function PanelHeader({ state, onSettings }: { state: PanelState; onSettings: () => void }) {
  return (
    <header className="border-b border-rule bg-paper px-4 py-2">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <MotionMark className="size-6 text-signal" />
          <p className="font-serif text-lg font-semibold">Motion</p>
          {state.connection === 'supported' ? (
            <span className="truncate text-xs text-ink-muted">Coursework workspace</span>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          <IconButton label="Settings" onClick={onSettings}>
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            >
              <path d="M2.5 4.5h7M12.5 4.5h1M2.5 11.5h1M6.5 11.5h7" />
              <circle cx="11" cy="4.5" r="1.5" />
              <circle cx="5" cy="11.5" r="1.5" />
            </svg>
          </IconButton>
        </div>
      </div>
    </header>
  );
}

export function App({ bridge, now: fixedNow, className }: AppProps) {
  const state = usePanelState(bridge);
  const liveNow = useNow(CLOCK_INTERVAL_MS, fixedNow === undefined);
  const now = fixedNow ?? liveNow;
  const [view, setView] = useState<'workspace' | 'coursework' | 'library'>('workspace');
  const main = useRef<HTMLElement>(null);
  const restricted = state.connection === 'restricted';
  const screen = restricted ? 'restricted' : (state.activeSession?.id ?? view);
  const previousScreen = useRef(screen);
  useEffect(() => {
    if (previousScreen.current !== screen) {
      main.current?.focus();
      if (main.current) main.current.scrollTop = 0;
      previousScreen.current = screen;
    }
  }, [screen]);
  const [feedback, setFeedback] = useState<{ kind: 'pending' | 'error'; text: string } | null>(
    null,
  );
  // Feedback belongs to the screen that produced it; a stale error must not
  // follow the student to another view.
  useEffect(() => setFeedback(null), [screen]);
  const send = async (command: MotionCommand): Promise<boolean> => {
    const label = commandLabel(command);
    try {
      // Inside the try: a payload the schema rejects (an over-long message,
      // say) must surface as feedback rather than silently doing nothing.
      const parsed = motionCommandSchema.safeParse(command);
      if (!parsed.success) throw new Error(validationMessage(command, parsed.error));
      setFeedback({ kind: 'pending', text: `${label}…` });
      const result = await bridge.send(parsed.data);
      if (isFailedCommandResult(result)) throw new Error(result.message);
      setFeedback(null);
      return true;
    } catch (error) {
      setFeedback({
        kind: 'error',
        text:
          error instanceof Error && error.message
            ? error.message
            : `${label} could not be completed.`,
      });
      return false;
    }
  };
  const openSession = (sessionId: string | null) => send({ type: 'session-select', sessionId });

  return (
    <FixedNowContext.Provider value={fixedNow}>
      <div
        className={cn('flex h-dvh flex-col overflow-hidden bg-paper font-sans text-ink', className)}
      >
        <a href="#main-content" className="motion-skip-link">
          Skip to content
        </a>
        <PanelHeader state={state} onSettings={() => void send({ type: 'open-settings' })} />
        {!restricted && !state.activeSession ? (
          <nav className="motion-panel-nav" aria-label="Workspace">
            <button
              type="button"
              aria-current={view === 'workspace' ? 'page' : undefined}
              onClick={() => setView('workspace')}
            >
              Workspace
            </button>
            <button
              type="button"
              aria-current={view === 'library' ? 'page' : undefined}
              onClick={() => setView('library')}
            >
              Library
            </button>
            <button
              type="button"
              aria-current={view === 'coursework' ? 'page' : undefined}
              onClick={() => setView('coursework')}
            >
              Coursework{' '}
              <span className="font-mono text-xs">
                {state.tasks.filter((task) => !task.archived && task.status !== 'archived').length}
              </span>
            </button>
          </nav>
        ) : null}
        <main ref={main} tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto" id="main-content">
          <div className="mx-auto grid w-full max-w-lg content-start gap-6 px-4 py-5">
            {state.workerError ? (
              <Callout variant="warning" title="Motion could not load its latest state">
                <p>{state.workerError}</p>
                <Button
                  variant="secondary"
                  className="mt-2"
                  onClick={() => void send({ type: 'refresh' })}
                >
                  Retry
                </Button>
              </Callout>
            ) : null}
            {feedback ? (
              <div
                className={cn(
                  'motion-command-feedback flex items-start justify-between gap-2',
                  feedback.kind === 'error'
                    ? 'motion-command-feedback-error'
                    : 'motion-command-feedback-pending',
                )}
              >
                <p role={feedback.kind === 'error' ? 'alert' : 'status'} aria-live="polite">
                  {feedback.text}
                </p>
                {feedback.kind === 'error' ? (
                  <button
                    type="button"
                    aria-label="Dismiss message"
                    title="Dismiss message"
                    onClick={() => setFeedback(null)}
                    className="-my-1 inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-ink-muted hover:bg-sunken hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                  >
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 16 16"
                      className="size-3"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    >
                      <path d="M4 4l8 8M12 4l-8 8" />
                    </svg>
                  </button>
                ) : null}
              </div>
            ) : null}
            {!restricted && state.page.warnings.length > 0 ? (
              <aside
                className="border-l-2 border-attention pl-3 text-xs text-attention"
                aria-label="Page read notices"
              >
                {state.page.warnings.map((warning, index) => (
                  <p key={index}>{warning}</p>
                ))}
              </aside>
            ) : null}
            {restricted ? (
              <Home
                state={state}
                send={send}
                onOpenSession={(sessionId) => openSession(sessionId)}
                now={now}
              />
            ) : state.activeSession ? (
              <SessionView
                state={state}
                session={state.activeSession}
                send={send}
                request={bridge.request}
                onBack={() => openSession(null)}
                now={now}
              />
            ) : view === 'coursework' ? (
              <CourseworkView state={state} now={now} send={send} />
            ) : view === 'library' ? (
              <LibraryView state={state} bridge={bridge} />
            ) : (
              <Home
                state={state}
                send={send}
                onOpenSession={(sessionId) => openSession(sessionId)}
                now={now}
              />
            )}
          </div>
        </main>
      </div>
    </FixedNowContext.Provider>
  );
}

function validationMessage(command: MotionCommand, error: z.ZodError): string {
  if (
    command.type === 'session-message' &&
    error.issues.some((issue) => issue.path[0] === 'text' && issue.code === 'too_big')
  )
    return `Messages can be up to ${MESSAGE_MAX_LENGTH.toLocaleString()} characters. Shorten it and send again.`;
  return `${commandLabel(command)} could not be sent: Motion did not accept that input.`;
}

function commandLabel(command: MotionCommand): string {
  if (command.type === 'session-message') return 'Sending message';
  if (command.type === 'session-command')
    return command.command === 'stop-generation'
      ? 'Stopping response'
      : command.command === 'pause'
        ? 'Pausing work'
        : 'Resuming work';
  if (command.type === 'session-tab' && command.op === 'release') return 'Releasing tab';
  if (command.type === 'session-adopt-current-tab') return 'Adding tab';
  if (command.type === 'decide-approval')
    return command.approved ? 'Confirming action' : 'Denying action';
  if (command.type === 'open-settings') return 'Opening settings';
  if (command.type === 'refresh') return 'Loading Motion';
  if (command.type === 'reload-tab') return 'Reloading tab';
  if (command.type === 'request-permission') return 'Requesting access';
  if (command.type === 'read-page') return 'Reading page';
  if (command.type === 'create-note') return 'Adding note';
  if (command.type === 'scan-all-courses') return 'Scanning courses';
  if (command.type === 'set-deadline-discovery-opt-in')
    return command.enabled ? 'Enabling scanning' : 'Disabling scanning';
  if (command.type === 'resolve-deadline') return 'Saving the date';
  if (command.type === 'correct-task' || command.type === 'confirm-completion') return 'Saving your answer';
  if (command.type === 'session-create') return 'Starting session';
  return 'Updating Motion';
}

function isFailedCommandResult(result: unknown): result is { ok: false; message: string } {
  return (
    typeof result === 'object' &&
    result !== null &&
    'ok' in result &&
    (result as { ok?: unknown }).ok === false &&
    typeof (result as { message?: unknown }).message === 'string'
  );
}

export { EMPTY_PANEL_STATE };
