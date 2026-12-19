import { addNetworkStateListener, getNetworkStateAsync } from 'expo-network';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { CalDAVError } from '@/services/caldav/http';
import type { AuthSession } from '@/services/nextcloud/types';
import { taskEditQueue } from '@/services/storage/task-edit-queue';
import { replayTaskEdits, type ReplayResult } from '@/services/sync/replay-task-edits';

type Account = Pick<AuthSession, 'serverUrl' | 'loginName'>;
const listeners = new Set<(account: Account, result: ReplayResult) => void>();

function sameAccount(a: Account, b: Account) {
  return a.serverUrl === b.serverUrl && a.loginName === b.loginName;
}

export function subscribeAutomaticTaskSync(
  account: Account,
  listener: (result: ReplayResult) => void,
) {
  const notify = (syncedAccount: Account, result: ReplayResult) => {
    if (sameAccount(account, syncedAccount)) listener(result);
  };
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

function shouldRetry(error: unknown) {
  return (
    error instanceof CalDAVError &&
    (error.code === 'network' ||
      error.code === 'timeout' ||
      error.status === 429 ||
      (error.status !== undefined && error.status >= 500))
  );
}

export function useAutomaticTaskSync(session: AuthSession | null) {
  const { serverUrl, loginName, appPassword } = session ?? {};
  useEffect(() => {
    if (!serverUrl || !loginName || !appPassword) return;
    const account = { serverUrl, loginName };
    const credentials = { ...account, appPassword };
    let active = AppState.currentState === 'active';
    let connected = false;
    let disposed = false;
    let requested = false;
    let retryMs = 2_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running: AbortController | undefined;
    let update: ReplayResult | undefined;

    function publish() {
      if (disposed || !active || !connected || !update) return;
      const result = update;
      update = undefined;
      listeners.forEach((listener) => listener(account, result));
    }

    function schedule(delay: number) {
      if (disposed || !active || !connected || running || timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        const controller = new AbortController();
        running = controller;
        requested = false;
        void sync(controller);
      }, delay);
    }

    async function sync(controller: AbortController) {
      let retry = false;
      try {
        const result = await replayTaskEdits(credentials, controller.signal);
        retry =
          !controller.signal.aborted && result.status === 'failed' && shouldRetry(result.error);
        if (
          result.applied > 0 ||
          result.status === 'conflict' ||
          (result.status === 'failed' && !retry && !controller.signal.aborted)
        ) {
          update = result;
          publish();
        }
      } catch {
        // A queue storage failure must not become an unhandled rejection.
        // The next foreground/reconnection event or manual retry can try again.
      } finally {
        running = undefined;
        if (requested) schedule(300);
        else if (retry) {
          schedule(retryMs);
          retryMs = Math.min(retryMs * 2, 60_000);
        }
      }
    }

    function pause() {
      clearTimeout(timer);
      timer = undefined;
      running?.abort();
    }

    function request() {
      publish();
      requested = true;
      retryMs = 2_000;
      clearTimeout(timer);
      timer = undefined;
      schedule(300);
    }

    function updateConnection(value: boolean) {
      if (connected === value) return;
      connected = value;
      if (connected) request();
      else pause();
    }

    let receivedNetworkEvent = false;
    const network = addNetworkStateListener(({ isConnected }) => {
      receivedNetworkEvent = true;
      updateConnection(isConnected === true);
    });
    void getNetworkStateAsync()
      .then(({ isConnected }) => {
        if (!disposed && !receivedNetworkEvent) updateConnection(isConnected === true);
      })
      .catch(() => undefined);
    const app = AppState.addEventListener('change', (state) => {
      const foreground = state === 'active';
      if (active === foreground) return;
      active = foreground;
      if (active) request();
      else pause();
    });
    const unsubscribe = taskEditQueue.subscribe((changedAccount) => {
      if (sameAccount(account, changedAccount)) request();
    });

    return () => {
      disposed = true;
      pause();
      network.remove();
      app.remove();
      unsubscribe();
    };
  }, [serverUrl, loginName, appPassword]);
}
