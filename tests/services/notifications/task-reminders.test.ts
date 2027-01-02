import { createHash } from 'node:crypto';
import * as notifications from 'expo-notifications';
import { createTaskReminders } from '@/services/notifications/task-reminders';
import { CalDAVError } from '@/services/caldav/http';
import type {
  ReminderBinding,
  ReminderBindings,
} from '@/services/notifications/task-reminder-bindings';

jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digestStringAsync: jest.fn(),
}));
jest.mock('expo-notifications', () => ({
  IosAuthorizationStatus: {
    NOT_DETERMINED: 0,
    DENIED: 1,
    AUTHORIZED: 2,
    PROVISIONAL: 3,
    EPHEMERAL: 4,
  },
  SchedulableTriggerInputTypes: { DATE: 'date', TIME_INTERVAL: 'timeInterval' },
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(),
  getAllScheduledNotificationsAsync: jest.fn(),
  cancelScheduledNotificationAsync: jest.fn(),
  setNotificationHandler: jest.fn(),
}));

import { digestStringAsync } from 'expo-crypto';

const rows = new Map<string, ReminderBinding>();
const bindings: ReminderBindings = {
  async list() {
    return [...rows.values()].map((row) => JSON.parse(JSON.stringify(row)) as ReminderBinding);
  },
  async put(binding) {
    rows.set(binding.notificationId, JSON.parse(JSON.stringify(binding)) as ReminderBinding);
  },
  async remove(id) {
    rows.delete(id);
  },
};

const {
  clearListTaskReminders,
  clearPendingTaskReminders,
  enableForegroundTaskReminders,
  getTaskReminderDelivery,
  readTaskReminder,
  reconcileTaskReminders,
  removeTaskReminder,
  moveTaskWithReminder,
  saveTaskReminder,
} = createTaskReminders(async () => notifications, bindings);

const key = {
  serverUrl: 'https://example.test',
  loginName: 'user',
  taskUrl: 'https://example.test/task.ics',
  listUrl: 'https://example.test/tasks/',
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
  rows.clear();
  jest.mocked(notifications.getAllScheduledNotificationsAsync).mockResolvedValue([]);
  jest
    .mocked(digestStringAsync)
    .mockImplementation(async (_, value) => createHash('sha256').update(value).digest('hex'));
});

