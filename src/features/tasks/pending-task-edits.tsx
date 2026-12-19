import { Alert, Text, View } from 'react-native';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import { parseVTodoResource } from '@/services/caldav/vtodo';
import type { QueuedTaskEdit } from '@/services/storage/task-edit-queue';
import { TaskButton } from './task-controls';

export function PendingTaskEdits({
  edits,
  busy,
  onSync,
  onDiscard,
}: {
  edits: QueuedTaskEdit[];
  busy: boolean;
  onSync: () => void;
  onDiscard: (id: number) => void;
}) {
  const colors = useAuthColors();
  if (edits.length === 0) return null;
  const blocked = edits[0].conflicted === 1;
  const hasNewTasks = edits.some(({ baseEtag }) => baseEtag === null);
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ color: colors.text, fontWeight: '600' }}>
        {hasNewTasks ? 'Pending changes' : 'Pending edits'} ({edits.length})
      </Text>
      {edits.map((edit) => {
        const entry = readPendingTaskEntry(edit);
        return (
          <View key={edit.id} style={{ gap: 4, backgroundColor: colors.surface, padding: 8 }}>
            <Text style={{ color: colors.text }}>{entry?.summary || 'Untitled task'}</Text>
            <Text style={{ color: edit.conflicted ? colors.error : colors.muted }}>
              {edit.conflicted
                ? edit.baseEtag === null
                  ? 'Conflict · Could not create this task without risking an overwrite. Your new task is still saved here.'
                  : 'Conflict · The server task changed or is no longer writable. Your edit is still saved here.'
                : edit.baseEtag === null
                  ? 'New task · saved on this device · not synced'
                  : 'Saved on this device · not synced'}
            </Text>
            {edit.conflicted === 1 && (
              <>
                {entry && edit.baseEtag !== null && (
                  <Text style={{ color: colors.text }}>
                    Status: {entry.completed ? 'Completed' : 'Open'}
                  </Text>
                )}
                {!!entry?.notes && <Text style={{ color: colors.text }}>{entry.notes}</Text>}
                {entry?.start && (
                  <Text style={{ color: colors.text }}>Start: {entry.start.value}</Text>
                )}
                {entry?.due && <Text style={{ color: colors.text }}>Due: {entry.due.value}</Text>}
                {entry?.priority != null && (
                  <Text style={{ color: colors.text }}>Priority: {entry.priority}</Text>
                )}
                <TaskButton
                  disabled={busy}
                  label="Discard local edit"
                  onPress={() =>
                    Alert.alert(
                      'Discard local edit?',
                      'This removes the saved edit from this device without changing Nextcloud.',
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
              </>
            )}
          </View>
        );
      })}
      <TaskButton
        label={hasNewTasks ? 'Sync pending changes' : 'Sync pending edits'}
        disabled={busy || blocked}
        onPress={onSync}
      />
    </View>
  );
}

export function readPendingTaskEntry(edit: QueuedTaskEdit) {
  try {
    return parseVTodoResource(edit.payload).occurrences[0];
  } catch {
    return null;
  }
}
