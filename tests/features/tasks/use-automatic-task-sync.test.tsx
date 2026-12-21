import { act, renderHook } from '@testing-library/react-native';
import { addNetworkStateListener, getNetworkStateAsync, type NetworkState } from 'expo-network';
import { AppState, type AppStateStatus } from 'react-native';
import {
  subscribeAutomaticTaskSync,
  useAutomaticTaskSync,
} from '@/features/tasks/use-automatic-task-sync';
import { CalDAVError } from '@/services/caldav/http';
import { taskEditQueue } from '@/services/storage/task-edit-queue';
import { replayTaskEdits } from '@/services/sync/replay-task-edits';

jest.mock('expo-network', () => ({
  addNetworkStateListener: jest.fn(),
  getNetworkStateAsync: jest.fn(),
}));
jest.mock('@/services/storage/task-edit-queue', () => ({
  taskEditQueue: { subscribe: jest.fn() },
}));
jest.mock('@/services/sync/replay-task-edits', () => ({ replayTaskEdits: jest.fn() }));

const session = { serverUrl: 'https://example.test', loginName: 'user', appPassword: 'test' };
const replay = jest.mocked(replayTaskEdits);
let networkChanged: (state: NetworkState) => void;
let appChanged: (state: AppStateStatus) => void;
let queueChanged: Parameters<typeof taskEditQueue.subscribe>[0];
const previousAppState = AppState.currentState;

beforeEach(() => {
  jest.useFakeTimers();
  jest.resetAllMocks();
  AppState.currentState = 'active';
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, listener) => {
    appChanged = listener;
    return { remove: jest.fn() };
  });
  jest.mocked(addNetworkStateListener).mockImplementation((listener) => {
    networkChanged = listener;
    return { remove: jest.fn() };
  });
  jest.mocked(getNetworkStateAsync).mockResolvedValue({ isConnected: false });
  jest.mocked(taskEditQueue.subscribe).mockImplementation((listener) => {
    queueChanged = listener;
    return jest.fn();
  });
  replay.mockResolvedValue({ status: 'complete', applied: 0 });
});

afterEach(() => {
  AppState.currentState = previousAppState;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function advance(ms: number) {
  return act(async () => jest.advanceTimersByTimeAsync(ms));
}

it('syncs on reconnect without a tap and only notifies the matching account', async () => {
  const notify = jest.fn();
  const other = jest.fn();
  const unsubscribe = subscribeAutomaticTaskSync(session, notify);
  const unsubscribeOther = subscribeAutomaticTaskSync({ ...session, loginName: 'other' }, other);
  replay.mockResolvedValueOnce({ status: 'complete', applied: 1 });
  await renderHook(() => useAutomaticTaskSync(session));
  await advance(1_000);
  expect(replay).not.toHaveBeenCalled();

  networkChanged({ isConnected: true, isInternetReachable: false });
  networkChanged({ isConnected: true });
  await advance(1_000);
  expect(replay).toHaveBeenCalledTimes(1);
  expect(replay).toHaveBeenCalledWith(session, expect.anything());
  expect(notify).toHaveBeenCalledWith({ status: 'complete', applied: 1, refreshList: true });
  expect(other).not.toHaveBeenCalled();
  unsubscribe();
  unsubscribeOther();
});

it('refreshes after reconnect and foreground return with an empty queue, but not on first load', async () => {
  const notify = jest.fn();
  const unsubscribe = subscribeAutomaticTaskSync(session, notify);
  jest.mocked(getNetworkStateAsync).mockResolvedValue({ isConnected: true });
  await renderHook(() => useAutomaticTaskSync(session));
  await advance(300);
  expect(notify).not.toHaveBeenCalled();

  queueChanged(session);
  await advance(300);
  expect(notify).not.toHaveBeenCalled();

  networkChanged({ isConnected: false });
  networkChanged({ isConnected: true });
  networkChanged({ isConnected: true });
  await advance(300);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenLastCalledWith({ status: 'complete', applied: 0, refreshList: true });

  appChanged('background');
  appChanged('active');
  await advance(300);
  expect(notify).toHaveBeenCalledTimes(2);
  expect(notify).toHaveBeenLastCalledWith({ status: 'complete', applied: 0, refreshList: true });
  unsubscribe();
});

it('does not refresh prematurely when replay needs to retry after reconnect', async () => {
  const notify = jest.fn();
  const unsubscribe = subscribeAutomaticTaskSync(session, notify);
  replay.mockResolvedValueOnce({
    status: 'failed',
    applied: 0,
    pendingId: 1,
    error: new CalDAVError('timeout', 'Timed out'),
  });
  await renderHook(() => useAutomaticTaskSync(session));
  networkChanged({ isConnected: true });
  await advance(300);
  expect(notify).not.toHaveBeenCalled();
  await advance(2_000);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledWith({ status: 'complete', applied: 0, refreshList: true });
  unsubscribe();
});

it('backs off after transient failure, stops on conflict, and checks again after discard', async () => {
  jest.mocked(getNetworkStateAsync).mockResolvedValue({ isConnected: true });
  replay
    .mockResolvedValueOnce({
      status: 'failed',
      applied: 0,
      pendingId: 1,
      error: new CalDAVError('timeout', 'Timed out'),
    })
    .mockResolvedValueOnce({ status: 'conflict', applied: 0, pendingId: 1, error: new Error() });
  await renderHook(() => useAutomaticTaskSync(session));
  await advance(300);
  expect(replay).toHaveBeenCalledTimes(1);
  await advance(1_999);
  expect(replay).toHaveBeenCalledTimes(1);
  await advance(30_000);
  expect(replay).toHaveBeenCalledTimes(2);
  queueChanged(session);
  await advance(300);
  expect(replay).toHaveBeenCalledTimes(3);
});

it('reports a non-retryable error so the UI can offer a manual retry', async () => {
  const notify = jest.fn();
  const unsubscribe = subscribeAutomaticTaskSync(session, notify);
  const failure = {
    status: 'failed' as const,
    applied: 0,
    pendingId: 1,
    error: new CalDAVError('unauthorized', 'Sign-in required'),
  };
  jest.mocked(getNetworkStateAsync).mockResolvedValue({ isConnected: true });
  replay.mockResolvedValueOnce(failure);
  await renderHook(() => useAutomaticTaskSync(session));
  await advance(60_000);
  expect(notify).toHaveBeenCalledWith(failure);
  expect(replay).toHaveBeenCalledTimes(1);
  unsubscribe();
});

it('waits for the foreground, aborts on pause and does not sync after sign-out', async () => {
  AppState.currentState = 'background';
  jest.mocked(getNetworkStateAsync).mockResolvedValue({ isConnected: true });
  let finish!: (result: Awaited<ReturnType<typeof replayTaskEdits>>) => void;
  replay.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { rerender } = await renderHook(
    ({ signedIn }: { signedIn: boolean }) => useAutomaticTaskSync(signedIn ? session : null),
    {
      initialProps: { signedIn: true },
    },
  );
  await advance(1_000);
  expect(replay).not.toHaveBeenCalled();
  appChanged('active');
  await advance(300);
  expect(replay).toHaveBeenCalledTimes(1);
  appChanged('background');
  expect(replay.mock.calls[0][1]?.aborted).toBe(true);
  await rerender({ signedIn: false });
  finish({ status: 'complete', applied: 0 });
  await advance(60_000);
  expect(replay).toHaveBeenCalledTimes(1);
});
