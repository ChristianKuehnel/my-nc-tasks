import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import type { NotificationRequest } from 'expo-notifications';

type ReminderAccount = { serverUrl: string; loginName: string };
type ReminderKey = ReminderAccount & { taskUrl: string };
type ReminderList = ReminderAccount & { listUrl: string };
type ReminderSnapshot = {
  activeTaskUrls: readonly string[];
  inactiveTaskUrls: readonly string[];
  startedAt: number;
  signal?: AbortSignal;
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

export function createTaskReminders(
  load: () => Promise<typeof import('expo-notifications')> = () => import('expo-notifications'),
) {
  let pendingScheduleChange = Promise.resolve();

  function serializeScheduleChange(change: () => Promise<void>): Promise<void> {
    const result = pendingScheduleChange.then(change);
    pendingScheduleChange = result.catch(() => undefined);
    return result;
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
    await pendingScheduleChange;
    const notifications = await load();
    const id = await identifier(key);
    const pending = await notifications.getAllScheduledNotificationsAsync();
    const timestamp = pending.find((request) => request.identifier === id)?.content.data?.remindAt;
    return typeof timestamp === 'number' && Number.isFinite(timestamp) ? new Date(timestamp) : null;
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
    const id = await identifier(key);
    const reminderList = await listKey(key);
    if (timestamp <= Date.now()) throw new Error('Choose a time in the future.');

    // iOS replaces a pending request with the same identifier. Do not cancel
    // first: a failed reschedule should not remove the previous reminder.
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

  async function removeTaskReminder(key: ReminderKey): Promise<void> {
    const notifications = await load();
    await notifications.cancelScheduledNotificationAsync(await identifier(key));
  }

  async function cancelPending(
    select: (
      pending: NotificationRequest[],
    ) => NotificationRequest[] | Promise<NotificationRequest[]>,
    signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted) return;
    const notifications = await load();
    const pending = await notifications.getAllScheduledNotificationsAsync();
    if (signal?.aborted) return;
    const matches = await select(pending.filter(({ identifier }) => isReminderId(identifier)));
    if (signal?.aborted) return;
    const ids = new Set(matches.map(({ identifier }) => identifier));
    const results = await Promise.allSettled(
      [...ids].map(async (id) => notifications.cancelScheduledNotificationAsync(id)),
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
      await cancelPending((pending) =>
        pending.filter(({ identifier, content }) => {
          const tag = content.data?.reminderList;
          return tag === scope || (tag === undefined && legacyIds.has(identifier));
        }),
      );
    });
  }

  function reconcileTaskReminders(key: ReminderList, snapshot: ReminderSnapshot): Promise<void> {
    return serializeScheduleChange(() =>
      cancelPending(async (pending) => {
        if (pending.length === 0) return [];
        const scope = await listKey(key);
        const candidates = pending.filter(({ content }) => {
          const tag = content.data?.reminderList;
          const savedAt = content.data?.savedAt;
          return (
            (tag === scope || tag === undefined) &&
            !(typeof savedAt === 'number' && savedAt >= snapshot.startedAt)
          );
        });
        if (candidates.length === 0) return [];
        const [activeIds, inactiveIds] = await Promise.all(
          [snapshot.activeTaskUrls, snapshot.inactiveTaskUrls].map(
            async (urls) =>
              new Set(await Promise.all(urls.map((taskUrl) => identifier({ ...key, taskUrl })))),
          ),
        );
        return candidates.filter(({ identifier, content }) =>
          content.data?.reminderList === scope
            ? !activeIds.has(identifier)
            : inactiveIds.has(identifier),
        );
      }, snapshot.signal),
    );
  }

  return {
    enableForegroundTaskReminders,
    readTaskReminder,
    saveTaskReminder,
    removeTaskReminder,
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
  saveTaskReminder,
  removeTaskReminder,
} = createTaskReminders();
