import { Fragment, useState } from 'react';
import type { ReactNode } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { Group, GroupDivider, GroupRow, GroupSheet } from '@/components/grouped-controls';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import {
  readTaskRecurrence,
  type DavTask,
  type SimpleTaskRecurrence,
  type TaskMetadataChange,
  type TaskTime,
} from '@/services/caldav';
import { editBasicTask, editTaskRecurrence } from '@/services/caldav/vtodo';
import { TaskButton, TaskField } from './task-controls';
import { TaskIconButton } from './task-icon-button';
import { localDay, TaskTimeField } from './task-time-field';
import { taskDateLabel } from './task-date-label';

function sameTime(a: TaskTime | null, b: TaskTime | null): boolean {
  return (
    a?.kind === b?.kind &&
    a?.value === b?.value &&
    (a?.kind !== 'zoned' || (b?.kind === 'zoned' && a.tzid === b.tzid))
  );
}

const frequencies = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const;
const frequencyTitles = { DAILY: 'Daily', WEEKLY: 'Weekly', MONTHLY: 'Monthly', YEARLY: 'Yearly' };
const priorities = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

function priorityTitle(value: number) {
  if (value === 0) return 'None';
  if (value === 1) return '1 · Highest';
  if (value === 5) return '5 · Medium';
  if (value === 9) return '9 · Lowest';
  return String(value);
}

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
  listName,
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
  listName: string;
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
  const [priority, setPriority] = useState(entry.priority ?? 0);
  const [showPriority, setShowPriority] = useState(false);
  const [start, setStart] = useState(entry.start);
  const [due, setDue] = useState(entry.due);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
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
  if (priority !== (entry.priority ?? 0)) change.priority = priority || null;
  if (!sameTime(start, entry.start)) change.start = start;
  if (!sameTime(due, entry.due)) change.due = due;
  const dirty = Object.keys(change).length > 0;
  const canRepeat =
    writable && !offline && (recurrence.kind === 'simple' || recurrence.kind === 'none');

  function save() {
    if (change.start !== undefined || change.due !== undefined) {
      try {
        editBasicTask(task.resource.serialize(), change);
      } catch (error) {
        setScheduleError(error instanceof Error ? error.message : 'Check the start and due dates.');
        return;
      }
    }
    onSave(change);
  }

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
    setShowRepeat(false);
    onRepeat(rule, newStart);
  }

  return (
    <View style={{ gap: 16 }}>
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
            onPress={save}
          />
        )}
      </View>
      {editable ? (
        <Group>
          <TextInput
            accessibilityLabel="Title"
            placeholder="Title"
            placeholderTextColor={colors.muted}
            style={[styles.input, styles.summary, { color: colors.text }]}
            value={summary}
            onChangeText={setSummary}
            editable={!busy}
          />
          <GroupDivider />
          <TextInput
            accessibilityLabel="Notes"
            placeholder="Notes"
            placeholderTextColor={colors.muted}
            style={[styles.input, styles.notes, { color: colors.text }]}
            value={notes}
            onChangeText={setNotes}
            editable={!busy}
            multiline
          />
        </Group>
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
          {!!entry.notes && (
            <Group>
              <Text style={[styles.input, { color: colors.text }]}>{entry.notes}</Text>
            </Group>
          )}
        </>
      )}
      {(editable || start || due || reminder || canRepeat) && (
        <Group title="Schedule">
          {editable ? (
            <>
              <TaskTimeField
                label="Start"
                value={start}
                other={due}
                busy={busy}
                onChange={(time) => {
                  setStart(time);
                  setScheduleError(null);
                }}
              />
              <GroupDivider />
              <TaskTimeField
                label="Due"
                value={due}
                other={start}
                busy={busy}
                onChange={(time) => {
                  setDue(time);
                  setScheduleError(null);
                }}
              />
              {!!scheduleError && (
                <Text
                  accessibilityRole="alert"
                  style={[styles.validation, { color: colors.error }]}
                >
                  {scheduleError}
                </Text>
              )}
            </>
          ) : (
            <>
              {start && (
                <GroupRow label="Start" icon="calendar-outline" value={taskDateLabel(start)} />
              )}
              {start && due && <GroupDivider />}
              {due && <GroupRow label="Due" icon="calendar-outline" value={taskDateLabel(due)} />}
            </>
          )}
          {!!reminder && (
            <>
              {(editable || start || due) && <GroupDivider />}
              {reminder}
            </>
          )}
          {canRepeat && (
            <>
              {(editable || start || due || reminder) && <GroupDivider />}
              <GroupRow
                label="Repeat"
                accessibilityLabel="Repeat options"
                icon="repeat-outline"
                value={
                  recurrence.kind === 'simple'
                    ? frequencyTitles[recurrence.rule.frequency]
                    : 'Never'
                }
                disclosure
                disabled={busy || dirty}
                onPress={() => {
                  if (needsRepeatStart) setRepeatStart(defaultRepeatStart(entry.due));
                  setFrequency(recurrence.kind === 'simple' ? recurrence.rule.frequency : null);
                  setInterval(
                    recurrence.kind === 'simple' ? String(recurrence.rule.interval) : '1',
                  );
                  setRepeatError(null);
                  setShowRepeat(true);
                }}
              />
            </>
          )}
        </Group>
      )}
      <Group title="Organization">
        <GroupRow
          label="Priority"
          icon="flag-outline"
          value={priorityTitle(priority)}
          disclosure={editable}
          disabled={editable && busy}
          onPress={editable ? () => setShowPriority(true) : undefined}
        />
        <GroupDivider />
        {!dirty && movePicker ? (
          movePicker
        ) : (
          <GroupRow label="List" icon="list-outline" value={listName} />
        )}
        {!dirty && !!parentPicker && (
          <>
            <GroupDivider />
            {parentPicker}
          </>
        )}
      </Group>
      {!dirty && onAddSubtask && (
        <Group title="Subtasks">
          {showSubtask ? (
            <View style={styles.panel}>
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
              <GroupRow
                label="Cancel new subtask"
                tone="action"
                disabled={busy}
                onPress={() => setShowSubtask(false)}
              />
            </View>
          ) : (
            <GroupRow
              label="Add subtask"
              icon="add"
              tone="action"
              disabled={busy}
              onPress={() => setShowSubtask(true)}
            />
          )}
        </Group>
      )}
      {showPriority && editable && (
        <GroupSheet title="Priority" onClose={() => setShowPriority(false)}>
          <Group>
            {priorities.map((value) => (
              <Fragment key={value}>
                {value !== 0 && <GroupDivider />}
                <GroupRow
                  label={priorityTitle(value)}
                  selected={value === priority}
                  onPress={() => {
                    setPriority(value);
                    setShowPriority(false);
                  }}
                />
              </Fragment>
            ))}
          </Group>
        </GroupSheet>
      )}
      {showRepeat && !dirty && canRepeat && (
        <GroupSheet title="Repeat" closeLabel="Cancel" onClose={() => setShowRepeat(false)}>
          <Group>
            <GroupRow
              label="Do not repeat"
              selected={!frequency}
              onPress={() => setFrequency(null)}
            />
            {frequencies.map((value) => (
              <Fragment key={value}>
                <GroupDivider />
                <GroupRow
                  label={frequencyTitles[value]}
                  selected={value === frequency}
                  onPress={() => setFrequency(value)}
                />
              </Fragment>
            ))}
          </Group>
          {frequency && (
            <Group>
              {needsRepeatStart && (
                <TaskTimeField
                  label="Repeat start"
                  value={repeatStart}
                  other={entry.due}
                  busy={busy}
                  onChange={setRepeatStart}
                />
              )}
              <View style={styles.panel}>
                <TaskField label="Repeat interval" value={interval} onChangeText={setInterval} />
              </View>
            </Group>
          )}
          {repeatError && (
            <Text accessibilityRole="alert" style={{ color: colors.error }}>
              {repeatError}
            </Text>
          )}
          <Group>
            <GroupRow
              label="Save repeat rule"
              tone="action"
              disabled={busy || (!frequency && recurrence.kind === 'none')}
              onPress={saveRepeat}
            />
          </Group>
        </GroupSheet>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1, fontSize: 24, fontWeight: '600' },
  input: { paddingHorizontal: 14, paddingVertical: 12, fontSize: 17, minHeight: 44 },
  summary: { fontWeight: '600' },
  notes: { minHeight: 76, textAlignVertical: 'top' },
  panel: { padding: 14, gap: 8 },
  validation: { paddingHorizontal: 14, paddingBottom: 8 },
});
