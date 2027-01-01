import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Alert, Platform, TextInput } from 'react-native';
import { TasksScreen, OPTIMISTIC_RECONCILE_DELAY_MS } from '@/features/tasks/tasks-screen';
import { subscribeAutomaticTaskSync } from '@/features/tasks/use-automatic-task-sync';
import * as service from '@/services/caldav';
import { editBasicTask, parseVTodoResource } from '@/services/caldav/vtodo';
import {
  moveTaskWithReminder,
  getTaskReminderDelivery,
  readTaskReminder,
  reconcileTaskReminders,
  removeTaskReminder,
  saveTaskReminder,
} from '@/services/notifications/task-reminders';
import { readCache } from '@/services/storage/read-cache';
import { taskEditQueue } from '@/services/storage/task-edit-queue';
import { replayTaskEdits } from '@/services/sync/replay-task-edits';

jest.mock('@/services/storage/task-edit-queue', () => ({
  ...jest.requireActual('@/services/storage/task-edit-queue'),
  taskEditQueue: {
    list: jest.fn(),
    enqueue: jest.fn(),
    enqueueCreation: jest.fn(),
    enqueueDeletion: jest.fn(),
    enqueueMove: jest.fn(),
    enqueueGroupMove: jest.fn(),
    retryGroupMove: jest.fn(),
    discardConflict: jest.fn(),
    resolveEditConflict: jest.fn(),
  },
}));
jest.mock('@/services/sync/replay-task-edits', () => ({ replayTaskEdits: jest.fn() }));
// These integration tests reset Jest's native module mocks between cases.
// The native switch behavior is covered separately in task-time-field.test.tsx.
jest.mock('react-native/Libraries/Components/Switch/Switch', () => {
  const { View } = jest.requireActual('react-native') as typeof import('react-native');
  return {
    __esModule: true,
    default: function MockSwitch(props: import('react-native').SwitchProps) {
      return <View {...props} />;
    },
  };
});
jest.mock('@/features/tasks/use-automatic-task-sync', () => ({
  subscribeAutomaticTaskSync: jest.fn(),
}));
jest.mock('@/services/notifications/task-reminders', () => ({
  getTaskReminderDelivery: jest.fn().mockResolvedValue(null),
  readTaskReminder: jest.fn(),
  moveTaskWithReminder: jest.fn(),
  reconcileTaskReminders: jest.fn(),
  removeTaskReminder: jest.fn(),
  saveTaskReminder: jest.fn(),
}));

jest.mock('@/services/storage/read-cache', () => ({
  readCache: {
    readLists: jest.fn(),
    readTasks: jest.fn(),
    readTaskSnapshot: jest.fn(),
    writeTaskSnapshot: jest.fn(),
  },
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'mock-uid' }));
jest.mock('@/services/caldav', () => ({
  ...jest.requireActual('@/services/caldav'),
  listTasks: jest.fn(),
  readTask: jest.fn(),
  refreshTaskSnapshot: jest.fn(),
  discoverCalendars: jest.fn(),
  moveTask: jest.fn(),
  createTask: jest.fn(),
  updateTask: jest.fn(),
  deleteTask: jest.fn(),
  updateTaskRecurrence: jest.fn(),
  setTaskParent: jest.fn(),
  createSubtask: jest.fn(),
}));

const session = { serverUrl: 'https://example.test', loginName: 'user', appPassword: 'mock' };
const calendar: service.CalDAVCalendar = {
  url: 'https://example.test/tasks/',
  displayName: 'Tasks',
  components: ['VTODO'],
  isTaskList: true,
  isOwned: true,
  isSharedWithMe: false,
  canRead: true,
  canWrite: true,
  ownerUrl: null,
  sharedAddresses: [],
};
const item = {
  url: `${calendar.url}item.ics`,
  etag: '"1"',
  resource: parseVTodoResource(
    'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:item\r\nSUMMARY:Buy milk\r\nEND:VTODO\r\nEND:VCALENDAR\r\n',
  ),
};
const reminderKey = {
  serverUrl: session.serverUrl,
  loginName: session.loginName,
  taskUrl: item.url,
};

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(readTaskReminder).mockResolvedValue(null);
  jest.mocked(getTaskReminderDelivery).mockResolvedValue(null);
  jest.mocked(readCache.readTasks).mockResolvedValue(null);
  jest.mocked(readCache.readTaskSnapshot).mockImplementation(async (account, listUrl) => {
    const tasks = await readCache.readTasks(account, listUrl);
    return tasks ? { tasks, syncToken: null } : null;
  });
  jest.mocked(service.listTasks).mockResolvedValue([item]);
  jest.mocked(service.readTask).mockImplementation(async (_account, _list, href) => {
    const tasks = await service.listTasks(_account, _list);
    const task = tasks.find(({ url }) => url === href);
    if (!task) throw new service.CalDAVError('not_found', 'The task is no longer in this list.');
    return task;
  });
  jest
    .mocked(service.refreshTaskSnapshot)
    .mockImplementation(async (account, list, deps, snapshot) => {
      const options = deps?.fetchImpl || deps?.timeoutMs ? deps : undefined;
      return {
        tasks: await service.listTasks(account, list, options, snapshot?.tasks ?? null),
        syncToken: 'https://example.test/sync-token',
      };
    });
  jest.mocked(taskEditQueue.list).mockResolvedValue([]);
});

afterEach(() => {
  jest.restoreAllMocks();
  // TextInputState keeps module-level focus state shared across tests.
  const focused = TextInput.State.currentlyFocusedInput();
  if (focused != null) TextInput.State.blurTextInput(focused);
});

it('queues a cached edit with its original revision without attempting a server write', async () => {
  const onBack = jest.fn();
  const cached = { ...item, etag: null, syncRevision: item.etag };
  await render(
    <TasksScreen
      session={session}
      calendar={{ ...calendar, canWrite: false, cachedCanWrite: true }}
      task={cached}
      onBack={onBack}
    />,
  );
  await fireEvent.changeText(await screen.findByLabelText('Title'), 'Buy oat milk');
  expect(screen.queryByRole('button', { name: 'Repeat options' })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Save task' }));
  expect(taskEditQueue.enqueue).toHaveBeenCalledWith(
    session,
    expect.objectContaining({ canWrite: true }),
    expect.objectContaining({ etag: item.etag }),
    { summary: 'Buy oat milk' },
  );
  expect(service.updateTask).not.toHaveBeenCalled();
  expect(onBack).toHaveBeenCalled();
});

it('opens the saved local preview without offering a second write against its original revision', async () => {
  const cached = { ...item, etag: null, syncRevision: item.etag };
  jest.mocked(taskEditQueue.list).mockResolvedValue([
    {
      id: 1,
      kind: 'basic-task-edit',
      listUrl: calendar.url,
      taskUrl: item.url,
      baseEtag: item.etag,
      conflicted: 0,
      payload: editBasicTask(item.resource.serialize(), {
        summary: 'Buy oat milk',
        notes: 'Two cartons',
      }),
    },
  ]);
  await render(
    <TasksScreen
      session={session}
      calendar={{ ...calendar, cachedCanWrite: true }}
      task={cached}
      onBack={jest.fn()}
    />,
  );
  expect(await screen.findByRole('header', { name: 'Buy oat milk' })).toBeOnTheScreen();
  expect(screen.getByText('Two cartons')).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Save task' })).toBeNull();
  expect(screen.queryByText(/pending local edit/i)).toBeNull();
});

it('shows a queued edit in the row and retains the local payload if sync detects a conflict', async () => {
  const edit = {
    id: 1,
    kind: 'basic-task-edit' as const,
    listUrl: calendar.url,
    taskUrl: item.url,
    baseEtag: item.etag,
    conflicted: 0 as const,
    payload: item.resource.serialize().replace('Buy milk', 'Buy oat milk'),
  };
  jest
    .mocked(taskEditQueue.list)
    .mockResolvedValueOnce([edit])
    .mockResolvedValueOnce([{ ...edit, conflicted: 1 }]);
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  expect(await screen.findByRole('button', { name: 'Open Buy oat milk' })).toBeOnTheScreen();
  const [, notify] = jest.mocked(subscribeAutomaticTaskSync).mock.calls[0];
  await act(async () =>
    notify({ status: 'conflict', applied: 0, pendingId: edit.id, error: new Error() }),
  );
  expect(await screen.findByText(/Conflict ·/)).toBeOnTheScreen();
  expect(screen.getByText('Buy oat milk')).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'Open Buy milk' })).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Retry sync' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Discard local edit' })).toBeOnTheScreen();
});

