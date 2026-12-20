import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import type { NotificationRequest } from 'expo-notifications';
import { CalDAVError } from '@/services/caldav/http';
import {
  reminderBindings,
  type ReminderBinding,
  type ReminderBindings,
  type ReminderMove,
} from './task-reminder-bindings';

type ReminderAccount = { serverUrl: string; loginName: string };
type ReminderKey = ReminderAccount & { taskUrl: string };
type ReminderList = ReminderAccount & { listUrl: string };
export type TaskReminderDelivery = 'denied' | 'quiet' | 'lock-screen-off';
type ReminderSnapshot = {
  activeTaskUrls: readonly string[];
  inactiveTaskUrls: readonly string[];
  startedAt: number;
  signal?: AbortSignal;
  currentTasks?: readonly { url: string; active: boolean; payload: () => string }[];
};
const REMINDER_PREFIX = 'task-reminder:';

function isReminderId(id: string): boolean {
  return id.startsWith(REMINDER_PREFIX) && /^[0-9a-f]{64}$/.test(id.slice(REMINDER_PREFIX.length));
}

async function identifier({ serverUrl, loginName, taskUrl }: ReminderKey) {
  const hash = await digestStringAsync(
    CryptoDigestAlgorithm.SHA256,
    JSON.stringify([serverUrl, loginName, taskUrl]),
  );
  return `${REMINDER_PREFIX}${hash}`;
}

function listKey({ serverUrl, loginName, listUrl }: ReminderList) {
  return digestStringAsync(
    CryptoDigestAlgorithm.SHA256,
    JSON.stringify(['list', serverUrl, loginName, listUrl]),
  );
}

function bodyHash(payload: string) {
  return digestStringAsync(CryptoDigestAlgorithm.SHA256, payload);
}

function movedBinding(binding: ReminderBinding, move: ReminderMove): ReminderBinding {
  return {
    notificationId: binding.notificationId,
    taskId: move.taskId,
    listId: move.listId,
    boundAt: Date.now(),
  };
}

