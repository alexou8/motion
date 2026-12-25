import { cn } from './cn';

export const markerStates = ['done', 'active', 'pending', 'skipped', 'blocked', 'failed'] as const;
export type MarkerState = (typeof markerStates)[number];

const markerLabels: Record<MarkerState, string> = {
  done: 'Done',
  active: 'Active now',
  pending: 'Pending',
  skipped: 'Skipped',
  blocked: 'Blocked, waiting on you',
  failed: 'Failed',
};

export interface StatusMarkerProps {
  state: MarkerState;
  label?: string;
  className?: string;
}

/** Written out in full: Tailwind drops any class it cannot find in the source. */
const markerClasses: Record<MarkerState, string> = {
  pending: 'motion-marker-pending',
  active: 'motion-marker-active',
  done: 'motion-marker-done',
  blocked: 'motion-marker-blocked',
  skipped: 'motion-marker-skipped',
  failed: 'motion-marker-failed',
};

export function StatusMarker({ state, label = markerLabels[state], className }: StatusMarkerProps) {
  return (
    <span
      className={cn('motion-marker size-4', markerClasses[state], className)}
      role="img"
      aria-label={label}
      data-state={state}
    />
  );
}
