import { createHash } from 'node:crypto';
import * as notifications from 'expo-notifications';
import { createTaskReminders } from '@/services/notifications/task-reminders';

jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digestStringAsync: jest.fn(),
}));
jest.mock('expo-notifications', () => ({
  IosAuthorizationStatus: { PROVISIONAL: 3 },
  SchedulableTriggerInputTypes: { DATE: 'date' },
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(),
  getAllScheduledNotificationsAsync: jest.fn(),
  cancelScheduledNotificationAsync: jest.fn(),
}));

import { digestStringAsync } from 'expo-crypto';

const { readTaskReminder, removeTaskReminder, saveTaskReminder } = createTaskReminders(
  async () => notifications,
);

const key = {
  serverUrl: 'https://example.test',
  loginName: 'user',
  taskUrl: 'https://example.test/task.ics',
};
type Permission = Awaited<ReturnType<typeof notifications.getPermissionsAsync>>;
const allowed: Permission = {
  granted: true,
  canAskAgain: true,
  status: 'granted' as Permission['status'],
  expires: 'never',
};
const denied: Permission = { ...allowed, granted: false, status: 'denied' as Permission['status'] };
type Request = Parameters<typeof notifications.scheduleNotificationAsync>[0];

beforeEach(() => {
  jest.resetAllMocks();
  jest
    .mocked(digestStringAsync)
    .mockImplementation(async (_, value) => createHash('sha256').update(value).digest('hex'));
});

it('reuses the identifier to replace a reminder, reads it back and cancels it', async () => {
  const pending = new Map<string, Request>();
  jest.mocked(notifications.getPermissionsAsync).mockResolvedValue(allowed);
  jest.mocked(notifications.scheduleNotificationAsync).mockImplementation(async (request) => {
    pending.set(request.identifier!, request);
    return request.identifier!;
  });
  jest
    .mocked(notifications.getAllScheduledNotificationsAsync)
    .mockImplementation(
      async () =>
        [...pending.values()] as Awaited<
          ReturnType<typeof notifications.getAllScheduledNotificationsAsync>
        >,
    );
  jest.mocked(notifications.cancelScheduledNotificationAsync).mockImplementation(async (id) => {
    pending.delete(id);
  });
  const at = new Date(Date.now() + 120_000);
  const later = new Date(at.getTime() + 120_000);
  await saveTaskReminder(key, at, 'Water the plants');
  expect([...pending.values()][0].content.title).toBe('Water the plants');
  await saveTaskReminder(key, later, 'Water the seedlings');
  expect(pending.size).toBe(1);
  expect(await readTaskReminder(key)).toEqual(later);
  expect(await readTaskReminder({ ...key, loginName: 'other' })).toBeNull();
  expect([...pending.values()][0].content).toEqual({
    title: 'Water the seedlings',
    body: 'Task reminder',
    data: { remindAt: later.getTime() },
  });
  await removeTaskReminder(key);
  expect(await readTaskReminder(key)).toBeNull();
});

it.each([null, '   '])(
  'uses an untitled fallback for a missing or blank title (%p)',
  async (taskTitle) => {
    jest.mocked(notifications.getPermissionsAsync).mockResolvedValue(allowed);
    await saveTaskReminder(key, new Date(Date.now() + 120_000), taskTitle);
    expect(notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.objectContaining({ title: 'Untitled task' }) }),
    );
  },
);

it('does not schedule without permission or for a past instant', async () => {
  jest.mocked(notifications.getPermissionsAsync).mockResolvedValue(denied);
  jest.mocked(notifications.requestPermissionsAsync).mockResolvedValue(denied);
  await expect(saveTaskReminder(key, new Date(0), 'Water the plants')).rejects.toThrow(/future/);
  expect(notifications.getPermissionsAsync).not.toHaveBeenCalled();
  await expect(
    saveTaskReminder(key, new Date(Date.now() + 120_000), 'Water the plants'),
  ).rejects.toThrow(/Settings/);
  expect(notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
  expect(notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
});