it('uses a fresh task report to resolve a conflict in a shared list after reconnecting', async () => {
  const shared = { ...calendar, isOwned: false, isSharedWithMe: true };
  const edit = {
    id: 1,
    kind: 'basic-task-edit' as const,
    listUrl: calendar.url,
    taskUrl: item.url,
    baseEtag: item.etag,
    conflicted: 1 as const,
    payload: editBasicTask(item.resource.serialize(), {
      summary: 'Buy oat milk',
      notes: 'Two cartons',
    }),
  };
  const server = {
    ...item,
    etag: '"2"',
    resource: parseVTodoResource(editBasicTask(item.resource.serialize(), { notes: 'One carton' })),
  };
  jest.mocked(taskEditQueue.list).mockResolvedValueOnce([edit]).mockResolvedValueOnce([]);
  jest.mocked(service.discoverCalendars).mockResolvedValue({
    calendars: [shared],
    principalUrl: `${session.serverUrl}/principal/`,
    homeSetUrl: `${session.serverUrl}/home/`,
    davRootUrl: `${session.serverUrl}/dav/`,
    capabilities: { sharing: true },
  });
  jest
    .mocked(service.listTasks)
    .mockResolvedValueOnce([item])
    .mockRejectedValueOnce(new service.CalDAVError('network', 'Offline'))
    .mockResolvedValueOnce([{ ...item, url: `${calendar.url}other.ics` }, server]);
  await render(<TasksScreen session={session} calendar={shared} onBack={jest.fn()} />);
  const compare = await screen.findByRole('button', { name: 'Compare with Nextcloud' });
  await fireEvent.press(compare);
  expect(await screen.findByText(/Try the comparison again when connected/)).toBeOnTheScreen();
  expect(taskEditQueue.resolveEditConflict).not.toHaveBeenCalled();
  await fireEvent.press(compare);
  expect(service.listTasks).toHaveBeenNthCalledWith(3, session, shared, undefined);
  expect(await screen.findByText('Nextcloud: One carton')).toBeOnTheScreen();
  const apply = screen.getByRole('button', { name: 'Apply selected fields' });
  expect(apply).toBeDisabled();
  await fireEvent.press(screen.getByRole('checkbox', { name: 'Use local Title: Buy oat milk' }));
  await fireEvent.press(apply);
  expect(taskEditQueue.resolveEditConflict).toHaveBeenCalledWith(session, edit, shared, server, {
    summary: 'Buy oat milk',
  });
  expect(service.updateTask).not.toHaveBeenCalled();
});

it('refreshes the open task list after automatic replay, without a manual sync', async () => {
  const updated = {
    ...item,
    etag: '"2"',
    resource: parseVTodoResource(item.resource.serialize().replace('Buy milk', 'Buy oat milk')),
  };
  const edit = {
    id: 1,
    kind: 'basic-task-edit' as const,
    listUrl: calendar.url,
    taskUrl: item.url,
    baseEtag: item.etag,
    conflicted: 0 as const,
    payload: updated.resource.serialize(),
  };
  jest.mocked(taskEditQueue.list).mockResolvedValueOnce([edit]).mockResolvedValue([]);
  let finishRefresh!: (items: (typeof item)[]) => void;
  jest
    .mocked(service.listTasks)
    .mockResolvedValueOnce([item])
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finishRefresh = resolve;
      }),
    );
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  expect(await screen.findByRole('button', { name: 'Open Buy oat milk' })).toBeOnTheScreen();
  const [, notify] = jest.mocked(subscribeAutomaticTaskSync).mock.calls[0];
  await act(async () => notify({ status: 'complete', applied: 1 }));
  expect(screen.getByRole('button', { name: 'Open Buy oat milk' })).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Open Buy milk' })).toBeNull();
  await act(async () => finishRefresh([updated]));
  expect(await screen.findByRole('button', { name: 'Open Buy oat milk' })).toBeOnTheScreen();
  expect(screen.getByRole('checkbox', { name: 'Complete Buy oat milk' })).toBeEnabled();
  expect(replayTaskEdits).not.toHaveBeenCalled();
});

it('shows saved tasks while refreshing and uses a warning if Nextcloud is unreachable', async () => {
  const cached = { ...item, etag: null };
  jest.mocked(readCache.readTasks).mockResolvedValue([cached]);
  let failRequest!: (error: Error) => void;
  jest.mocked(service.listTasks).mockReturnValue(
    new Promise((_, reject) => {
      failRequest = reject;
    }),
  );
  const onOpenTask = jest.fn();
  await render(
    <TasksScreen
      session={session}
      calendar={calendar}
      onBack={jest.fn()}
      onOpenTask={onOpenTask}
    />,
  );
  const open = await screen.findByRole('button', { name: 'Open Buy milk' });
  expect(service.listTasks).toHaveBeenCalledWith(session, calendar, undefined, [cached]);
  await fireEvent.press(open);
  expect(onOpenTask).toHaveBeenCalledWith({ ...cached, syncRevision: null });
  expect(screen.getByRole('button', { name: 'Add task' })).toBeDisabled();
  failRequest(new service.CalDAVError('network', 'Network error: fetch failed'));
  const warning = await screen.findByText('Couldn’t reach Nextcloud. Showing saved tasks.');
  expect(warning).toHaveProp('accessibilityLiveRegion', 'polite');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText(/fetch failed/)).toBeNull();
  expect(open).toBeOnTheScreen();
  expect(readCache.writeTaskSnapshot).not.toHaveBeenCalled();
});

it('explains a connection failure when there is no saved snapshot', async () => {
  jest
    .mocked(service.listTasks)
    .mockRejectedValue(new service.CalDAVError('timeout', 'Raw timeout'));
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  expect(await screen.findByRole('alert')).toHaveTextContent(/there are no saved tasks/);
  expect(screen.queryByText('Raw timeout')).toBeNull();
});

it('shows sync progress in the header instead of shifting the list while syncing', async () => {
  let resolveList!: (tasks: service.DavTask[]) => void;
  jest.mocked(service.listTasks).mockReturnValue(new Promise((resolve) => (resolveList = resolve)));
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  expect(screen.getByRole('progressbar', { name: 'Syncing tasks' })).toBeOnTheScreen();
  expect(screen.queryByText('Working…')).toBeNull();
  resolveList([item]);
  expect(await screen.findByRole('button', { name: 'Open Buy milk' })).toBeOnTheScreen();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.getByRole('button', { name: 'Refresh tasks' })).toBeOnTheScreen();
  expect(screen.queryByText('Working…')).toBeNull();
});

