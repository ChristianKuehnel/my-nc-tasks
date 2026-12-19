import { useState } from 'react';
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import {
  readTaskRecurrence,
  type DavTask,
  type SimpleTaskRecurrence,
  type TaskMetadataChange,
  type TaskTime,
} from '@/services/caldav';
import { editTaskRecurrence } from '@/services/caldav/vtodo';
import { TaskButton, TaskField } from './task-controls';
import { TaskIconButton } from './task-icon-button';
import { localDay, TaskTimeField } from './task-time-field';

function sameTime(a: TaskTime | null, b: TaskTime | null): boolean {
  return (
    a?.kind === b?.kind &&
    a?.value === b?.value &&
    (a?.kind !== 'zoned' || (b?.kind === 'zoned' && a.tzid === b.tzid))
  );
}

const frequencies = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const;

function defaultRepeatStart(due: TaskTime | null): TaskTime {
  const day = localDay();
  if (!due || due.kind === 'date') return { kind: 'date', value: day };
  return { ...due, value: `${day}T00:00:00${due.kind === 'utc' ? 'Z' : ''}` };
}

export function TaskEditor({
  task,
  writable,
  offline = false,
  localPreview = false,
  busy,
  onClose,
  onSave,
  onRepeat,
  parentPicker,
  movePicker,
  reminder,
  onAddSubtask,
}: {
  task: DavTask;
  writable: boolean;
  offline?: boolean;
  localPreview?: boolean;
  busy: boolean;
  onClose: () => void;
  onSave: (change: TaskMetadataChange) => void;
  onRepeat: (rule: SimpleTaskRecurrence | null, startIfMissing?: TaskTime) => void;
  parentPicker?: ReactNode;
  movePicker?: ReactNode;
  reminder?: ReactNode;
  onAddSubtask?: (title: string) => void;
}) {
  const colors = useAuthColors();
  const entry =
    task.resource.occurrences.find(({ recurrenceId }) => recurrenceId === null) ??
    task.resource.occurrences[0];
  const recurrence = readTaskRecurrence(task.resource.serialize());
  const needsRepeatStart = recurrence.kind === 'none' && recurrence.needsStart;
  const editable = writable && (recurrence.kind === 'none' || recurrence.kind === 'unavailable');
  const [summary, setSummary] = useState(entry.summary ?? '');
  const [notes, setNotes] = useState(entry.notes ?? '');
  const [priority, setPriority] = useState(entry.priority?.toString() ?? '');
  const [start, setStart] = useState(entry.start);
  const [due, setDue] = useState(entry.due);
  const [interval, setInterval] = useState(
    recurrence.kind === 'simple' ? String(recurrence.rule.interval) : '1',
  );
  const [frequency, setFrequency] = useState<SimpleTaskRecurrence['frequency'] | null>(
    recurrence.kind === 'simple' ? recurrence.rule.frequency : null,
  );
  const [showRepeat, setShowRepeat] = useState(false);
  const [repeatStart, setRepeatStart] = useState<TaskTime | null>(null);
  const [repeatError, setRepeatError] = useState<string | null>(null);
  const [showSubtask, setShowSubtask] = useState(false);
  const [subtaskTitle, setSubtaskTitle] = useState('');
  const change: TaskMetadataChange = {};
  if (summary !== (entry.summary ?? '')) change.summary = summary.trim();
  if (notes !== (entry.notes ?? '')) change.notes = notes || null;
  if (priority !== (entry.priority?.toString() ?? ''))
    change.priority = priority.trim() === '' ? null : Number(priority);
  if (!sameTime(start, entry.start)) change.start = start;
  if (!sameTime(due, entry.due)) change.due = due;
  const dirty = Object.keys(change).length > 0;

  function saveRepeat() {
    const rule = frequency ? { frequency, interval: Number(interval) } : null;
    const newStart = needsRepeatStart && rule ? (repeatStart ?? undefined) : undefined;
    try {
      editTaskRecurrence(task.resource.serialize(), rule, newStart);
    } catch (error) {
      setRepeatError(error instanceof Error ? error.message : 'Could not save the repeat rule.');
      return;
    }
    setRepeatError(null);
    onRepeat(rule, newStart);
  }

  return (
    <View style={{ gap: 12 }}>
      <View style={styles.header}>
        <TaskIconButton icon="back" label="Back to tasks" disabled={busy} onPress={onClose} />
        <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
          {editable ? 'Edit task' : entry.summary || 'Untitled task'}
        </Text>
        {editable && (
          <TaskIconButton
            icon="confirm"
            label="Save task"
            disabled={busy || !summary.trim() || !dirty}
            onPress={() => onSave(change)}
          />
        )}
      </View>
      {editable ? (
        <>
          <TaskField label="Title" value={summary} onChangeText={setSummary} />
          <TaskField label="Notes" value={notes} onChangeText={setNotes} multiline />
          <TaskField
            label="Priority (1 high–9 low, 0 none)"
            value={priority}
            onChangeText={setPriority}
          />
          <TaskTimeField label="Start" value={start} other={due} busy={busy} onChange={setStart} />
          <TaskTimeField label="Due" value={due} other={start} busy={busy} onChange={setDue} />
          <Text style={{ color: colors.muted }}>
            When both are set, use the same date or time type and choose Due after Start.
          </Text>
        </>
      ) : (
        <>
          {!localPreview && (
            <Text style={{ color: colors.muted }}>
              {!writable
                ? 'Read-only task'
                : recurrence.kind === 'unsupported'
                  ? 'Advanced recurrence · fields and repeat rule are read-only'
                  : offline
                    ? 'Recurring task · read-only offline'
                    : 'Recurring task · task fields are read-only'}
            </Text>
          )}
          {!!entry.notes && <Text style={{ color: colors.text }}>{entry.notes}</Text>}
          {entry.start && <Text style={{ color: colors.text }}>Start: {entry.start.value}</Text>}
          {entry.due && <Text style={{ color: colors.text }}>Due: {entry.due.value}</Text>}
          {localPreview && entry.priority !== null && (
            <Text style={{ color: colors.text }}>Priority: {entry.priority}</Text>
          )}
        </>
      )}
      {writable && !offline && (recurrence.kind === 'simple' || recurrence.kind === 'none') && (
        <>
          <TaskButton
            label={showRepeat ? 'Hide repeat options' : 'Repeat options'}
            disabled={busy || dirty}
            onPress={() => {
              if (!showRepeat && needsRepeatStart && !repeatStart) {
                setRepeatStart(defaultRepeatStart(entry.due));
              }
              setRepeatError(null);
              setShowRepeat(!showRepeat);
            }}
          />
          {showRepeat && !dirty && (
            <>
              {needsRepeatStart && (
                <TaskTimeField
                  label="Repeat start"
                  value={repeatStart}
                  other={entry.due}
                  busy={busy}
                  onChange={setRepeatStart}
                />
              )}
              <Text style={{ color: colors.text }}>Repeat: {frequency ?? 'None'}</Text>
              {frequencies.map((value) => (
                <TaskButton
                  key={value}
                  label={value.toLowerCase()}
                  disabled={busy}
                  onPress={() => setFrequency(value)}
                />
              ))}
              <TaskButton
                label="Do not repeat"
                disabled={busy}
                onPress={() => setFrequency(null)}
              />
              {frequency && (
                <TaskField label="Repeat interval" value={interval} onChangeText={setInterval} />
              )}
              {repeatError && (
                <Text accessibilityRole="alert" style={{ color: colors.error }}>
                  {repeatError}
                </Text>
              )}
              <TaskButton
                label="Save repeat rule"
                disabled={busy || (!frequency && recurrence.kind === 'none')}
                onPress={saveRepeat}
              />
            </>
          )}
        </>
      )}
      {!dirty && parentPicker}
      {!dirty && movePicker}
      {!dirty && onAddSubtask && (
        <View style={{ gap: 8 }}>
          <Text accessibilityRole="header" style={{ color: colors.text, fontWeight: '600' }}>
            Subtasks
          </Text>
          {showSubtask ? (
            <>
              <TaskField
                label="Subtask title"
                value={subtaskTitle}
                onChangeText={setSubtaskTitle}
              />
              <TaskButton
                label="Save subtask"
                disabled={busy || !subtaskTitle.trim()}
                onPress={() => onAddSubtask(subtaskTitle.trim())}
              />
              <TaskButton
                label="Cancel new subtask"
                disabled={busy}
                onPress={() => setShowSubtask(false)}
              />
            </>
          ) : (
            <TaskButton label="Add subtask" disabled={busy} onPress={() => setShowSubtask(true)} />
          )}
        </View>
      )}
      {reminder}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1, fontSize: 24, fontWeight: '600' },
});