it.each([
  'confirmed',
  'rejected',
  'response lost',
  'replay confirmed',
  'binding write failed',
] as const)('keeps one original timer through a task move when %s', async (outcome) => {
  const pending = new Map<string, notifications.NotificationRequest>();
  jest.mocked(notifications.getPermissionsAsync).mockResolvedValue(allowed);
  jest.mocked(notifications.scheduleNotificationAsync).mockImplementation(async (request) => {
    pending.set(request.identifier!, pendingRequest(request.identifier!, request.content.data));
    return request.identifier!;
  });
  jest
    .mocked(notifications.getAllScheduledNotificationsAsync)
    .mockImplementation(async () => [...pending.values()]);
  jest.mocked(notifications.cancelScheduledNotificationAsync).mockImplementation(async (id) => {
    pending.delete(id);
  });
  const at = new Date(Date.now() + 120_000);
  await saveTaskReminder(key, at, 'Water the plants');
  const original = [...pending.values()][0];
  const destination = {
    ...key,
    listUrl: 'https://example.test/other/',
    taskUrl: 'https://example.test/other/task.ics',
  };
  const payload = 'original task body';
  const move = moveTaskWithReminder(key, destination.listUrl, async (prepare) => {
    await prepare(destination.taskUrl, payload);
    expect(rows.size).toBe(1);
    if (outcome === 'rejected') throw new CalDAVError('conflict', 'Stale', 412);
    if (outcome === 'response lost' || outcome === 'replay confirmed') {
      throw new CalDAVError('network', 'No response');
    }
    if (outcome === 'binding write failed') {
      jest.spyOn(bindings, 'put').mockRejectedValueOnce(new Error('Storage unavailable'));
    }
    return destination.taskUrl;
  });
  if (outcome === 'rejected' || outcome === 'response lost' || outcome === 'replay confirmed') {
    await expect(move).rejects.toBeInstanceOf(CalDAVError);
  } else {
    await expect(move).resolves.toBe(outcome === 'confirmed');
  }

  // A fresh instance models a restart before the next list refresh.
  const restarted = createTaskReminders(async () => notifications, bindings);
  if (outcome === 'rejected') {
    expect(rows.size).toBe(0);
    expect(await restarted.readTaskReminder(key)).toEqual(at);
    expect(await restarted.readTaskReminder(destination)).toBeNull();
  } else {
    const startedAt = Date.now() + 100;
    if (outcome === 'replay confirmed') {
      await expect(
        restarted.moveTaskWithReminder(key, destination.listUrl, async () => destination.taskUrl),
      ).resolves.toBe(true);
      expect(await restarted.readTaskReminder(destination)).toEqual(at);
    } else if (outcome !== 'confirmed') {
      expect(await restarted.readTaskReminder(destination)).toBeNull();
      await restarted.reconcileTaskReminders(key, {
        startedAt,
        activeTaskUrls: [],
        inactiveTaskUrls: [key.taskUrl],
        currentTasks: [],
      });
      expect(await restarted.readTaskReminder(key)).toEqual(at);
      // A different resource at the destination does not recover the move.
      await restarted.reconcileTaskReminders(destination, {
        startedAt,
        activeTaskUrls: [destination.taskUrl],
        inactiveTaskUrls: [],
        currentTasks: [{ url: destination.taskUrl, active: true, payload: () => 'different task' }],
      });
      expect(await restarted.readTaskReminder(destination)).toBeNull();
    }
    await restarted.reconcileTaskReminders(destination, {
      startedAt,
      activeTaskUrls: [destination.taskUrl],
      inactiveTaskUrls: [],
      currentTasks: [{ url: destination.taskUrl, active: true, payload: () => payload }],
    });
    await restarted.reconcileTaskReminders(key, {
      startedAt,
      activeTaskUrls: [],
      inactiveTaskUrls: [key.taskUrl],
      currentTasks: [],
    });
    expect(await restarted.readTaskReminder(key)).toBeNull();
    expect(await restarted.readTaskReminder(destination)).toEqual(at);
  }
  expect([...pending.values()]).toEqual([original]);
  expect(notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
  // The single native request keeps its original absolute DATE trigger
  // (#171): a move rebinds the association, never reschedules delivery.
  expect(notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
    expect.objectContaining({
      trigger: { type: notifications.SchedulableTriggerInputTypes.DATE, date: at },
    }),
  );
  expect(notifications.cancelScheduledNotificationAsync).not.toHaveBeenCalled();
  await restarted.removeTaskReminder(outcome === 'rejected' ? key : destination);
  expect(notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith(original.identifier);
  jest.restoreAllMocks();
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
    data: {
      remindAt: later.getTime(),
      savedAt: expect.any(Number),
      reminderList: createHash('sha256')
        .update(JSON.stringify(['list', key.serverUrl, key.loginName, key.listUrl]))
        .digest('hex'),
    },
  });
  await removeTaskReminder(key);
  expect(await readTaskReminder(key)).toBeNull();
});