it('applies a completion tap during a background refresh immediately and reconciles afterwards', async () => {
  const completedItem = {
    ...item,
    etag: '"2"',
    resource: parseVTodoResource(
      item.resource.serialize().replace('END:VTODO', 'STATUS:COMPLETED\r\nEND:VTODO'),
    ),
  };
  let hungSignal: AbortSignal | undefined;
  jest
    .mocked(service.refreshTaskSnapshot)
    // Initial load.
    .mockResolvedValueOnce({ tasks: [item], syncToken: 'https://example.test/first' })
    // The automatic-sync refresh hangs until the debounced reconciliation
    // takes it over (#219).
    .mockImplementationOnce((_account, _list, deps) => {
      hungSignal = deps?.signal;
      return new Promise<never>(() => undefined);
    })
    // The reconciliation re-reads the list after the write.
    .mockResolvedValue({ tasks: [completedItem], syncToken: 'https://example.test/after' });
  const reconciles = interceptOptimisticReconciles();
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  const circle = await screen.findByRole('checkbox', { name: 'Complete Buy milk', checked: false });

  const notify = jest.mocked(subscribeAutomaticTaskSync).mock.calls[0][1];
  await act(async () => notify({ status: 'complete', applied: 0, refreshList: true }));
  await waitFor(() => expect(service.refreshTaskSnapshot).toHaveBeenCalledTimes(2));
  // The refresh shows its progress in the header and keeps the list usable.
  expect(screen.getByRole('progressbar', { name: 'Syncing tasks' })).toBeOnTheScreen();
  expect(screen.queryByText('Showing saved tasks')).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('New task title'), 'Buy tea');
  expect(screen.getByRole('button', { name: 'Add task' })).toBeEnabled();

  // The tap is not swallowed: it paints immediately even though a background
  // refresh is hung (#219).
  await act(async () => {
    await fireEvent.press(circle);
  });
  expect(service.updateTask).toHaveBeenCalledWith(
    session,
    calendar,
    item,
    { completed: true, at: expect.any(Date) },
    undefined,
  );
  expect(
    await screen.findByRole('button', { name: 'Completed tasks (1)', expanded: false }),
  ).toBeOnTheScreen();

  // The tap itself does not abort the hung refresh; the debounced
  // reconciliation takes it over and re-reads the list (#219).
  await act(async () => {
    for (const reconcile of reconciles.splice(0)) reconcile();
  });
  await waitFor(() => expect(hungSignal?.aborted).toBe(true));
  expect(service.refreshTaskSnapshot).toHaveBeenCalledTimes(3);
  expect(
    await screen.findByRole('button', { name: 'Completed tasks (1)', expanded: false }),
  ).toBeOnTheScreen();
  expect(screen.queryByRole('progressbar')).toBeNull();
});

it('registers every tap of a rapid completion run and reconciles with one refresh', async () => {
  const task = (index: number) => ({
    url: `${calendar.url}task-${index}.ics`,
    etag: `"${index}"`,
    resource: parseVTodoResource(
      `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:task-${index}\r\nSUMMARY:Task ${index}\r\nEND:VTODO\r\nEND:VCALENDAR\r\n`,
    ),
  });
  const first = task(1);
  const second = task(2);
  const third = task(3);
  jest.mocked(service.listTasks).mockResolvedValue([first, second, third]);
  // The server writes hang: every tap must still paint immediately (#219).
  const pendingWrites: (() => void)[] = [];
  jest
    .mocked(service.updateTask)
    .mockImplementation(() => new Promise<void>((resolve) => pendingWrites.push(resolve)));
  const reconciles = interceptOptimisticReconciles();
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  await screen.findByRole('checkbox', { name: 'Complete Task 1' });

  for (const name of ['Task 1', 'Task 2', 'Task 3']) {
    await act(async () => {
      await fireEvent.press(screen.getByRole('checkbox', { name: `Complete ${name}` }));
    });
  }
  // All three taps landed without waiting for any server write.
  expect(service.updateTask).toHaveBeenCalledTimes(3);
  expect(
    screen.getByRole('button', { name: 'Completed tasks (3)', expanded: false }),
  ).toBeOnTheScreen();
  expect(screen.queryByRole('checkbox', { name: /Complete Task/ })).toBeNull();

  // Let the writes land, then fold them into debounced reconciliations.
  const completed = [first, second, third].map((entry) => ({
    ...entry,
    etag: `"server-${entry.url}"`,
    resource: parseVTodoResource(
      entry.resource.serialize().replace('END:VTODO', 'STATUS:COMPLETED\r\nEND:VTODO'),
    ),
  }));
  jest.mocked(service.listTasks).mockResolvedValue(completed);
  await act(async () => {
    for (const resolve of pendingWrites.splice(0)) resolve();
  });
  while (reconciles.length > 0) {
    const reconcile = reconciles.shift()!;
    await act(async () => {
      reconcile();
    });
  }
  // The server state confirms the taps; nothing was swallowed or duplicated.
  expect(service.updateTask).toHaveBeenCalledTimes(3);
  expect(
    screen.getByRole('button', { name: 'Completed tasks (3)', expanded: false }),
  ).toBeOnTheScreen();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(service.refreshTaskSnapshot).toHaveBeenCalledTimes(2);

  // Reopening works the same way: every tap registers immediately (#219).
  await fireEvent.press(screen.getByRole('button', { name: 'Completed tasks (3)' }));
  for (const name of ['Task 1', 'Task 2', 'Task 3']) {
    await act(async () => {
      await fireEvent.press(screen.getByRole('checkbox', { name: `Reopen ${name}` }));
    });
  }
  expect(service.updateTask).toHaveBeenCalledTimes(6);
  expect(screen.queryByRole('button', { name: 'Completed tasks (3)' })).toBeNull();
  expect(
    screen.getByRole('checkbox', { name: 'Complete Task 1', checked: false }),
  ).toBeOnTheScreen();
});

it('reconciles from the complete server list and uses the prior snapshot for missing tasks', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  const completed = {
    ...item,
    resource: parseVTodoResource(
      item.resource.serialize().replace('END:VTODO', 'STATUS:COMPLETED\r\nEND:VTODO'),
    ),
  };
  const active = { ...item, url: `${calendar.url}active.ics` };
  const missing = { ...item, url: `${calendar.url}deleted.ics`, etag: null, syncRevision: '"1"' };
  jest.mocked(readCache.readTasks).mockResolvedValue([missing]);
  jest.mocked(service.listTasks).mockResolvedValueOnce([completed, active]);
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  expect(await screen.findByRole('button', { name: 'Completed tasks (1)' })).toBeOnTheScreen();
  expect(reconcileTaskReminders).toHaveBeenCalledWith(
    { serverUrl: session.serverUrl, loginName: session.loginName, listUrl: calendar.url },
    {
      activeTaskUrls: [active.url],
      inactiveTaskUrls: [completed.url, missing.url],
      currentTasks: [
        { url: completed.url, active: false, payload: expect.any(Function) },
        { url: active.url, active: true, payload: expect.any(Function) },
      ],
      startedAt: expect.any(Number),
      signal: expect.anything(),
    },
  );
});

