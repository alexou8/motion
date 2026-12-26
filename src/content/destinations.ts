/**
 * Where Motion will not take a student, by a link or by a form.
 *
 * One rule for both, asked for when the student is shown a control and again
 * right before it is pressed, whether or not a question came first. Approval
 * does not change any of it: these are not things Motion does.
 */
import { namesAnotherItem, resolveAdapter } from '@/core/adapters';
import { evaluateAssessmentContext } from '@/core/policy';
import type { ActErrorCode } from '@/core/actor/contracts';

/**
 * Paths whose GET ends the session or changes the course: opening one is never
 * a navigation, whatever the control says. Matched as substrings so
 * `folder_delete_file` and `DeleteFile` both count.
 */
const DESTRUCTIVE_PATH = /log[-_]?(?:out|off)|sign[-_]?(?:out|off)|delete|remove|withdraw/i;

export interface Refusal {
  error: ActErrorCode;
  message: string;
}

/** Why Motion does not go to an address, or null when it may. */
export function refusedDestination(from: string, to: URL, by: 'link' | 'get' | 'post'): Refusal | null {
  const refuse = (message: string, error: ActErrorCode = 'refused-navigation'): Refusal => ({ error, message });
  if (to.protocol !== 'https:') return refuse('This does not send to a secure web address, so Motion will not press it.');
  // A posted form always waits for the student, who is shown where it goes.
  if (by !== 'post' && DESTRUCTIVE_PATH.test(to.pathname))
    return refuse('Motion does not follow sign-out, delete, remove or withdraw links.');
  const assessment = evaluateAssessmentContext({
    pageType: resolveAdapter(to.href)?.classifyUrl(to.href) ?? 'unsupported',
    url: to.href,
  });
  if (assessment.restricted) return refuse(assessment.reason, 'refused-restricted-context');
  if (by !== 'link' && namesAnotherItem(from, to.href))
    return refuse('This form sends to a different item than the page it is on, so Motion will not press it.');
  return null;
}
