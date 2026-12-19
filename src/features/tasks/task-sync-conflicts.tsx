import { Alert, Text, View } from 'react-native';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import { parseVTodoResource } from '@/services/caldav/vtodo';
import type { QueuedTaskEdit } from '@/services/storage/task-edit-queue';
import { TaskButton } from './task-controls';

export function TaskSyncConflicts({
  edits,
  busy,
  onDiscard,
}: {
  edits: QueuedTaskEdit[];
  busy: boolean;
  onDiscard: (id: number) => void;
}) {
  const colors = useAuthColors();
  const conflicts = edits.filter(({ conflicted }) => conflicted === 1);
  if (conflicts.length === 0) return null;
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ color: colors.text, fontWeight: '600' }}>
        Sync conflicts ({conflicts.length})
      </Text>
      {conflicts.map((edit) => {
        const entry = readPendingTaskResource(edit)?.occurrences[0];
        const deletion = edit.kind === 'task-delete';
        return (
          <View key={edit.id} style={{ gap: 4, backgroundColor: colors.surface, padding: 8 }}>
            <Text style={{ color: colors.text }}>{entry?.summary || 'Untitled task'}</Text>
            <Text style={{ color: colors.error }}>
              {deletion
                ? 'Conflict · Could not delete this task safely. Check the current task and its subtasks.'
                : edit.baseEtag === null
                  ? 'Conflict · Could not create this task without risking an overwrite. Your new task is still saved here.'
                  : 'Conflict · The server task changed or is no longer writable. Your edit is still saved here.'}
            </Text>
            {entry && edit.baseEtag !== null && !deletion && (
              <Text style={{ color: colors.text }}>
                Status: {entry.completed ? 'Completed' : 'Open'}
              </Text>
            )}
            {!!entry?.notes && <Text style={{ color: colors.text }}>{entry.notes}</Text>}
            {entry?.start && <Text style={{ color: colors.text }}>Start: {entry.start.value}</Text>}
            {entry?.due && <Text style={{ color: colors.text }}>Due: {entry.due.value}</Text>}
            {entry?.priority != null && (
              <Text style={{ color: colors.text }}>Priority: {entry.priority}</Text>
            )}
            <TaskButton
              disabled={busy}
              label={deletion ? 'Discard deletion request' : 'Discard local edit'}
              onPress={() =>
                Alert.alert(
                  deletion ? 'Discard deletion request?' : 'Discard local edit?',
                  'This removes the saved change from this device without changing Nextcloud.',
                  [
                    { text: 'Cancel', style: 'cancel' },
                    {
                      text: 'Discard',
                      style: 'destructive',
                      onPress: () => onDiscard(edit.id),
                    },
                  ],
                )
              }
            />
          </View>
        );
      })}
    </View>
  );
}

export function readPendingTaskResource(edit: QueuedTaskEdit) {
  try {
    return parseVTodoResource(edit.payload);
  } catch {
    return null;
  }
}