it('does not show two warnings when both syncing and refreshing fail offline', async () => {
  const edit = {
    id: 1,
    kind: 'basic-task-edit' as const,
    listUrl: calendar.url,
    taskUrl: item.url,
    baseEtag: item.etag,
    conflicted: 0 as const,
    payload: item.resource.serialize(),
  };
  const offline = new service.CalDAVError('network', 'Network error: fetch failed');
  jest.mocked(taskEditQueue.list).mockResolvedValue([edit]);
  jest
    .mocked(replayTaskEdits)
    .mockResolvedValue({ status: 'failed', applied: 0, pendingId: edit.id, error: offline });
  jest.mocked(readCache.readTasks).mockResolvedValue([{ ...item, etag: null }]);
  jest.mocked(service.listTasks).mockRejectedValue(offline);
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  await screen.findByText(/Showing saved tasks/);
  expect(screen.queryByRole('button', { name: 'Retry sync' })).toBeNull();
  const [, notify] = jest.mocked(subscribeAutomaticTaskSync).mock.calls[0];
  await act(async () =>
    notify({ status: 'failed', applied: 0, pendingId: edit.id, error: new Error() }),
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Retry sync' }));
  expect(replayTaskEdits).toHaveBeenCalledWith(session);
  expect(await screen.findAllByText(/Couldn’t reach Nextcloud/)).toHaveLength(1);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('button', { name: 'Open Buy milk' })).toBeOnTheScreen();
  jest.mocked(service.listTasks).mockResolvedValue([item]);
  jest.mocked(replayTaskEdits).mockResolvedValue({ status: 'complete', applied: 1 });
  jest.mocked(taskEditQueue.list).mockResolvedValue([]);
  await fireEvent.press(screen.getByRole('button', { name: 'Retry sync' }));
  expect(screen.queryByText(/Couldn’t reach Nextcloud/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry sync' })).toBeNull();
});

it('uses the stored sync token on opening and the new token on a manual refresh', async () => {
  const cached = {
    syncToken: 'https://example.test/old',
    fullSyncAt: 1,
    tasks: [{ ...item, etag: null, syncRevision: item.etag }],
  };
  const fresh = { syncToken: 'https://example.test/next', fullSyncAt: 2, tasks: [item] };
  jest.mocked(readCache.readTaskSnapshot).mockResolvedValue(cached);
  jest.mocked(service.refreshTaskSnapshot).mockResolvedValue(fresh);
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  const refresh = await screen.findByRole('button', { name: 'Refresh tasks' });
  expect(service.refreshTaskSnapshot).toHaveBeenNthCalledWith(
    1,
    session,
    calendar,
    { signal: expect.anything() },
    cached,
  );
  expect(readCache.writeTaskSnapshot).toHaveBeenCalledWith(
    session,
    calendar.url,
    fresh,
    expect.any(Number),
    expect.anything(),
  );
  await fireEvent.press(refresh);
  expect(service.refreshTaskSnapshot).toHaveBeenNthCalledWith(2, session, calendar, undefined, {
    ...cached,
    syncToken: fresh.syncToken,
    fullSyncAt: fresh.fullSyncAt,
  });
});

it('loads remote changes on reconnect without waiting for a local write', async () => {
  const changed = {
    ...item,
    etag: '"2"',
    resource: parseVTodoResource(item.resource.serialize().replace('Buy milk', 'Remote title')),
  };
  jest.mocked(service.listTasks).mockResolvedValueOnce([item]).mockResolvedValueOnce([changed]);
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  expect(await screen.findByRole('button', { name: 'Open Buy milk' })).toBeOnTheScreen();

  const notify = jest.mocked(subscribeAutomaticTaskSync).mock.calls[0][1];
  await act(async () => notify({ status: 'complete', applied: 0, refreshList: true }));
  expect(await screen.findByRole('button', { name: 'Open Remote title' })).toBeOnTheScreen();
  expect(service.refreshTaskSnapshot).toHaveBeenCalledTimes(2);
  expect(replayTaskEdits).not.toHaveBeenCalled();
});

it('preserves the last successful snapshot when a manual refresh fails', async () => {
  let failRequest!: (error: Error) => void;
  jest
    .mocked(service.listTasks)
    .mockResolvedValueOnce([item])
    .mockReturnValueOnce(
      new Promise((_, reject) => {
        failRequest = reject;
      }),
    );
  const onOpenTask = jest.fn();
  await render(
    <TasksScreen
      session={session}
      calendar={calendar}
      onBack={jest.fn()}
      onOpenTask={onOpenTask}
    />,
  );
  const open = await screen.findByRole('button', { name: 'Open Buy milk' });
  await fireEvent.press(screen.getByRole('button', { name: 'Refresh tasks' }));
  expect(service.listTasks).toHaveBeenLastCalledWith(session, calendar, undefined, [
    { ...item, etag: null, syncRevision: item.etag },
  ]);
  await fireEvent.press(open);
  expect(onOpenTask).toHaveBeenCalledWith({ ...item, etag: null, syncRevision: item.etag });
  failRequest(new Error('The server returned an incomplete task report.'));
  expect(await screen.findByRole('alert')).toHaveTextContent(/incomplete task report/);
  expect(open).toBeOnTheScreen();
  expect(readCache.writeTaskSnapshot).toHaveBeenCalledTimes(1);
});

it('adds a task offline and shows it once as a normal row without a network write', async () => {
  const cached = { ...item, etag: null };
  const offline = new service.CalDAVError('network', 'No connection');
  jest.mocked(readCache.readTasks).mockResolvedValue([cached]);
  jest.mocked(service.listTasks).mockRejectedValue(offline);
  jest
    .mocked(taskEditQueue.list)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([
      {
        id: 1,
        kind: 'task-create',
        listUrl: calendar.url,
        taskUrl: `${calendar.url}mock-uid.ics`,
        baseEtag: null,
        conflicted: 0,
        payload: item.resource
          .serialize()
          .replace('UID:item', 'UID:mock-uid')
          .replace('Buy milk', 'Buy tea'),
      },
    ]);
  await render(
    <TasksScreen
      session={session}
      calendar={{ ...calendar, canWrite: false, cachedCanWrite: true }}
      onBack={jest.fn()}
    />,
  );
  await screen.findByText(/Showing saved tasks/);
  await fireEvent.changeText(screen.getByLabelText('New task title'), 'Buy tea');
  await fireEvent.press(screen.getByRole('button', { name: 'Add task' }));
  expect(taskEditQueue.enqueueCreation).toHaveBeenCalledWith(
    session,
    expect.objectContaining({ canWrite: true }),
    'mock-uid',
    'Buy tea',
    expect.any(Date),
  );
  expect(service.createTask).not.toHaveBeenCalled();
  expect(service.listTasks).toHaveBeenCalledTimes(1);
  expect(await screen.findByRole('button', { name: 'Open Buy tea' })).toBeOnTheScreen();
  expect(screen.getAllByText('Buy tea')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Retry sync' })).toBeNull();
  expect(screen.getByLabelText('New task title')).toHaveProp('value', '');
  expect(TextInput.State.currentlyFocusedInput()).not.toBeNull();
});

const child = {
  ...item,
  url: `${calendar.url}child.ics`,
  resource: parseVTodoResource(
    item.resource
      .serialize()
      .replace('UID:item', 'UID:child\r\nRELATED-TO:item')
      .replace('Buy milk', 'Buy oat milk'),
  ),
};

it('leaves tasks with cyclic parent links visible at the top level', async () => {
  const cyclic = {
    ...item,
    resource: parseVTodoResource(
      item.resource.serialize().replace('UID:item', 'UID:item\r\nRELATED-TO:child'),
    ),
  };
  jest.mocked(service.listTasks).mockResolvedValue([cyclic, child]);
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  expect(await screen.findByRole('button', { name: 'Open Buy milk' })).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'Open Buy oat milk' })).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: /Hide subtasks/ })).toBeNull();
});

it('keeps an open subtask visible under a completed parent and lets the group collapse', async () => {
  const parent = {
    ...item,
    resource: parseVTodoResource(
      item.resource.serialize().replace('UID:item', 'UID:item\r\nSTATUS:COMPLETED'),
    ),
  };
  jest.mocked(service.listTasks).mockResolvedValue([child, parent]);
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  const disclosure = await screen.findByRole('button', {
    name: 'Hide subtasks for Buy milk, 0 of 1 done',
    expanded: true,
  });
  expect(screen.getByRole('button', { name: 'Open Buy oat milk' })).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Actions for Buy milk' })).toBeNull();
  await fireEvent.press(disclosure);
  expect(screen.queryByRole('button', { name: 'Open Buy oat milk' })).toBeNull();
  await fireEvent.press(
    screen.getByRole('button', {
      name: 'Show subtasks for Buy milk, 0 of 1 done',
      expanded: false,
    }),
  );
  expect(screen.getByRole('button', { name: 'Open Buy oat milk' })).toBeOnTheScreen();
});