it('reconciles only old reminders for inactive tasks in the refreshed list', async () => {
  const pending: notifications.NotificationRequest[] = [];
  jest.mocked(notifications.getPermissionsAsync).mockResolvedValue(allowed);
  jest.mocked(notifications.scheduleNotificationAsync).mockImplementation(async (request) => {
    pending.push(pendingRequest(request.identifier!, request.content.data));
    return request.identifier!;
  });
  jest.mocked(notifications.getAllScheduledNotificationsAsync).mockResolvedValue(pending);
  const activeUrl = `${key.listUrl}active.ics`;
  const deletedUrl = `${key.listUrl}deleted.ics`;
  const legacyUrl = `${key.listUrl}legacy.ics`;
  const newUrl = `${key.listUrl}new.ics`;
  const legacyId = `task-reminder:${createHash('sha256')
    .update(JSON.stringify([key.serverUrl, key.loginName, legacyUrl]))
    .digest('hex')}`;
  const unknownId = `task-reminder:${'a'.repeat(64)}`;
  const at = new Date(Date.now() + 120_000);
  await saveTaskReminder({ ...key, taskUrl: activeUrl }, at, 'Active');
  await saveTaskReminder({ ...key, taskUrl: deletedUrl }, at, 'Deleted');
  await saveTaskReminder({ ...key, loginName: 'other', taskUrl: deletedUrl }, at, 'Other account');
  await saveTaskReminder({ ...key, taskUrl: newUrl }, at, 'New');
  const newRequest = pending[3];
  const startedAt = Number(newRequest.content.data?.savedAt);
  pending[1].content.data!.savedAt = startedAt - 1;
  pending.push(pendingRequest(legacyId), pendingRequest(unknownId));

  const snapshot = {
    activeTaskUrls: [activeUrl],
    inactiveTaskUrls: [legacyUrl],
    startedAt,
  };
  const controller = new AbortController();
  controller.abort();
  await reconcileTaskReminders(key, { ...snapshot, signal: controller.signal });
  expect(notifications.cancelScheduledNotificationAsync).not.toHaveBeenCalled();

  await reconcileTaskReminders(key, snapshot);
  expect(jest.mocked(notifications.cancelScheduledNotificationAsync).mock.calls).toEqual([
    [pending[1].identifier],
    [legacyId],
  ]);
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

it('schedules the chosen instant as the native DATE trigger (#171)', async () => {
  jest.mocked(notifications.getPermissionsAsync).mockResolvedValue(allowed);
  const at = new Date(Date.now() + 120_000);
  const later = new Date(at.getTime() + 60_000);
  await saveTaskReminder(key, at, 'Water the plants');
  await saveTaskReminder(key, later, 'Water the seedlings');
  // expo-notifications parses only `{ type: 'date', date }` into the native
  // absolute trigger; an object without `date` would deliver immediately.
  expect(
    jest
      .mocked(notifications.scheduleNotificationAsync)
      .mock.calls.map(([request]) => request.trigger),
  ).toEqual([
    { type: notifications.SchedulableTriggerInputTypes.DATE, date: at },
    { type: notifications.SchedulableTriggerInputTypes.DATE, date: later },
  ]);
});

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

it.each([
  [notifications.IosAuthorizationStatus.NOT_DETERMINED, false, null],
  [notifications.IosAuthorizationStatus.DENIED, false, 'denied'],
  [notifications.IosAuthorizationStatus.PROVISIONAL, null, 'quiet'],
  [notifications.IosAuthorizationStatus.AUTHORIZED, false, 'lock-screen-off'],
  [notifications.IosAuthorizationStatus.AUTHORIZED, null, null],
  [notifications.IosAuthorizationStatus.AUTHORIZED, true, null],
] as const)(
  'reports known iOS delivery settings (%s, %s)',
  async (status, lockScreen, expected) => {
    jest.mocked(notifications.getPermissionsAsync).mockResolvedValue({
      ...allowed,
      ios: {
        status,
        allowsDisplayInNotificationCenter: true,
        allowsDisplayOnLockScreen: lockScreen,
        allowsDisplayInCarPlay: null,
        allowsAlert: null,
        allowsBadge: null,
        allowsSound: null,
        allowsCriticalAlerts: null,
        alertStyle: 0,
        allowsPreviews: null,
        providesAppNotificationSettings: null,
        allowsAnnouncements: null,
      },
    });
    await expect(getTaskReminderDelivery()).resolves.toBe(expected);
    expect(notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  },
);

function pendingRequest(
  identifier: string,
  data?: Record<string, unknown>,
): notifications.NotificationRequest {
  return {
    identifier,
    content: {
      title: 'Water the plants',
      subtitle: null,
      body: 'Task reminder',
      image: null,
      categoryIdentifier: null,
      sound: 'default',
      threadIdentifier: null,
      data,
    },
    trigger: null,
  };
}

it('clears only task reminders, including a save still in progress when sign-out starts', async () => {
  const legacyId = `task-reminder:${'a'.repeat(64)}`;
  const pending = [pendingRequest(legacyId), pendingRequest('unrelated')];
  jest.mocked(notifications.getPermissionsAsync).mockResolvedValue(allowed);
  jest
    .mocked(notifications.scheduleNotificationAsync)
    .mockImplementation(async ({ identifier }) => {
      pending.push(pendingRequest(identifier!));
      return identifier!;
    });
  jest
    .mocked(notifications.getAllScheduledNotificationsAsync)
    .mockImplementation(async () => [...pending]);

  const saving = saveTaskReminder(key, new Date(Date.now() + 120_000), 'Water the plants');
  await Promise.all([saving, clearPendingTaskReminders()]);
  const [request] = jest.mocked(notifications.scheduleNotificationAsync).mock.calls[0];
  expect(notifications.cancelScheduledNotificationAsync).toHaveBeenCalledTimes(2);
  expect(notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith(legacyId);
  expect(notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith(request.identifier);
});

it('attempts every task reminder cancellation before reporting a failure', async () => {
  const ids = [`task-reminder:${'a'.repeat(64)}`, `task-reminder:${'b'.repeat(64)}`];
  jest
    .mocked(notifications.getAllScheduledNotificationsAsync)
    .mockResolvedValue(ids.map((id) => pendingRequest(id)));
  jest.mocked(notifications.cancelScheduledNotificationAsync).mockRejectedValueOnce(new Error());
  await expect(clearPendingTaskReminders()).rejects.toThrow('Could not cancel all task reminders.');
  expect(jest.mocked(notifications.cancelScheduledNotificationAsync).mock.calls).toEqual(
    ids.map((id) => [id]),
  );
});

it('clears only reminders tagged for the removed list and known untagged reminders', async () => {
  const pending: notifications.NotificationRequest[] = [];
  jest.mocked(notifications.getPermissionsAsync).mockResolvedValue(allowed);
  jest.mocked(notifications.scheduleNotificationAsync).mockImplementation(async (request) => {
    pending.push(pendingRequest(request.identifier!, request.content.data));
    return request.identifier!;
  });
  jest.mocked(notifications.getAllScheduledNotificationsAsync).mockResolvedValue(pending);
  const legacyUrl = `${key.listUrl}legacy.ics`;
  const legacyId = `task-reminder:${createHash('sha256')
    .update(JSON.stringify([key.serverUrl, key.loginName, legacyUrl]))
    .digest('hex')}`;
  const at = new Date(Date.now() + 120_000);
  await saveTaskReminder(key, at, 'Water the plants');
  await saveTaskReminder(
    {
      ...key,
      taskUrl: 'https://example.test/other/item.ics',
      listUrl: 'https://example.test/other/',
    },
    at,
    'Other list',
  );
  await saveTaskReminder({ ...key, loginName: 'other' }, at, 'Other account');
  pending.push(pendingRequest(legacyId), pendingRequest(`task-reminder:${'a'.repeat(64)}`));

  await clearListTaskReminders(key, [legacyUrl]);
  expect(notifications.cancelScheduledNotificationAsync).toHaveBeenCalledTimes(2);
  expect(notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith(
    pending[0].identifier,
  );
  expect(notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith(legacyId);
});

it('registers foreground presentation without requesting permissions or changing schedules', async () => {
  await enableForegroundTaskReminders();
  const [handler] = jest.mocked(notifications.setNotificationHandler).mock.calls[0];
  const payload: notifications.Notification = {
    date: 1_800_000_000_000,
    request: {
      identifier: `task-reminder:${'a'.repeat(64)}`,
      content: {
        title: 'Water the plants',
        subtitle: null,
        body: 'Task reminder',
        image: null,
        categoryIdentifier: null,
        sound: 'default',
        threadIdentifier: null,
        data: { remindAt: 1_800_000_000_000 },
      },
      trigger: {
        type: notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
        seconds: 120,
        repeats: false,
      },
    },
  };
  const presented = {
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  };
  await expect(handler!.handleNotification(payload)).resolves.toEqual(presented);
  const scopedRequest = {
    ...payload.request,
    identifier: String.raw`@example\/my-nc-tasks/${payload.request.identifier}`,
  };
  await expect(
    handler!.handleNotification({ ...payload, request: scopedRequest }),
  ).resolves.toEqual(presented);
  const ignored = {
    shouldShowBanner: false,
    shouldShowList: false,
    shouldPlaySound: false,
    shouldSetBadge: false,
  };
  const ignoredRequests: notifications.NotificationRequest[] = [
    { ...payload.request, identifier: 'other' },
    { ...scopedRequest, identifier: `${scopedRequest.identifier}-other` },
    { ...scopedRequest, identifier: `${scopedRequest.identifier}/other` },
    { ...payload.request, content: { ...payload.request.content, data: {} } },
    { ...payload.request, trigger: { type: 'push', payload: {} } },
  ];
  for (const request of ignoredRequests) {
    await expect(handler!.handleNotification({ ...payload, request })).resolves.toEqual(ignored);
  }
  expect(notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
});
