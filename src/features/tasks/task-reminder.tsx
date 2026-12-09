import { useState } from 'react';
import { Text, View } from 'react-native';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import {
  formatReminderTime,
  parseReminderTime,
  readTaskReminder,
  removeTaskReminder,
  saveTaskReminder,
} from '@/services/notifications/task-reminders';
import { TaskButton, TaskField } from './task-controls';

export function TaskReminder({
  serverUrl,
  loginName,
  taskUrl,
  busy,
}: {
  serverUrl: string;
  loginName: string;
  taskUrl: string;
  busy: boolean;
}) {
  const colors = useAuthColors();
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [scheduled, setScheduled] = useState<Date | null>(null);
  const [time, setTime] = useState('');
  const [error, setError] = useState<string | null>(null);
  const key = { serverUrl, loginName, taskUrl };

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
    <View style={{ gap: 8 }}>
      <TaskButton
        label={open ? 'Hide reminder' : 'Remind me'}
        disabled={busy || working}
        onPress={() =>
          open
            ? setOpen(false)
            : void run(async () => {
                const current = await readTaskReminder(key);
                setScheduled(current);
                setTime(current ? formatReminderTime(current) : '');
                setOpen(true);
              })
        }
      />
      {open && (
        <>
          <Text style={{ color: colors.muted }}>
            {scheduled ? `Scheduled: ${formatReminderTime(scheduled)}. ` : ''}
            This iPhone only. Enter YYYY-MM-DD HH:mm in your local time.
          </Text>
          <TaskField label="Reminder time" value={time} onChangeText={setTime} />
          <TaskButton
            label="Save reminder"
            disabled={busy || working || !time.trim()}
            onPress={() =>
              void run(async () => {
                const date = parseReminderTime(time);
                if (!date) throw new Error('Enter a valid local date and time: YYYY-MM-DD HH:mm.');
                await saveTaskReminder(key, date);
                setScheduled(date);
                setTime(formatReminderTime(date));
              })
            }
          />
          {scheduled && (
            <TaskButton
              label="Remove reminder"
              disabled={busy || working}
              onPress={() =>
                void run(async () => {
                  await removeTaskReminder(key);
                  setScheduled(null);
                  setTime('');
                })
              }
            />
          )}
        </>
      )}
      {error && (
        <Text accessibilityRole="alert" style={{ color: colors.error }}>
          {error}
        </Text>
      )}
    </View>
  );
}
