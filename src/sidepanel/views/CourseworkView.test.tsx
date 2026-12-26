import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { courseTaskSchema } from '../../core/domain';
import { EMPTY_PANEL_STATE, type PanelState } from '../../core/view/state';
import { App } from '../App';
import type { MotionBridge, MotionCommand } from '../bridge';

const NOW = new Date('2026-10-01T12:00:00Z');
const material = courseTaskSchema.parse({
  id: 'lecture',
  courseId: 'test-course',
  title: 'Synthetic lecture slides',
  kind: 'content',
  due: { iso: null, raw: '', confidence: 'low', zoneEvidence: 'none' },
  provenance: {
    sourceUrl: 'https://lms.example.test/content',
    pageTitle: 'Synthetic module',
    platformId: 'synthetic',
    pageType: 'content-module',
    capturedAt: NOW.toISOString(),
    extractionVersion: 1,
  },
  createdAt: NOW.toISOString(),
  updatedAt: NOW.toISOString(),
});
const assignment = {
  ...material,
  id: 'assignment',
  title: 'Synthetic essay',
  kind: 'assignment' as const,
  status: 'submitted' as const,
};
const panelState: PanelState = {
  ...EMPTY_PANEL_STATE,
  connection: 'unsupported',
  tasks: [material, assignment],
  courses: [
    {
      id: 'test-course',
      platformId: 'synthetic',
      name: 'Synthetic writing',
      code: 'TEST 101',
      archived: false,
      lastVerifiedAt: NOW.toISOString(),
    },
  ],
};
function bridge(state: PanelState, commands: MotionCommand[] = []): MotionBridge {
  return {
    getState: () => state,
    subscribe: () => () => undefined,
    send: async (command) => {
      commands.push(command);
      return { ok: true };
    },
  };
}

it('reads the current course page while saved coursework is already present', async () => {
  const user = userEvent.setup();
  const commands: MotionCommand[] = [];
  const saved: PanelState = {
    ...panelState,
    connection: 'supported',
    page: {
      ...panelState.page,
      url: 'https://lms.example.test/new-module',
      pageType: 'content-module',
    },
  };
  render(<App bridge={bridge(saved, commands)} now={NOW} />);
  await user.click(screen.getByRole('button', { name: /Coursework/ }));
  const read = screen.getByRole('button', { name: 'Read this page' });
  read.focus();
  await user.keyboard('{Enter}');
  expect(commands).toEqual([{ type: 'read-page', url: saved.page.url }]);
  expect(screen.getByRole('heading', { name: material.title })).toBeInTheDocument();
});

it('browses saved coursework away from the LMS using keyboard-accessible filters', async () => {
  const user = userEvent.setup();
  const commands: MotionCommand[] = [];
  render(<App bridge={bridge(panelState, commands)} now={NOW} />);
  const nav = screen.getByRole('navigation', { name: 'Workspace' });
  const browse = within(nav).getByRole('button', { name: /Coursework/ });
  browse.focus();
  await user.keyboard('{Enter}');
  expect(browse).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('main')).toHaveFocus();
  expect(screen.getByRole('heading', { name: 'Your coursework' })).toBeInTheDocument();
  expect(screen.getByText('No deadline')).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: assignment.title })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: /Synthetic module/ })).toHaveAttribute(
    'href',
    material.provenance.sourceUrl,
  );
  const filters = screen.getByRole('button', { name: 'Filters' });
  expect(filters).toHaveAttribute('aria-expanded', 'false');
  filters.focus();
  await user.keyboard('{Enter}');
  expect(filters).toHaveAttribute('aria-expanded', 'true');
  await user.selectOptions(screen.getByLabelText('Status'), 'completed');
  expect(screen.getByRole('heading', { name: assignment.title })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Reset filters' }));
  await user.type(screen.getByLabelText('Search coursework'), 'missing');
  expect(screen.getByRole('status')).toHaveTextContent('0 of 2 items');
  expect(screen.getByText(/No coursework matches/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Reset filters' }));
  await user.click(screen.getByRole('button', { name: 'Materials' }));
  expect(screen.getByRole('status')).toHaveTextContent('1 of 2 items');
  await user.selectOptions(screen.getByLabelText('Status'), 'all');
  await user.click(filters);
  // What is filtered stays visible while the filters themselves are not. Search has its own field.
  await user.type(screen.getByLabelText('Search coursework'), material.title);
  expect(filters).toHaveAccessibleName('Filters (2 active)');
  expect(filters).toHaveAttribute('aria-expanded', 'false');
  await user.click(screen.getByRole('button', { name: 'Reset filters' }));
  expect(filters).toHaveAccessibleName('Filters');
  expect(commands).toEqual([]);
});

it('names each active filter beside the result count and lets the keyboard remove it', async () => {
  const user = userEvent.setup();
  render(<App bridge={bridge(panelState)} now={NOW} />);
  await user.click(screen.getByRole('button', { name: /Coursework/ }));
  expect(screen.queryByRole('list', { name: 'Active filters' })).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent(/^1 item$/);

  const filters = screen.getByRole('button', { name: 'Filters' });
  await user.click(filters);
  await user.selectOptions(screen.getByLabelText('Status'), 'all');
  await user.click(screen.getByRole('button', { name: 'Materials' }));
  await user.selectOptions(screen.getByLabelText('Course'), 'test-course');
  await user.click(filters);
  const active = () => within(screen.getByRole('list', { name: 'Active filters' })).getAllByRole('button').map((chip) => chip.getAttribute('aria-label'));
  expect(active()).toEqual(['Remove filter: TEST 101', 'Remove filter: Materials', 'Remove filter: All statuses']);
  expect(screen.getByRole('status')).toHaveTextContent(/^1 of 2 items$/);

  screen.getByRole('button', { name: 'Remove filter: Materials' }).focus();
  await user.keyboard('{Enter}');
  expect(active()).toEqual(['Remove filter: TEST 101', 'Remove filter: All statuses']);
  expect(screen.getByRole('status')).toHaveTextContent(/^2 of 2 items$/);
  // The button that had focus is gone, so focus moves to the control that holds the filters.
  expect(filters).toHaveFocus();
});

it('keeps coursework and its source links out of a restricted attempt', () => {
  render(<App bridge={bridge({ ...panelState, connection: 'restricted' })} now={NOW} />);
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  expect(screen.queryByText(material.title)).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Restricted mode' })).toBeInTheDocument();
});
