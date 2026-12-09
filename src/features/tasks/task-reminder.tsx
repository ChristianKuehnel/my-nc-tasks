import DateTimePicker from '@react-native-community/datetimepicker';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import {
  readTaskReminder,
  removeTaskReminder,
  saveTaskReminder,
} from '@/services/notifications/task-reminders';
import { TaskButton } from './task-controls';

const MINUTE = 60_000;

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
        label={open ? 'Hide reminder' : completed ? 'Manage reminder' : 'Remind me'}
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
        <>
          <Text style={{ color: colors.muted }}>
            {scheduled ? `Scheduled: ${scheduled.toLocaleString()}. ` : ''}
            This iPhone only.
            {completed ? ' Reopen this task to set a reminder.' : ''}
          </Text>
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
              <TaskButton
                label="Save reminder"
                disabled={busy || working}
                onPress={() =>
                  void run(async () => {
                    await saveTaskReminder({ ...key, listUrl }, selection.time, taskTitle);
                    setScheduled(selection.time);
                  })
                }
              />
            </>
          )}
          {scheduled && (
            <TaskButton
              label="Remove reminder"
              disabled={busy || working}
              onPress={() =>
                void run(async () => {
                  await removeTaskReminder(key);
                  setScheduled(null);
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
