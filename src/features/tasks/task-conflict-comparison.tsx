import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import type { BasicTaskChange, TaskOccurrence, TaskTime } from '@/services/caldav';
import { TaskButton } from './task-controls';

type FieldValue = string | number | boolean | TaskTime | null;

function display(value: FieldValue): string {
  if (value === null || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Completed' : 'Open';
  if (typeof value !== 'object') return String(value);
  if (value.kind === 'zoned') return `${value.value} (${value.tzid})`;
  return value.value;
}

function differences(local: TaskOccurrence, server: TaskOccurrence) {
  const fields: {
    label: string;
    localValue: FieldValue;
    serverValue: FieldValue;
    change: BasicTaskChange | null;
  }[] = [
    {
      label: 'Title',
      localValue: local.summary,
      serverValue: server.summary,
      change: local.summary?.trim() ? { summary: local.summary } : null,
    },
    {
      label: 'Notes',
      localValue: local.notes,
      serverValue: server.notes,
      change: { notes: local.notes },
    },
    {
      label: 'Priority',
      localValue: local.priority,
      serverValue: server.priority,
      change: { priority: local.priority },
    },
    {
      label: 'Start',
      localValue: local.start,
      serverValue: server.start,
      change: { start: local.start },
    },
    { label: 'Due', localValue: local.due, serverValue: server.due, change: { due: local.due } },
    {
      label: 'Status',
      localValue: local.completed,
      serverValue: server.completed,
      change: {
        completed: local.completed,
        at: local.completedAt ? new Date(local.completedAt) : new Date(),
      },
    },
  ];
  return fields.filter(
    ({ localValue, serverValue }) => JSON.stringify(localValue) !== JSON.stringify(serverValue),
  );
}

export function TaskConflictComparison({
  local,
  server,
  busy,
  onApply,
}: {
  local: TaskOccurrence;
  server: TaskOccurrence;
  busy: boolean;
  onApply: (change: BasicTaskChange) => void;
}) {
  const colors = useAuthColors();
  const [selected, setSelected] = useState(new Set<string>());
  const fields = differences(local, server);
  if (fields.length === 0) {
    return (
      <Text style={{ color: colors.muted }}>
        The editable fields are already the same. You can discard the saved edit to keep the
        Nextcloud version.
      </Text>
    );
  }
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: colors.text }}>
        Select the local fields you want to use. Everything else stays as it is in Nextcloud.
      </Text>
      {fields.map(({ label, localValue, serverValue, change }) => (
        <View key={label} style={{ gap: 4 }}>
          <Text style={{ color: colors.text, fontWeight: '600' }}>{label}</Text>
          <Text style={{ color: colors.muted }}>Nextcloud: {display(serverValue)}</Text>
          <Pressable
            accessibilityRole="checkbox"
            accessibilityLabel={`Use local ${label}: ${display(localValue)}`}
            accessibilityState={{ checked: selected.has(label), disabled: busy || change === null }}
            disabled={busy || change === null}
            style={{ minHeight: 44, justifyContent: 'center' }}
            onPress={() =>
              setSelected((previous) => {
                const next = new Set(previous);
                if (!next.delete(label)) next.add(label);
                return next;
              })
            }
          >
            <Text style={{ color: selected.has(label) ? colors.action : colors.text }}>
              {selected.has(label) ? '☑' : '☐'} Local: {display(localValue)}
            </Text>
          </Pressable>
        </View>
      ))}
      <TaskButton
        label="Apply selected fields"
        disabled={busy || selected.size === 0}
        onPress={() =>
          onApply(
            Object.assign(
              {},
              ...fields.filter(({ label }) => selected.has(label)).map(({ change }) => change),
            ),
          )
        }
      />
    </View>
  );
}
