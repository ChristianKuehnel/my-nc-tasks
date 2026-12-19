import { Platform } from 'react-native';
import type { CalDAVCredentials, DavTask } from '@/services/caldav';
import { reconcileTaskReminders } from '@/services/notifications/task-reminders';
import { taskEntry } from './smart-views';

/** Call only with a complete, successful server snapshot. */
export async function reconcileListReminders(
  account: Pick<CalDAVCredentials, 'serverUrl' | 'loginName'>,
  listUrl: string,
  tasks: readonly DavTask[],
  previous: readonly DavTask[] | null,
  startedAt: number,
  signal?: AbortSignal,
): Promise<void> {
  if (Platform.OS !== 'ios' || signal?.aborted) return;
  const active = new Set(tasks.filter((task) => !taskEntry(task).completed).map(({ url }) => url));
  const known = new Set([...tasks, ...(previous ?? [])].map(({ url }) => url));
  await reconcileTaskReminders(
    { serverUrl: account.serverUrl, loginName: account.loginName, listUrl },
    {
      activeTaskUrls: [...active],
      inactiveTaskUrls: [...known].filter((url) => !active.has(url)),
      currentTasks: tasks.map((task) => ({
        url: task.url,
        active: active.has(task.url),
        payload: task.resource.serialize,
      })),
      startedAt,
      signal,
    },
  );
}