export function createTaskReminders(
  load: () => Promise<typeof import('expo-notifications')> = () => import('expo-notifications'),
  bindings: ReminderBindings = reminderBindings,
) {
  let pendingScheduleChange = Promise.resolve();

  function serializeScheduleChange<T>(change: () => Promise<T>): Promise<T> {
    const result = pendingScheduleChange.then(change);
    pendingScheduleChange = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function getBindings(pending: NotificationRequest[]) {
    const ids = new Set(pending.map(({ identifier }) => identifier));
    const rows = await bindings.list();
    for (const row of rows) {
      if (!ids.has(row.notificationId)) await bindings.remove(row.notificationId);
    }
    return new Map(
      rows
        .filter(({ notificationId }) => ids.has(notificationId))
        .map((row) => [row.notificationId, row]),
    );
  }

  function taskId(request: NotificationRequest, saved: Map<string, ReminderBinding>) {
    return saved.get(request.identifier)?.taskId ?? request.identifier;
  }

  async function enableForegroundTaskReminders(): Promise<void> {
    const notifications = await load();
    notifications.setNotificationHandler({
      handleNotification: async ({ request }) => {
        const timestamp = request.content.data?.remindAt;
        const { trigger } = request;
        const isPush = trigger !== null && 'type' in trigger && trigger.type === 'push';
        // Expo Go's foreground handler passes the raw scoped ID, unlike
        // its pending-request API. Our own IDs never contain a slash.
        const id = request.identifier.slice(request.identifier.lastIndexOf('/') + 1);
        const isTaskReminder =
          isReminderId(id) &&
          !isPush &&
          typeof timestamp === 'number' &&
          Number.isFinite(timestamp);
        return {
          shouldShowBanner: isTaskReminder,
          shouldShowList: isTaskReminder,
          shouldPlaySound: isTaskReminder,
          shouldSetBadge: false,
        };
      },
    });
  }

  async function readTaskReminder(key: ReminderKey): Promise<Date | null> {
    return serializeScheduleChange(async () => {
      const notifications = await load();
      const id = await identifier(key);
      const pending = await notifications.getAllScheduledNotificationsAsync();
      const saved = await getBindings(pending);
      const timestamp = pending.find((request) => taskId(request, saved) === id)?.content.data
        ?.remindAt;
      return typeof timestamp === 'number' && Number.isFinite(timestamp)
        ? new Date(timestamp)
        : null;
    });
  }

  async function getTaskReminderDelivery(): Promise<TaskReminderDelivery | null> {
    const notifications = await load();
    const { ios } = await notifications.getPermissionsAsync();
    if (!ios) return null;
    const status = notifications.IosAuthorizationStatus;
    if (ios.status === status.DENIED) return 'denied';
    if (ios.status === status.PROVISIONAL) return 'quiet';
    if (
      (ios.status === status.AUTHORIZED || ios.status === status.EPHEMERAL) &&
      ios.allowsDisplayOnLockScreen === false
    )
      return 'lock-screen-off';
    return null;
  }

  function saveTaskReminder(
    key: ReminderKey & ReminderList,
    at: Date,
    taskTitle: string | null,
  ): Promise<void> {
    return serializeScheduleChange(() => scheduleTaskReminder(key, at, taskTitle));
  }

  async function scheduleTaskReminder(
    key: ReminderKey & ReminderList,
    at: Date,
    taskTitle: string | null,
  ): Promise<void> {
    const timestamp = at.getTime();
    if (!Number.isFinite(timestamp) || timestamp <= Date.now()) {
      throw new Error('Choose a time in the future.');
    }
    const notifications = await load();
    let permission = await notifications.getPermissionsAsync();
    const allowed = () =>
      permission.granted ||
      permission.ios?.status === notifications.IosAuthorizationStatus.PROVISIONAL;
    if (!allowed() && permission.canAskAgain)
      permission = await notifications.requestPermissionsAsync();
    if (!allowed()) throw new Error('Allow notifications in iPhone Settings to set a reminder.');
    const logicalId = await identifier(key);
    const reminderList = await listKey(key);
    const pending = await notifications.getAllScheduledNotificationsAsync();
    const saved = await getBindings(pending);
    if ([...saved.values()].some(({ move }) => move?.taskId === logicalId)) {
      throw new Error('Refresh the original and new task lists before setting a reminder here.');
    }
    const current = pending.find((request) => taskId(request, saved) === logicalId);
    let id = current?.identifier ?? logicalId;
    // A moved reminder may still use the original iOS identifier even when
    // another task now occupies its original URL.
    for (
      let suffix = 1;
      !current && pending.some(({ identifier }) => identifier === id);
      suffix++
    ) {
      id = `${REMINDER_PREFIX}${await bodyHash(`${logicalId}:${suffix}`)}`;
    }
    if (timestamp <= Date.now()) throw new Error('Choose a time in the future.');

    // iOS replaces a pending request with the same identifier. Do not cancel
    // first: a failed reschedule should not remove the previous reminder.
    if (id !== logicalId && !saved.has(id)) {
      await bindings.put({ notificationId: id, taskId: logicalId, listId: reminderList });
    }
    await notifications.scheduleNotificationAsync({
      identifier: id,
      content: {
        title: taskTitle?.trim() || 'Untitled task',
        body: 'Task reminder',
        data: { remindAt: timestamp, reminderList, savedAt: Date.now() },
      },
      trigger: { type: notifications.SchedulableTriggerInputTypes.DATE, date: at },
    });
  }

  function removeTaskReminder(key: ReminderKey): Promise<void> {
    return serializeScheduleChange(async () => {
      const id = await identifier(key);
      await cancelPending((pending, saved) =>
        pending.filter((request) => taskId(request, saved) === id),
      );
    });
  }

  // Keep the original iOS request; only its association with a task changes.
  // Persist the intent before MOVE so a process exit cannot detach the timer.
  function moveTaskWithReminder(
    source: ReminderKey & ReminderList,
    destinationListUrl: string,
    moveTask: (prepare: (taskUrl: string, payload: string) => Promise<void>) => Promise<string>,
  ): Promise<boolean> {
    return serializeScheduleChange(async () => {
      const notifications = await load();
      const sourceId = await identifier(source);
      let staged: ReminderBinding | undefined;
      let previous: ReminderBinding | undefined;
      let prepared = false;
      let movedUrl: string;

      try {
        movedUrl = await moveTask(async (destinationUrl, payload) => {
          prepared = true;
          const pending = await notifications.getAllScheduledNotificationsAsync();
          const saved = await getBindings(pending);
          const request = pending.find((item) => taskId(item, saved) === sourceId);
          if (!request) return;
          const destinationId = await identifier({ ...source, taskUrl: destinationUrl });
          if (pending.some((item) => taskId(item, saved) === destinationId)) {
            throw new Error('The destination already has an iPhone reminder at this address.');
          }
          previous = saved.get(request.identifier);
          staged = {
            notificationId: request.identifier,
            taskId: sourceId,
            listId: await listKey(source),
            move: {
              taskId: destinationId,
              listId: await listKey({ ...source, listUrl: destinationListUrl }),
              bodyHash: await bodyHash(payload),
              startedAt: Date.now(),
              sourceMissing: false,
              destinationMatches: false,
            },
          };
          await bindings.put(staged);
        });
      } catch (error) {
        if (
          staged &&
          error instanceof CalDAVError &&
          error.status &&
          [400, 401, 403, 404, 405, 409, 412, 423, 501].includes(error.status)
        ) {
          await (previous ? bindings.put(previous) : bindings.remove(staged.notificationId)).catch(
            () => undefined,
          );
        }
        throw error;
      }

      try {
        // A replay can confirm the old MOVE without sending another request.
        if (!prepared) {
          const pending = await notifications.getAllScheduledNotificationsAsync();
          const saved = await getBindings(pending);
          const destinationId = await identifier({ ...source, taskUrl: movedUrl });
          staged = [...saved.values()].find(
            (binding) => binding.taskId === sourceId && binding.move?.taskId === destinationId,
          );
        }
        if (staged?.move) {
          await bindings.put(movedBinding(staged, staged.move));
        }
      } catch {
        // The server move succeeded. The journal and original timer are
        // still present; complete snapshots can recover the association.
        return false;
      }
      return true;
    });
  }

  async function cancelPending(
    select: (
      pending: NotificationRequest[],
      saved: Map<string, ReminderBinding>,
    ) => NotificationRequest[] | Promise<NotificationRequest[]>,
    signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted) return;
    const notifications = await load();
    const pending = await notifications.getAllScheduledNotificationsAsync();
    if (signal?.aborted) return;
    const requests = pending.filter(({ identifier }) => isReminderId(identifier));
    if (requests.length === 0) return;
    const saved = await getBindings(requests);
    const matches = await select(requests, saved);
    if (signal?.aborted) return;
    const ids = new Set(matches.map(({ identifier }) => identifier));
    const results = await Promise.allSettled(
      [...ids].map(async (id) => {
        await notifications.cancelScheduledNotificationAsync(id);
        if (saved.has(id)) await bindings.remove(id);
      }),
    );
    if (results.some(({ status }) => status === 'rejected')) {
      throw new Error('Could not cancel all task reminders.');
    }
  }

  function clearPendingTaskReminders(): Promise<void> {
    return serializeScheduleChange(() => cancelPending((pending) => pending));
  }

  function clearListTaskReminders(
    key: ReminderList,
    savedTaskUrls: readonly string[],
  ): Promise<void> {
    return serializeScheduleChange(async () => {
      const scope = await listKey(key);
      const legacyIds = new Set(
        await Promise.all(savedTaskUrls.map((taskUrl) => identifier({ ...key, taskUrl }))),
      );
      await cancelPending((pending, saved) =>
        pending.filter((request) => {
          const binding = saved.get(request.identifier);
          if (binding?.move) return false;
          const tag = binding?.listId ?? request.content.data?.reminderList;
          return tag === scope || (tag === undefined && legacyIds.has(taskId(request, saved)));
        }),
      );
    });
  }

  function reconcileTaskReminders(key: ReminderList, snapshot: ReminderSnapshot): Promise<void> {
    return serializeScheduleChange(() =>
      cancelPending(async (pending, saved) => {
        const scope = await listKey(key);
        const candidates = pending.filter((request) => {
          const binding = saved.get(request.identifier);
          const tag = binding?.listId ?? request.content.data?.reminderList;
          return tag === scope || tag === undefined || binding?.move?.listId === scope;
        });
        if (candidates.length === 0) return [];
        const [activeIds, inactiveIds] = await Promise.all(
          [snapshot.activeTaskUrls, snapshot.inactiveTaskUrls].map(
            async (urls) =>
              new Set(await Promise.all(urls.map((taskUrl) => identifier({ ...key, taskUrl })))),
          ),
        );
        for (const binding of saved.values()) {
          const move = binding.move;
          if (
            !move ||
            !snapshot.currentTasks ||
            snapshot.startedAt <= move.startedAt ||
            snapshot.signal?.aborted
          )
            continue;

          if (scope === binding.listId) {
            const currentIds = await Promise.all(
              snapshot.currentTasks.map(({ url }) => identifier({ ...key, taskUrl: url })),
            );
            move.sourceMissing = !currentIds.includes(binding.taskId);
          } else if (scope === move.listId) {
            move.destinationMatches = false;
            for (const { url, active, payload } of snapshot.currentTasks) {
              if (!active) continue;
              if ((await identifier({ ...key, taskUrl: url })) !== move.taskId) continue;
              move.destinationMatches = (await bodyHash(payload())) === move.bodyHash;
              break;
            }
          } else {
            continue;
          }
          if (snapshot.signal?.aborted) return [];
          const updated =
            move.sourceMissing && move.destinationMatches ? movedBinding(binding, move) : binding;
          await bindings.put(updated);
          saved.set(binding.notificationId, updated);
        }
        return candidates.filter((request) => {
          const binding = saved.get(request.identifier);
          if (binding?.move) return false;
          const scopeId = binding?.listId ?? request.content.data?.reminderList;
          const savedAt = request.content.data?.savedAt;
          if (
            (binding?.boundAt ?? 0) >= snapshot.startedAt ||
            (typeof savedAt === 'number' && savedAt >= snapshot.startedAt)
          )
            return false;
          const id = taskId(request, saved);
          return scopeId === scope
            ? !activeIds.has(id)
            : scopeId === undefined && inactiveIds.has(id);
        });
      }, snapshot.signal),
    );
  }

  return {
    enableForegroundTaskReminders,
    readTaskReminder,
    getTaskReminderDelivery,
    saveTaskReminder,
    removeTaskReminder,
    moveTaskWithReminder,
    clearPendingTaskReminders,
    clearListTaskReminders,
    reconcileTaskReminders,
  };
}

export const {
  clearPendingTaskReminders,
  clearListTaskReminders,
  reconcileTaskReminders,
  enableForegroundTaskReminders,
  readTaskReminder,
  getTaskReminderDelivery,
  saveTaskReminder,
  removeTaskReminder,
  moveTaskWithReminder,
} = createTaskReminders();
