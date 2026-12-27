import DateTimePicker from '@react-native-community/datetimepicker';
import { useEffect, useState } from 'react';
import { AppState, Linking, Text, View } from 'react-native';
import { GroupRow } from '@/components/grouped-controls';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import {
  getTaskReminderDelivery,
  readTaskReminder,
  removeTaskReminder,
  saveTaskReminder,
  type TaskReminderDelivery,
} from '@/services/notifications/task-reminders';

const MINUTE = 60_000;
const deliveryMessages: Record<TaskReminderDelivery, string> = {
  denied: 'Notifications are turned off for this app in iPhone Settings.',
  quiet:
    'iOS delivers these reminders quietly to Notification Center, without a lock screen alert.',
  'lock-screen-off': 'Lock Screen alerts for this app are turned off in iPhone Settings.',
};

function nextMinute() {
  return new Date(Math.floor(Date.now() / MINUTE) * MINUTE + MINUTE);
}

export function TaskReminder({
  serverUrl,
  loginName,
  taskUrl,
  listUrl,
  taskTitle,
  completed,
  busy,
}: {
  serverUrl: string;
  loginName: string;
  taskUrl: string;
  listUrl: string;
  taskTitle: string | null;
  completed: boolean;
  busy: boolean;
}) {
  const colors = useAuthColors();
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [scheduled, setScheduled] = useState<Date | null>(null);
  const [selection, setSelection] = useState<{ minimum: Date; time: Date } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [delivery, setDelivery] = useState<TaskReminderDelivery | null>(null);
  const key = { serverUrl, loginName, taskUrl };

  useEffect(() => {
    if (open || working) return;
    let active = true;
    void readTaskReminder({ serverUrl, loginName, taskUrl })
      .then((current) => {
        if (active) setScheduled(current);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [open, working, serverUrl, loginName, taskUrl]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    async function refreshDelivery() {
      const current = await getTaskReminderDelivery().catch(() => null);
      if (active) setDelivery(current);
    }
    void refreshDelivery();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refreshDelivery();
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, [open]);

  async function run(action: () => Promise<void>) {
    if (busy || working) return;
    setWorking(true);
    setError(null);
    try {
      await action();
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Could not change the reminder.');
    } finally {
      setWorking(false);
    }
  }

  return (
    <View>
      <GroupRow
        label="Reminder"
        accessibilityLabel={completed ? 'Manage reminder' : 'Remind me'}
        icon="notifications-outline"
        value={
          scheduled
            ? scheduled.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
            : 'None'
        }
        disclosure
        expanded={open}
        disabled={busy || working}
        onPress={() =>
          open
            ? setOpen(false)
            : void run(async () => {
                const current = await readTaskReminder(key);
                setScheduled(current);
                const minimum = nextMinute();
                setSelection({
                  minimum,
                  time:
                    current && current >= minimum
                      ? current
                      : new Date(minimum.getTime() + 4 * MINUTE),
                });
                setOpen(true);
              })
        }
      />
      {open && selection && (
        <View style={{ gap: 8, paddingHorizontal: 14, paddingBottom: 8 }}>
          <Text style={{ color: colors.muted }}>
            {scheduled ? `Scheduled: ${scheduled.toLocaleString()}. ` : ''}
            This iPhone only.
            {completed ? ' Reopen this task to set a reminder.' : ''}
          </Text>
          {delivery && (
            <>
              <Text accessibilityLiveRegion="polite" style={{ color: colors.warning }}>
                {deliveryMessages[delivery]}
              </Text>
              <GroupRow
                label="Open iPhone Settings"
                tone="action"
                disabled={busy || working}
                onPress={() => void run(() => Linking.openSettings())}
              />
            </>
          )}
          {!completed && (
            <>
              <DateTimePicker
                accessibilityLabel="Reminder date and time"
                mode="datetime"
                display="compact"
                value={selection.time}
                minimumDate={selection.minimum}
                disabled={busy || working}
                onValueChange={(_, time) => setSelection({ ...selection, time })}
              />
              <GroupRow
                label="Save reminder"
                tone="action"
                disabled={busy || working}
                onPress={() =>
                  void run(async () => {
                    await saveTaskReminder({ ...key, listUrl }, selection.time, taskTitle);
                    setScheduled(selection.time);
                    setDelivery(await getTaskReminderDelivery().catch(() => null));
                  })
                }
              />
            </>
          )}
          {scheduled && (
            <GroupRow
              label="Remove reminder"
              tone="destructive"
              disabled={busy || working}
              onPress={() =>
                void run(async () => {
                  await removeTaskReminder(key);
                  setScheduled(null);
                })
              }
            />
          )}
        </View>
      )}
      {error && (
        <Text accessibilityRole="alert" style={{ color: colors.error, padding: 14 }}>
          {error}
        </Text>
      )}
    </View>
  );
}