it('excludes descendants from parent choices and can detach an existing subtask', async () => {
  const onBack = jest.fn();
  jest.mocked(service.listTasks).mockResolvedValue([item, child]);
  const props = { session, calendar, onBack };
  const view = await render(<TasksScreen {...props} task={item} key="parent" />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Parent task' }));
  expect(await screen.findByRole('button', { name: 'No parent' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Buy oat milk' })).toBeNull();
  await view.rerender(<TasksScreen {...props} task={child} key="child" />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Parent task' }));
  const parent = await screen.findByRole('button', { name: 'Buy milk', selected: true });
  expect(parent).toBeDisabled();
  await fireEvent.press(screen.getByRole('button', { name: 'No parent' }));
  expect(service.setTaskParent).toHaveBeenCalledWith(session, calendar, child, null, undefined);
  expect(onBack).toHaveBeenCalled();
});

it('adds a subtask directly from the parent editor and refreshes the list on return', async () => {
  const onBack = jest.fn();
  const onEditorRefresh = jest.fn();
  await render(
    <TasksScreen
      session={session}
      calendar={calendar}
      task={item}
      onBack={onBack}
      onEditorRefresh={onEditorRefresh}
    />,
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'Add subtask' }));
  expect(screen.getByRole('button', { name: 'Save subtask' })).toBeDisabled();
  await fireEvent.changeText(screen.getByLabelText('Subtask title'), '  Buy tea  ');
  await fireEvent.press(screen.getByRole('button', { name: 'Save subtask' }));
  expect(service.createSubtask).toHaveBeenCalledWith(
    session,
    calendar,
    item,
    { uid: 'mock-uid', summary: 'Buy tea', at: expect.any(Date) },
    undefined,
  );
  expect(onEditorRefresh).toHaveBeenCalled();
  expect(onBack).toHaveBeenCalled();
});

it.each([false, true])(
  'moves after confirmation and preserves the local reminder association (recurring: %s)',
  async (recurring) => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const destination = {
      ...calendar,
      url: 'https://example.test/other/',
      displayName: 'Destination',
    };
    jest.mocked(service.discoverCalendars).mockResolvedValue({
      calendars: [
        calendar,
        destination,
        {
          ...destination,
          url: 'https://example.test/readonly/',
          displayName: 'Read only',
          canWrite: false,
        },
        {
          ...destination,
          url: 'https://example.test/events/',
          displayName: 'Events only',
          isTaskList: false,
        },
      ],
      principalUrl: `${session.serverUrl}/principal/`,
      homeSetUrl: `${session.serverUrl}/home/`,
      davRootUrl: `${session.serverUrl}/dav/`,
      capabilities: { sharing: true },
    });
    jest.mocked(moveTaskWithReminder).mockImplementation(async (_, __, move) => {
      await move(async () => {});
      return true;
    });
    const onBack = jest.fn();
    const onEditorRefresh = jest.fn();
    const selected = recurring
      ? {
          ...item,
          resource: parseVTodoResource(
            item.resource
              .serialize()
              .replace(
                'UID:item\r\n',
                'UID:item\r\nDTSTART:20270101T120000Z\r\nRRULE:FREQ=DAILY;COUNT=4\r\n',
              ),
          ),
        }
      : item;
    await render(
      <TasksScreen
        session={session}
        calendar={calendar}
        task={selected}
        onBack={onBack}
        onEditorRefresh={onEditorRefresh}
      />,
    );
    if (!recurring) {
      await fireEvent.changeText(screen.getByLabelText('Title'), 'Unsaved change');
      expect(screen.queryByRole('button', { name: 'Move to another list' })).toBeNull();
      await fireEvent.changeText(screen.getByLabelText('Title'), 'Buy milk');
    }
    await fireEvent.press(await screen.findByRole('button', { name: 'Move to another list' }));
    expect(screen.queryByRole('button', { name: calendar.displayName })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Read only' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Events only' })).toBeNull();
    await fireEvent.press(await screen.findByRole('button', { name: 'Destination' }));
    expect(service.moveTask).not.toHaveBeenCalled();
    const confirm = alert.mock.calls[0][2]?.find(({ text }) => text === 'Move');
    await act(async () => confirm?.onPress?.());
    expect(moveTaskWithReminder).toHaveBeenCalledWith(
      { ...reminderKey, listUrl: calendar.url },
      destination.url,
      expect.any(Function),
    );
    expect(removeTaskReminder).not.toHaveBeenCalled();
    expect(service.moveTask).toHaveBeenCalledTimes(1);
    expect(service.moveTask).toHaveBeenCalledWith(
      session,
      calendar,
      destination,
      selected,
      undefined,
      expect.any(Function),
    );
    expect(onEditorRefresh).toHaveBeenCalledTimes(1);
    expect(onBack).toHaveBeenCalledTimes(1);
  },
);

it('confirms the whole linked group and keeps a paused move available for a safe retry', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const destination = {
    ...calendar,
    url: 'https://example.test/other/',
    displayName: 'Destination',
  };
  jest.mocked(service.discoverCalendars).mockResolvedValue({
    calendars: [calendar, destination],
    principalUrl: `${session.serverUrl}/principal/`,
    homeSetUrl: `${session.serverUrl}/home/`,
    davRootUrl: `${session.serverUrl}/dav/`,
    capabilities: { sharing: false },
  });
  jest.mocked(service.listTasks).mockResolvedValue([item, child]);
  const onBack = jest.fn();
  const editor = await render(
    <TasksScreen session={session} calendar={calendar} task={item} onBack={onBack} />,
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'Move to another list' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Destination' }));
  expect(alert).toHaveBeenCalledWith(
    'Move task group?',
    'Move this task and its 1 subtask to “Destination”?',
    expect.any(Array),
  );
  expect(taskEditQueue.enqueueGroupMove).not.toHaveBeenCalled();
  const confirm = alert.mock.calls[0][2]?.find(({ text }) => text === 'Move');
  await act(async () => confirm?.onPress?.());
  expect(taskEditQueue.enqueueGroupMove).toHaveBeenCalledTimes(1);
  expect(service.moveTask).not.toHaveBeenCalled();
  const [, , members] = jest.mocked(taskEditQueue.enqueueGroupMove).mock.calls[0];
  expect(members.map(({ taskUrl }) => taskUrl)).toEqual([item.url, child.url]);
  expect(onBack).toHaveBeenCalledTimes(1);
  await editor.unmount();

  jest.mocked(taskEditQueue.list).mockResolvedValue([
    {
      ...members[0],
      kind: 'task-group-move',
      conflicted: 1,
      id: 1,
      listUrl: calendar.url,
      groupTasks: JSON.stringify(members),
    },
  ]);
  await render(<TasksScreen session={session} calendar={calendar} onBack={onBack} />);
  const retry = await screen.findByRole('button', { name: 'Retry group move' });
  expect(screen.queryByRole('button', { name: /Discard/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /Actions for Buy oat milk/ })).toBeNull();
  await fireEvent.press(retry);
  expect(taskEditQueue.retryGroupMove).toHaveBeenCalledWith(session, 1);
});

it('queues an offline move and previews the saved task only in its destination', async () => {
  const cached = { ...item, etag: null, syncRevision: item.etag };
  const offlineCalendar = { ...calendar, canWrite: false, cachedCanWrite: true };
  const destination = {
    ...calendar,
    url: 'https://example.test/other/',
    displayName: 'Destination',
  };
  const move = {
    kind: 'task-move' as const,
    id: 1,
    conflicted: 0 as const,
    listUrl: calendar.url,
    taskUrl: item.url,
    baseEtag: item.etag,
    payload: item.resource.serialize(),
    destinationListUrl: destination.url,
    destinationTaskUrl: `${destination.url}item.ics`,
  };
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const onBack = jest.fn();
  jest.mocked(readCache.readLists).mockResolvedValue([calendar, destination]);
  const editor = await render(
    <TasksScreen session={session} calendar={offlineCalendar} task={cached} onBack={onBack} />,
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'Move to another list' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Destination' }));
  expect(alert.mock.calls[0][1]).toContain('when Nextcloud is reachable again');
  const confirm = alert.mock.calls[0][2]?.find(({ text }) => text === 'Move');
  await act(async () => confirm?.onPress?.());
  expect(taskEditQueue.enqueueMove).toHaveBeenCalledWith(
    session,
    { ...offlineCalendar, canWrite: true },
    destination,
    { ...cached, etag: item.etag },
  );
  expect(service.discoverCalendars).not.toHaveBeenCalled();
  expect(service.moveTask).not.toHaveBeenCalled();
  expect(onBack).toHaveBeenCalledTimes(1);
  await editor.unmount();

  jest.mocked(taskEditQueue.list).mockResolvedValue([move]);
  jest.mocked(readCache.readTasks).mockResolvedValueOnce([cached]).mockResolvedValueOnce([]);
  jest.mocked(service.listTasks).mockRejectedValue(new service.CalDAVError('network', 'Offline'));
  const sourceScreen = await render(
    <TasksScreen session={session} calendar={offlineCalendar} onBack={onBack} />,
  );
  expect(await screen.findByText('No tasks yet.')).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Open Buy milk' })).toBeNull();
  await sourceScreen.unmount();
  await render(<TasksScreen session={session} calendar={destination} onBack={onBack} />);
  expect(await screen.findByRole('button', { name: 'Open Buy milk' })).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: /Actions for Buy milk/ })).toBeNull();
});

