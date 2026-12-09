import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';

type ReminderKey = { serverUrl: string; loginName: string; taskUrl: string };

async function identifier({ serverUrl, loginName, taskUrl }: ReminderKey) {
  const hash = await digestStringAsync(
    CryptoDigestAlgorithm.SHA256,
    JSON.stringify([serverUrl, loginName, taskUrl]),
  );
  return `task-reminder:${hash}`;
}

export function createTaskReminders(
  load: () => Promise<typeof import('expo-notifications')> = () => import('expo-notifications'),
) {
  async function readTaskReminder(key: ReminderKey): Promise<Date | null> {
    const notifications = await load();
    const id = await identifier(key);
    const pending = await notifications.getAllScheduledNotificationsAsync();
    const timestamp = pending.find((request) => request.identifier === id)?.content.data?.remindAt;
    return typeof timestamp === 'number' && Number.isFinite(timestamp) ? new Date(timestamp) : null;
  }

  async function saveTaskReminder(
    key: ReminderKey,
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
    if (timestamp <= Date.now()) throw new Error('Choose a time in the future.');

    // iOS replaces a pending request with the same identifier. Do not cancel
    // first: a failed reschedule should not remove the previous reminder.
    await notifications.scheduleNotificationAsync({
      identifier: await identifier(key),
      content: {
        title: taskTitle?.trim() || 'Untitled task',
        body: 'Task reminder',
        data: { remindAt: timestamp },
      },
      trigger: { type: notifications.SchedulableTriggerInputTypes.DATE, date: at },
    });
  }

  async function removeTaskReminder(key: ReminderKey): Promise<void> {
    const notifications = await load();
    await notifications.cancelScheduledNotificationAsync(await identifier(key));
  }
  return { readTaskReminder, saveTaskReminder, removeTaskReminder };
}

export const { readTaskReminder, saveTaskReminder, removeTaskReminder } = createTaskReminders();
