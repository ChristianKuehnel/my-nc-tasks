import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { TaskSyncConflicts, readPendingTaskResource } from '@/features/tasks/task-sync-conflicts';
import type { BasicTaskChange, CalDAVCalendar, DavTask } from '@/services/caldav';
import { CalDAVError } from '@/services/caldav/http';
import { editBasicTask, parseVTodoResource } from '@/services/caldav/vtodo';
import type { QueuedTaskEdit } from '@/services/storage/task-edit-queue';

const account = { serverUrl: 'https://example.test', loginName: 'one', appPassword: 'mock' };
const calendar: CalDAVCalendar = {
  url: `${account.serverUrl}/tasks/`,
  displayName: 'Tasks',
  isOwned: true,
  isSharedWithMe: false,
  canRead: true,
  canWrite: true,
  isTaskList: true,
  ownerUrl: null,
  components: ['VTODO'],
  sharedAddresses: [],
};
const taskUrl = `${calendar.url}first.ics`;
const source =
  'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:fixture\r\nSUMMARY:Old\r\nX-CUSTOM:preserve\r\nEND:VTODO\r\nEND:VCALENDAR\r\n';
const localPayload = source.replace('SUMMARY:Old', 'SUMMARY:Local title');
const serverBody = editBasicTask(source, { notes: 'Server notes' });

type ServerVersion = { calendar: CalDAVCalendar; task: DavTask };

function editFixture(overrides: Record<string, unknown> & { kind: QueuedTaskEdit['kind'] }) {
  return {
    id: 7,
    listUrl: calendar.url,
    taskUrl,
    baseEtag: '"original"',
    payload: localPayload,
    conflicted: 1,
    destinationListUrl: null,
    destinationTaskUrl: null,
    groupTasks: null,
    ...overrides,
  } as unknown as QueuedTaskEdit;
}

const serverVersion: ServerVersion = {
  calendar,
  task: {
    url: taskUrl,
    etag: '"reviewed"',
    resource: parseVTodoResource(serverBody),
  },
};

async function renderConflicts(
  edits: QueuedTaskEdit[],
  handlers: {
    loadCurrent?: (edit: QueuedTaskEdit) => Promise<ServerVersion>;
    onResolve?: (
      edit: QueuedTaskEdit,
      server: ServerVersion,
      change: BasicTaskChange,
    ) => Promise<void>;
  } = {},
) {
  const onDiscard = jest.fn();
  const onRetryGroup = jest.fn();
  const loadCurrent = handlers.loadCurrent ?? jest.fn(async () => serverVersion);
  const onResolve = handlers.onResolve ?? jest.fn(async () => undefined);
  await render(
    <TaskSyncConflicts
      edits={edits}
      busy={false}
      onDiscard={onDiscard}
      onRetryGroup={onRetryGroup}
      loadCurrent={loadCurrent}
      onResolve={onResolve}
    />,
  );
  return {
    onDiscard,
    onRetryGroup,
    loadCurrent: jest.mocked(loadCurrent),
    onResolve: jest.mocked(onResolve),
  };
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

let alertButtons: { text?: string; onPress?: () => void }[];

beforeEach(() => {
  alertButtons = [];
  jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
    alertButtons = (buttons ?? []) as typeof alertButtons;
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('reads the pending resource defensively', () => {
  expect(
    readPendingTaskResource(editFixture({ kind: 'basic-task-edit' }))?.occurrences[0]?.summary,
  ).toBe('Local title');
  expect(
    readPendingTaskResource(editFixture({ kind: 'basic-task-edit', payload: 'not ical' })),
  ).toBeNull();
});

it('renders nothing when no queued edit conflicts', async () => {
  await renderConflicts([editFixture({ kind: 'basic-task-edit', conflicted: 0 })]);
  expect(screen.queryByText(/Sync conflicts/)).toBeNull();
});

it.each([
  [
    'basic-task-edit',
    'Conflict · The server task changed or is no longer writable. Your edit is still saved here.',
    'Discard local edit',
  ],
  [
    'task-create',
    'Conflict · Could not create this task without risking an overwrite. Your new task is still saved here.',
    'Discard local edit',
  ],
  [
    'task-delete',
    'Conflict · Could not delete this task safely. Check the current task and its subtasks.',
    'Discard deletion request',
  ],
  [
    'task-move',
    'Conflict · Could not move this task safely. Check the source task and destination list.',
    'Discard move request',
  ],
] as const)(
  'shows the %s conflict message and its discard action',
  async (kind, message, discard) => {
    await renderConflicts([
      editFixture({ kind, baseEtag: kind === 'task-create' ? null : '"original"' }),
    ]);
    expect(screen.getByText('Sync conflicts (1)')).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
    expect(button(discard)).toBeTruthy();
  },
);

it('keeps a conflicted group move recoverable with a retry action', async () => {
  const group = editFixture({
    kind: 'task-group-move',
    payload: source.replace('SUMMARY:Old', 'SUMMARY:Group task'),
    groupTasks: '[]',
    destinationListUrl: `${account.serverUrl}/other/`,
    destinationTaskUrl: `${account.serverUrl}/other/first.ics`,
  });
  const { onRetryGroup, onDiscard } = await renderConflicts([group]);
  expect(screen.getByText('Group task')).toBeTruthy();
  expect(
    screen.getByText(/Group move paused\. Some tasks may already be in the destination/),
  ).toBeTruthy();
  await fireEvent.press(button('Retry group move'));
  expect(onRetryGroup).toHaveBeenCalledWith(7);
  expect(onDiscard).not.toHaveBeenCalled();
});

it('discards only after confirming the alert', async () => {
  const { onDiscard } = await renderConflicts([editFixture({ kind: 'basic-task-edit' })]);
  await fireEvent.press(button('Discard local edit'));
  expect(Alert.alert).toHaveBeenCalledWith(
    'Discard local edit?',
    'This removes the saved change from this device without changing Nextcloud.',
    expect.any(Array),
  );
  expect(onDiscard).not.toHaveBeenCalled();
  // The alert buttons only invoke the handler props (jest mocks); no state
  // update happens, so no act() wrapper is needed here.
  alertButtons.find(({ text }) => text === 'Cancel')?.onPress?.();
  expect(onDiscard).not.toHaveBeenCalled();
  await fireEvent.press(button('Discard local edit'));
  alertButtons.find(({ text }) => text === 'Discard')?.onPress?.();
  expect(onDiscard).toHaveBeenCalledWith(7);
});

it('compares with Nextcloud and applies only the selected local fields', async () => {
  const serverBefore = serverVersion.task.resource.serialize();
  const { loadCurrent, onResolve } = await renderConflicts([
    editFixture({ kind: 'basic-task-edit' }),
  ]);
  await fireEvent.press(button('Compare with Nextcloud'));
  await waitFor(() =>
    expect(screen.getByText(/Select the local fields you want to use/)).toBeTruthy(),
  );
  expect(loadCurrent).toHaveBeenCalledTimes(1);
  // Only the fields that differ are offered: Title and Notes.
  expect(screen.getByText('Nextcloud: Old')).toBeTruthy();
  expect(screen.getByText(/Local: Local title/)).toBeTruthy();
  expect(screen.getByText(/Local: —/)).toBeTruthy();
  expect(screen.queryByText('Priority')).toBeNull();

  await fireEvent.press(screen.getByRole('checkbox', { name: 'Use local Title: Local title' }));
  await fireEvent.press(button('Apply selected fields'));
  // The applied change carries only the selected field; server data is untouched.
  expect(onResolve).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }), serverVersion, {
    summary: 'Local title',
  });
  expect(serverVersion.task.resource.serialize()).toBe(serverBefore);
  // A successful resolution hides the comparison again.
  await waitFor(() => expect(button('Compare with Nextcloud')).toBeTruthy());
});