it('offers a repeat rule for an undated task and saves it together with today’s start', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const today = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  const localDate = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  await render(
    <TasksScreen session={session} calendar={calendar} task={item} onBack={jest.fn()} />,
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'Repeat options' }));
  expect(screen.getByRole('button', { name: 'Save repeat rule' })).toBeDisabled();
  expect(service.updateTaskRecurrence).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Weekly' }));
  expect(screen.getByLabelText('Repeat start')).toHaveProp('value', localDate);
  await fireEvent.press(screen.getByRole('button', { name: 'Save repeat rule' }));
  expect(service.updateTaskRecurrence).toHaveBeenCalledWith(
    session,
    calendar,
    item,
    { frequency: 'WEEKLY', interval: 1 },
    undefined,
    { kind: 'date', value: localDate },
  );
  expect(service.updateTask).not.toHaveBeenCalled();
});

it('adds a task from the keyboard, ignores blank submissions, and reloads the list', async () => {
  jest.mocked(service.createTask).mockResolvedValue(item.url);
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  await screen.findByRole('button', { name: 'Open Buy milk' });
  const input = screen.getByLabelText('New task title');
  const add = screen.getByRole('button', { name: 'Add task' });
  await fireEvent.changeText(input, '   ');
  expect(add).toBeDisabled();
  await fireEvent(input, 'submitEditing');
  expect(service.createTask).not.toHaveBeenCalled();
  await fireEvent.changeText(input, '  New task  ');
  expect(add).toBeEnabled();
  expect(screen.queryByText('Add task')).toBeNull();
  await fireEvent(input, 'submitEditing');
  expect(service.createTask).toHaveBeenCalledWith(
    session,
    calendar,
    'mock-uid',
    'New task',
    expect.any(Date),
    undefined,
  );
  expect(service.listTasks).toHaveBeenCalledTimes(2);
  expect(input).toHaveProp('value', '');
});

it('keeps the new-task field focused after adding a task so more can follow', async () => {
  jest.mocked(service.createTask).mockResolvedValue(item.url);
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  const input = await screen.findByLabelText('New task title');
  expect(input).toHaveProp('placeholder', 'Add a task…');
  expect(TextInput.State.currentlyFocusedInput()).toBeNull();
  await fireEvent.changeText(input, 'Buy tea');
  await fireEvent(input, 'submitEditing');
  await waitFor(() => expect(service.listTasks).toHaveBeenCalledTimes(2));
  expect(input).toHaveProp('value', '');
  expect(TextInput.State.currentlyFocusedInput()).not.toBeNull();
});

it('saves the chosen priority and catches invalid date order before sending an edit', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  await render(
    <TasksScreen session={session} calendar={calendar} task={item} onBack={jest.fn()} />,
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'Priority' }));
  expect(screen.getByRole('button', { name: 'None', selected: true })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: '1 · Highest' }));
  expect(screen.getByRole('button', { name: 'Priority' })).toHaveProp('accessibilityValue', {
    text: '1 · Highest',
  });
  await fireEvent.changeText(screen.getByLabelText('Start'), '2027-03-27');
  await fireEvent.changeText(screen.getByLabelText('Due'), '2027-03-26');
  const save = screen.getByRole('button', { name: 'Save task' });
  await fireEvent.press(save);
  expect(screen.getByRole('alert')).toHaveTextContent('Due must be after start');
  expect(service.updateTask).not.toHaveBeenCalled();

  await fireEvent.changeText(screen.getByLabelText('Due'), '2027-03-28');
  expect(screen.queryByRole('alert')).toBeNull();
  await fireEvent.press(save);
  expect(service.updateTask).toHaveBeenCalledWith(
    session,
    calendar,
    item,
    {
      priority: 1,
      start: { kind: 'date', value: '2027-03-27' },
      due: { kind: 'date', value: '2027-03-28' },
    },
    undefined,
  );
});

it('edits changed fields only and requires a refresh after a conflict', async () => {
  jest
    .mocked(service.updateTask)
    .mockRejectedValue(new service.CalDAVError('conflict', 'Refresh and try again.'));
  const onBack = jest.fn();
  const onEditorRefresh = jest.fn();
  await render(
    <TasksScreen
      session={session}
      calendar={calendar}
      task={item}
      onBack={onBack}
      onEditorRefresh={onEditorRefresh}
    />,
  );
  const saveButton = await screen.findByRole('button', { name: 'Save task' });
  expect(saveButton).toBeDisabled();
  expect(screen.queryByText('Save task')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Close task' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Refresh tasks' })).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('Notes'), 'One carton');
  expect(saveButton).toBeEnabled();
  await fireEvent.press(saveButton);
  expect(service.updateTask).toHaveBeenCalledWith(
    session,
    calendar,
    item,
    { notes: 'One carton' },
    undefined,
  );
  expect(await screen.findByRole('alert')).toHaveTextContent('Refresh and try again.');
  expect(screen.queryByRole('button', { name: 'Save task' })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Back to tasks' }));
  expect(onEditorRefresh).toHaveBeenCalledTimes(1);
  expect(onBack).toHaveBeenCalledTimes(1);
  expect(service.updateTask).toHaveBeenCalledTimes(1);
});

it('refreshes tasks from a compact, labeled icon', async () => {
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  await screen.findByRole('button', { name: 'Open Buy milk' });
  const refresh = screen.getByRole('button', { name: 'Refresh tasks' });
  expect(refresh).toHaveStyle({ minWidth: 44, minHeight: 44 });
  expect(screen.queryByText('Refresh tasks')).toBeNull();
  await fireEvent.press(refresh);
  expect(service.listTasks).toHaveBeenCalledTimes(2);
});

it('opens a read-only list without offering writes', async () => {
  const onOpenTask = jest.fn();
  await render(
    <TasksScreen
      session={session}
      calendar={{ ...calendar, canWrite: false }}
      onBack={jest.fn()}
      onOpenTask={onOpenTask}
    />,
  );
  expect(screen.queryByRole('button', { name: 'Add task' })).toBeNull();
  const open = await screen.findByRole('button', { name: 'Open Buy milk' });
  expect(screen.getByRole('checkbox', { name: 'Buy milk', checked: false })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Actions for Buy milk' })).toBeNull();
  await fireEvent.press(open);
  expect(onOpenTask).toHaveBeenCalledWith(item);
  await render(
    <TasksScreen
      session={session}
      calendar={{ ...calendar, canWrite: false }}
      task={item}
      onBack={jest.fn()}
    />,
  );
  expect(screen.getByText('Read-only task')).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Save task' })).toBeNull();
});

it('shows completion in the row and lets the circle complete or reopen the task', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  const completedItem = {
    ...item,
    etag: '"2"',
    resource: parseVTodoResource(
      item.resource.serialize().replace('END:VTODO', 'STATUS:COMPLETED\r\nEND:VTODO'),
    ),
  };
  jest.mocked(service.updateTask).mockImplementationOnce(async () => {
    expect(removeTaskReminder).not.toHaveBeenCalled();
  });
  jest
    .mocked(service.listTasks)
    .mockResolvedValueOnce([item])
    .mockResolvedValueOnce([completedItem]);
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  const circle = await screen.findByRole('checkbox', { name: 'Complete Buy milk', checked: false });
  expect(screen.getByText('Buy milk')).toHaveStyle({ textDecorationLine: 'none' });
  expect(screen.queryByText('Open')).toBeNull();
  await fireEvent.press(circle);
  expect(service.updateTask).toHaveBeenCalledWith(
    session,
    calendar,
    item,
    { completed: true, at: expect.any(Date) },
    undefined,
  );
  const separator = await screen.findByRole('button', {
    name: 'Completed tasks (1)',
    expanded: false,
  });
  expect(screen.queryByRole('checkbox', { name: 'Reopen Buy milk' })).toBeNull();
  await fireEvent.press(separator);
  const checkedCircle = screen.getByRole('checkbox', {
    name: 'Reopen Buy milk',
    checked: true,
  });
  expect(screen.getByText('Buy milk')).toHaveStyle({ textDecorationLine: 'line-through' });
  expect(
    screen.getByRole('button', { name: 'Completed tasks (1)', expanded: true }),
  ).toBeOnTheScreen();
  await fireEvent.press(checkedCircle);
  expect(service.updateTask).toHaveBeenLastCalledWith(
    session,
    calendar,
    completedItem,
    { completed: false, at: expect.any(Date) },
    undefined,
  );
  expect(
    await screen.findByRole('checkbox', { name: 'Complete Buy milk', checked: false }),
  ).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Completed tasks (1)' })).toBeNull();
  expect(removeTaskReminder).toHaveBeenCalledTimes(1);
  expect(removeTaskReminder).toHaveBeenCalledWith(reminderKey);
  expect(saveTaskReminder).not.toHaveBeenCalled();
});

