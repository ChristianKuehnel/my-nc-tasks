import { createStartupTaskRefresh } from '@/features/tasks/startup-task-refresh';
import { reconcileListReminders } from '@/features/tasks/reconcile-list-reminders';
import { CalDAVError } from '@/services/caldav/http';
import type { CalDAVCalendar, DiscoveredCalendars } from '@/services/caldav/types';

jest.mock('@/features/tasks/reconcile-list-reminders', () => ({
  reconcileListReminders: jest.fn().mockResolvedValue(undefined),
}));

const account = { serverUrl: 'https://example.test', loginName: 'one', appPassword: 'mock' };
const first: CalDAVCalendar = {
  url: `${account.serverUrl}/first/`,
  displayName: 'First',
  isOwned: true,
  isSharedWithMe: false,
  canRead: true,
  canWrite: true,
  isTaskList: true,
  ownerUrl: null,
  components: ['VTODO'],
  sharedAddresses: [],
};
const second = { ...first, url: `${account.serverUrl}/second/`, canWrite: false };
const empty = { tasks: [], syncToken: 'https://example.test/next-token' };

function setup(calendars = [first, second]) {
  const result: DiscoveredCalendars = {
    principalUrl: `${account.serverUrl}/principal/`,
    homeSetUrl: `${account.serverUrl}/home/`,
    davRootUrl: `${account.serverUrl}/dav/`,
    calendars,
    capabilities: { sharing: false },
  };
  const deps: jest.Mocked<Parameters<typeof createStartupTaskRefresh>[1] & object> = {
    discover: jest.fn().mockResolvedValue(result),
    list: jest.fn().mockResolvedValue(empty),
    cache: {
      readTasks: jest.fn().mockResolvedValue(null),
      readTaskSnapshot: jest.fn().mockResolvedValue(null),
      writeTaskSnapshot: jest.fn().mockResolvedValue(undefined),
      readLists: jest.fn(),
      writeLists: jest.fn(),
    },
  };
  const refresh = createStartupTaskRefresh(account, deps);
  return { ...deps, refresh };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
});
afterEach(() => jest.useRealTimers());

it('runs one deferred pass over unique readable task lists, including read-only lists', async () => {
  const { discover, list, cache, refresh } = setup([
    first,
    first,
    { ...first, url: '/denied/', canRead: false },
    { ...first, url: '/events/', isTaskList: false },
    second,
  ]);
  const saved = { tasks: [], syncToken: 'https://example.test/old-token' };
  jest.mocked(cache.readTaskSnapshot).mockResolvedValueOnce(saved);
  refresh.setEnabled(true);
  expect(discover).not.toHaveBeenCalled();
  await jest.runOnlyPendingTimersAsync();
  expect(discover).toHaveBeenCalledWith(account, { signal: expect.anything() });
  expect(list).not.toHaveBeenCalled();
  await jest.runOnlyPendingTimersAsync();
  expect(list).toHaveBeenCalledTimes(1);
  expect(list.mock.calls[0][3]).toBe(saved);
  expect(cache.writeTaskSnapshot).toHaveBeenCalledWith(
    account,
    first.url,
    empty,
    expect.any(Number),
    expect.anything(),
  );
  expect(reconcileListReminders).toHaveBeenCalledWith(
    account,
    first.url,
    [],
    saved.tasks,
    expect.any(Number),
    expect.anything(),
  );
  await jest.runOnlyPendingTimersAsync();
  expect(list).toHaveBeenLastCalledWith(account, second, { signal: expect.anything() }, null);
  refresh.setEnabled(false);
  refresh.setEnabled(true);
  await jest.runOnlyPendingTimersAsync();
  expect(list).toHaveBeenCalledTimes(2);
  expect(discover).toHaveBeenCalledTimes(1);
});

it('aborts active work, ignores late results, and resumes without starting another concurrent job', async () => {
  const { list, cache, refresh } = setup();
  let finish!: (snapshot: typeof empty) => void;
  list.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  refresh.setEnabled(true);
  await jest.runOnlyPendingTimersAsync();
  await jest.runOnlyPendingTimersAsync();
  const signal = list.mock.calls[0][2]?.signal;
  expect(signal?.aborted).toBe(false);
  refresh.setEnabled(false);
  expect(signal?.aborted).toBe(true);
  refresh.setEnabled(true);
  await jest.runOnlyPendingTimersAsync();
  expect(list).toHaveBeenCalledTimes(1);
  finish(empty);
  await jest.advanceTimersByTimeAsync(0);
  expect(cache.writeTaskSnapshot).not.toHaveBeenCalled();
  expect(reconcileListReminders).not.toHaveBeenCalled();
  await jest.runOnlyPendingTimersAsync();
  expect(list).toHaveBeenLastCalledWith(account, first, { signal: expect.anything() }, null);
  expect(cache.writeTaskSnapshot).toHaveBeenCalledTimes(1);
});

it('skips a failed list without touching its snapshot and continues with the next one', async () => {
  const { list, cache, refresh } = setup();
  list.mockRejectedValueOnce(new CalDAVError('conflict', 'Incomplete refresh'));
  refresh.setEnabled(true);
  await jest.runAllTimersAsync();
  expect(list).toHaveBeenCalledTimes(2);
  expect(cache.writeTaskSnapshot).toHaveBeenCalledTimes(1);
  expect(cache.writeTaskSnapshot).toHaveBeenCalledWith(
    account,
    second.url,
    empty,
    expect.any(Number),
    expect.anything(),
  );
  expect(reconcileListReminders).toHaveBeenCalledTimes(1);
  expect(reconcileListReminders).toHaveBeenCalledWith(
    account,
    second.url,
    [],
    null,
    expect.any(Number),
    expect.anything(),
  );
});

it('stops the pass on a session or connection failure', async () => {
  const { list, cache, refresh } = setup();
  list.mockRejectedValueOnce(new CalDAVError('network', 'Offline'));
  refresh.setEnabled(true);
  await jest.runAllTimersAsync();
  expect(list).toHaveBeenCalledTimes(1);
  expect(cache.writeTaskSnapshot).not.toHaveBeenCalled();
});