it('keeps the comparison and reports an error when applying the selection fails', async () => {
  const onResolve = jest.fn(async () => {
    throw new Error('Storage unavailable');
  });
  await renderConflicts([editFixture({ kind: 'basic-task-edit' })], { onResolve });
  await fireEvent.press(button('Compare with Nextcloud'));
  await waitFor(() => expect(button('Apply selected fields')).toBeTruthy());
  await fireEvent.press(screen.getByRole('checkbox', { name: 'Use local Title: Local title' }));
  await fireEvent.press(button('Apply selected fields'));
  await waitFor(() =>
    expect(
      screen.getByText('Could not apply the selected fields. The local change is still saved.'),
    ).toBeTruthy(),
  );
  // The comparison stays open so the user can retry; the edit is untouched.
  expect(button('Apply selected fields')).toBeTruthy();
});

it('refuses to compare a server task whose UID no longer matches', async () => {
  const otherUid: ServerVersion = {
    calendar,
    task: {
      url: taskUrl,
      etag: '"reviewed"',
      resource: parseVTodoResource(source.replace('UID:fixture', 'UID:other')),
    },
  };
  await renderConflicts([editFixture({ kind: 'basic-task-edit' })], {
    loadCurrent: async () => otherUid,
  });
  await fireEvent.press(button('Compare with Nextcloud'));
  await waitFor(() =>
    expect(
      screen.getByText('The task in Nextcloud no longer matches your saved edit.'),
    ).toBeTruthy(),
  );
  expect(screen.queryByText('Apply selected fields')).toBeNull();
});

it.each([
  [
    new CalDAVError('network', 'Offline'),
    'Couldn’t reach Nextcloud. Try the comparison again when connected.',
  ],
  [
    new CalDAVError('not_found', 'Gone'),
    'The original task or its list is no longer available in Nextcloud.',
  ],
  [
    new Error('Unexpected'),
    'Could not load the current task from Nextcloud. Your edit is still saved here.',
  ],
])('reports a readable comparison failure', async (error, message) => {
  await renderConflicts([editFixture({ kind: 'basic-task-edit' })], {
    loadCurrent: async () => {
      throw error;
    },
  });
  await fireEvent.press(button('Compare with Nextcloud'));
  await waitFor(() => expect(screen.getByText(message)).toBeTruthy());
});

it('hides the comparison again when toggled', async () => {
  await renderConflicts([editFixture({ kind: 'basic-task-edit' })]);
  await fireEvent.press(button('Compare with Nextcloud'));
  await waitFor(() => expect(button('Apply selected fields')).toBeTruthy());
  await fireEvent.press(button('Hide comparison'));
  await waitFor(() => expect(button('Compare with Nextcloud')).toBeTruthy());
  expect(screen.queryByText('Apply selected fields')).toBeNull();
});