it.each([false, true])(
  'queues a cached completion toggle (was completed: %s)',
  async (wasCompleted) => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const cached = {
      ...item,
      etag: null,
      syncRevision: item.etag,
      resource: wasCompleted
        ? parseVTodoResource(
            item.resource.serialize().replace('END:VTODO', 'STATUS:COMPLETED\r\nEND:VTODO'),
          )
        : item.resource,
    };
    jest.mocked(readCache.readTasks).mockResolvedValue([cached]);
    jest.mocked(service.listTasks).mockRejectedValue(new service.CalDAVError('network', 'Offline'));
    jest
      .mocked(taskEditQueue.list)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 1,
          kind: 'basic-task-edit',
          listUrl: calendar.url,
          taskUrl: item.url,
          baseEtag: item.etag,
          conflicted: 0,
          payload: editBasicTask(cached.resource.serialize(), {
            completed: !wasCompleted,
            at: new Date(),
          }),
        },
      ]);
    await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
    await screen.findByText(/Couldn’t reach Nextcloud/);
    if (wasCompleted)
      await fireEvent.press(screen.getByRole('button', { name: 'Completed tasks (1)' }));
    await fireEvent.press(
      screen.getByRole('checkbox', { name: `${wasCompleted ? 'Reopen' : 'Complete'} Buy milk` }),
    );
    expect(taskEditQueue.enqueue).toHaveBeenCalledWith(
      session,
      calendar,
      { ...cached, etag: item.etag },
      { completed: !wasCompleted, at: expect.any(Date) },
    );
    expect(service.updateTask).not.toHaveBeenCalled();
    expect(removeTaskReminder).not.toHaveBeenCalled();
    expect(readCache.writeTaskSnapshot).not.toHaveBeenCalled();
    if (!wasCompleted) {
      await fireEvent.press(
        await screen.findByRole('button', { name: 'Completed tasks (1)', expanded: false }),
      );
    }
    expect(
      await screen.findByRole('checkbox', { name: 'Buy milk', checked: !wasCompleted }),
    ).toBeDisabled();
    expect(screen.queryByText('Pending sync')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry sync' })).toBeNull();
  },
);

it('queues the original completion revision if the connection drops during the write', async () => {
  jest
    .mocked(service.updateTask)
    .mockRejectedValue(new service.CalDAVError('timeout', 'Timed out'));
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  await fireEvent.press(await screen.findByRole('checkbox', { name: 'Complete Buy milk' }));
  expect(taskEditQueue.enqueue).toHaveBeenCalledWith(session, calendar, item, {
    completed: true,
    at: expect.any(Date),
  });
  expect(await screen.findByText(/Couldn’t reach Nextcloud/)).toBeOnTheScreen();
  expect(removeTaskReminder).not.toHaveBeenCalled();
});

it('keeps the reminder when Nextcloud rejects completion', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.mocked(service.updateTask).mockRejectedValue(new Error('Task changed on the server.'));
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  await fireEvent.press(await screen.findByRole('checkbox', { name: 'Complete Buy milk' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Task changed on the server.');
  expect(removeTaskReminder).not.toHaveBeenCalled();
});

it('queues an offline deletion only after confirmation and restores the row on conflict', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const cached = { ...item, etag: null, syncRevision: item.etag };
  const deletion = {
    id: 1,
    kind: 'task-delete' as const,
    listUrl: calendar.url,
    taskUrl: item.url,
    baseEtag: item.etag,
    conflicted: 0 as const,
    payload: item.resource.serialize(),
  };
  jest.mocked(readCache.readTasks).mockResolvedValue([cached]);
  jest.mocked(service.listTasks).mockRejectedValue(new service.CalDAVError('network', 'Offline'));
  jest
    .mocked(taskEditQueue.list)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([deletion])
    .mockResolvedValueOnce([{ ...deletion, conflicted: 1 }]);
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  await screen.findByText(/Couldn’t reach Nextcloud/);
  await fireEvent.press(screen.getByRole('button', { name: 'Actions for Buy milk' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Delete Buy milk' }));
  expect(taskEditQueue.enqueueDeletion).not.toHaveBeenCalled();
  const confirm = alert.mock.calls[0][2]?.find(({ text }) => text === 'Delete');
  await act(async () => confirm?.onPress?.());
  expect(taskEditQueue.enqueueDeletion).toHaveBeenCalledWith(session, calendar, {
    ...cached,
    etag: item.etag,
  });
  expect(service.deleteTask).not.toHaveBeenCalled();
  expect(removeTaskReminder).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Open Buy milk' })).toBeNull();
  expect(screen.getByText('No tasks yet.')).toBeOnTheScreen();

  const [, notify] = jest.mocked(subscribeAutomaticTaskSync).mock.calls[0];
  await act(async () =>
    notify({ status: 'conflict', applied: 0, pendingId: deletion.id, error: new Error() }),
  );
  expect(await screen.findByRole('button', { name: 'Discard deletion request' })).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'Open Buy milk' })).toBeOnTheScreen();
});

it('refreshes after confirmed deletion even if iOS cannot cancel the reminder', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.mocked(service.deleteTask).mockImplementation(async () => {
    expect(removeTaskReminder).not.toHaveBeenCalled();
  });
  jest.mocked(removeTaskReminder).mockRejectedValue(new Error('Native cancellation failed'));
  jest.mocked(service.listTasks).mockResolvedValueOnce([item]).mockResolvedValueOnce([]);
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Actions for Buy milk' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Delete Buy milk' }));
  expect(service.deleteTask).not.toHaveBeenCalled();
  const confirm = alert.mock.calls[0][2]?.find(({ text }) => text === 'Delete');
  await act(async () => confirm?.onPress?.());
  expect(service.deleteTask).toHaveBeenCalledWith(session, calendar, item, undefined);
  expect(removeTaskReminder).toHaveBeenCalledWith(reminderKey);
  expect(await screen.findByText('No tasks yet.')).toBeOnTheScreen();
  expect(
    screen.getByText('Some outdated task reminders may still ring on this iPhone.'),
  ).toBeOnTheScreen();
  expect(screen.queryByText('Native cancellation failed')).toBeNull();
});

it('starts with completed tasks collapsed and shows the chevron for the next action', async () => {
  const done = {
    ...item,
    url: `${calendar.url}done.ics`,
    resource: parseVTodoResource(
      item.resource
        .serialize()
        .replace('UID:item', 'UID:done')
        .replace('SUMMARY:Buy milk', 'SUMMARY:Buy bread\r\nSTATUS:COMPLETED'),
    ),
  };
  jest.mocked(service.listTasks).mockResolvedValue([done, item]);
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);

  const open = await screen.findByRole('button', { name: 'Open Buy milk' });
  const collapsed = screen.getByRole('button', { name: 'Completed tasks (1)', expanded: false });
  expect(collapsed).toHaveTextContent(/⌄$/);
  expect(screen.queryByRole('button', { name: 'Open Buy bread' })).toBeNull();
  await fireEvent.press(collapsed);
  const separator = screen.getByRole('button', { name: 'Completed tasks (1)', expanded: true });
  expect(separator).toHaveTextContent(/⌃$/);
  const completed = screen.getByRole('button', { name: 'Open Buy bread' });
  expect(screen.getAllByRole('button', { name: /^(Open Buy|Completed tasks)/ })).toEqual([
    open,
    separator,
    completed,
  ]);
  await fireEvent.press(separator);
  expect(screen.queryByRole('button', { name: 'Open Buy bread' })).toBeNull();
  expect(open).toBeOnTheScreen();
  expect(
    screen.getByRole('button', { name: 'Completed tasks (1)', expanded: false }),
  ).toHaveTextContent(/⌄$/);
  expect(service.listTasks).toHaveBeenCalledTimes(1);
});

/**
 * Captures the screen's timers matching `matches` so they can be advanced
 * explicitly instead of waiting for real time. Returns the queue of captured
 * callbacks.
 */
function interceptTimers(matches: (ms: number | undefined) => boolean): (() => void)[] {
  const realSetTimeout = globalThis.setTimeout;
  const captured: (() => void)[] = [];
  jest.spyOn(globalThis, 'setTimeout').mockImplementation(((handler: TimerHandler, ms?: number) => {
    if (ms !== undefined && typeof handler === 'function' && matches(ms)) {
      captured.push(handler as () => void);
      return 1;
    }
    return (realSetTimeout as unknown as typeof globalThis.setTimeout)(
      handler as Parameters<typeof realSetTimeout>[0],
      ms,
    );
  }) as typeof globalThis.setTimeout);
  return captured;
}

/** Captures the zero-delay progressive-reveal batches (#210). */
function interceptRevealBatches(): (() => void)[] {
  return interceptTimers((ms) => ms === 0);
}

/** Captures the debounced optimistic-completion reconciliations (#219). */
function interceptOptimisticReconciles(): (() => void)[] {
  return interceptTimers((ms) => ms === OPTIMISTIC_RECONCILE_DELAY_MS);
}

it('reveals large lists in batches with a spinner instead of mounting every row at once', async () => {
  const batches = interceptRevealBatches();
  try {
    const many = Array.from({ length: 250 }, (_, index) => ({
      url: `${calendar.url}task-${index}.ics`,
      etag: `"${index}"`,
      resource: parseVTodoResource(
        `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:task-${index}\r\nSUMMARY:Task ${index}\r\nEND:VTODO\r\nEND:VCALENDAR\r\n`,
      ),
    }));
    jest.mocked(service.listTasks).mockResolvedValue(many);
    await act(async () => {
      render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
    });

    // The first paint mounts one batch and keeps the spinner visible (#210).
    expect(screen.getAllByRole('button', { name: /^Open Task \d+$/ })).toHaveLength(100);
    expect(screen.getByRole('progressbar', { name: 'Showing more tasks' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Open Task 199' })).toBeNull();

    // Each macrotask adds one batch while the spinner keeps running.
    await act(async () => {
      for (const batch of batches.splice(0)) batch();
    });
    expect(screen.getAllByRole('button', { name: /^Open Task \d+$/ })).toHaveLength(200);
    expect(screen.getByRole('progressbar', { name: 'Showing more tasks' })).toBeOnTheScreen();

    // The final batch completes the list and retires the spinner.
    await act(async () => {
      for (const batch of batches.splice(0)) batch();
    });
    expect(screen.getAllByRole('button', { name: /^Open Task \d+$/ })).toHaveLength(250);
    expect(screen.queryByRole('progressbar', { name: 'Showing more tasks' })).toBeNull();
  } finally {
    jest.restoreAllMocks();
  }
});

it('restarts the reveal with a spinner when a large completed section expands', async () => {
  const batches = interceptRevealBatches();
  try {
    const vtodo = (uid: string, summary: string, completed: boolean) =>
      parseVTodoResource(
        `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:${uid}\r\nSUMMARY:${summary}\r\n${
          completed ? 'STATUS:COMPLETED\r\n' : ''
        }END:VTODO\r\nEND:VCALENDAR\r\n`,
      );
    const openTasks = Array.from({ length: 10 }, (_, index) => ({
      url: `${calendar.url}open-${index}.ics`,
      etag: `"o${index}"`,
      resource: vtodo(`open-${index}`, `Open task ${index}`, false),
    }));
    const doneTasks = Array.from({ length: 150 }, (_, index) => ({
      url: `${calendar.url}done-${index}.ics`,
      etag: `"d${index}"`,
      resource: vtodo(`done-${index}`, `Done task ${index}`, true),
    }));
    jest.mocked(service.listTasks).mockResolvedValue([...openTasks, ...doneTasks]);
    await act(async () => {
      render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
    });

    // Collapsed: the ten open rows paint fully and no spinner shows.
    expect(screen.getAllByRole('button', { name: /^Open Open task \d+$/ })).toHaveLength(10);
    expect(screen.queryByRole('progressbar', { name: 'Showing more tasks' })).toBeNull();

    // Expanding the 150-entry section reveals one batch at a time.
    await fireEvent.press(screen.getByRole('button', { name: 'Completed tasks (150)' }));
    expect(screen.getAllByRole('button', { name: /^Open Done task \d+$/ })).toHaveLength(90);
    expect(screen.getByRole('progressbar', { name: 'Showing more tasks' })).toBeOnTheScreen();

    await act(async () => {
      for (const batch of batches.splice(0)) batch();
    });
    expect(screen.getAllByRole('button', { name: /^Open Done task \d+$/ })).toHaveLength(150);
    expect(screen.queryByRole('progressbar', { name: 'Showing more tasks' })).toBeNull();
  } finally {
    jest.restoreAllMocks();
  }
});

it('keeps deletion out of the row until the actions menu is opened', async () => {
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  const menu = await screen.findByRole('button', { name: 'Actions for Buy milk', expanded: false });
  expect(screen.queryByRole('button', { name: 'Delete Buy milk' })).toBeNull();
  await fireEvent.press(menu);
  expect(screen.getByRole('button', { name: 'Delete Buy milk' })).toBeOnTheScreen();
});

it('indents a top-level task under the preceding top-level task from the row menu', async () => {
  const topLevel = {
    ...child,
    resource: parseVTodoResource(child.resource.serialize().replace('RELATED-TO:item\r\n', '')),
  };
  jest
    .mocked(service.listTasks)
    .mockResolvedValueOnce([item, topLevel])
    .mockResolvedValue([item, child]);
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Actions for Buy oat milk' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Indent Buy oat milk' }));
  expect(service.setTaskParent).toHaveBeenCalledWith(
    session,
    calendar,
    topLevel,
    'item',
    undefined,
  );
  expect(
    await screen.findByRole('button', { name: /Hide subtasks for Buy milk/ }),
  ).toBeOnTheScreen();
});

it('offers both actions on a subtask with a preceding sibling, and indents under that sibling', async () => {
  const sibling = {
    ...child,
    url: `${calendar.url}sibling.ics`,
    resource: parseVTodoResource(
      child.resource
        .serialize()
        .replace('UID:child', 'UID:sibling')
        .replace('Buy oat milk', 'Buy tea'),
    ),
  };
  jest.mocked(service.listTasks).mockResolvedValue([item, child, sibling]);
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Actions for Buy oat milk' }));
  expect(screen.queryByRole('button', { name: 'Indent Buy oat milk' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Outdent Buy oat milk' })).toBeOnTheScreen();
  await fireEvent.press(await screen.findByRole('button', { name: 'Actions for Buy tea' }));
  expect(screen.getByRole('button', { name: 'Outdent Buy tea' })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Indent Buy tea' }));
  expect(service.setTaskParent).toHaveBeenCalledWith(
    session,
    calendar,
    sibling,
    'child',
    undefined,
  );
});

it('outdents a nested task one level, preserving its own children', async () => {
  const grandchild = {
    ...child,
    url: `${calendar.url}grandchild.ics`,
    resource: parseVTodoResource(
      child.resource
        .serialize()
        .replace('UID:child', 'UID:grandchild')
        .replace('RELATED-TO:item', 'RELATED-TO:child')
        .replace('Buy oat milk', 'Buy tea'),
    ),
  };
  jest.mocked(service.listTasks).mockResolvedValue([item, child, grandchild]);
  await render(<TasksScreen session={session} calendar={calendar} onBack={jest.fn()} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Actions for Buy tea' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Outdent Buy tea' }));
  expect(service.setTaskParent).toHaveBeenCalledWith(
    session,
    calendar,
    grandchild,
    'item',
    undefined,
  );
});
