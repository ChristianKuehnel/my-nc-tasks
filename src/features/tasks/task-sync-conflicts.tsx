import { useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import type { BasicTaskChange, CalDAVCalendar, DavTask, TaskOccurrence } from '@/services/caldav';
import { CalDAVError } from '@/services/caldav/http';
import { parseVTodoResource } from '@/services/caldav/vtodo';
import type { QueuedTaskEdit } from '@/services/storage/task-edit-queue';
import { TaskButton } from './task-controls';
import { TaskConflictComparison } from './task-conflict-comparison';
import { taskEntry } from './smart-views';

type ServerVersion = { calendar: CalDAVCalendar; task: DavTask };

function comparisonFailure(error: unknown): string {
  if (error instanceof CalDAVError) {
    switch (error.code) {
      case 'network':
      case 'timeout':
        return 'Couldn’t reach Nextcloud. Try the comparison again when connected.';
      case 'unauthorized':
      case 'forbidden':
        return 'Nextcloud did not grant write access to this task.';
      case 'not_found':
        return 'The original task or its list is no longer available in Nextcloud.';
      case 'conflict':
        return 'Could not verify the current task revision. Try the comparison again.';
      case 'bad_request':
        return 'The current task cannot be compared safely.';
    }
  }
  return 'Could not load the current task from Nextcloud. Your edit is still saved here.';
}

export function TaskSyncConflicts({
  edits,
  busy,
  onDiscard,
  onRetryGroup,
  loadCurrent,
  onResolve,
}: {
  edits: QueuedTaskEdit[];
  busy: boolean;
  onDiscard: (id: number) => void;
  onRetryGroup: (id: number) => void;
  loadCurrent: (edit: QueuedTaskEdit) => Promise<ServerVersion>;
  onResolve: (
    edit: QueuedTaskEdit,
    server: ServerVersion,
    change: BasicTaskChange,
  ) => Promise<void>;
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
        if (edit.kind === 'task-group-move') {
          return (
            <View key={edit.id} style={{ gap: 4, backgroundColor: colors.surface, padding: 8 }}>
              <Text style={{ color: colors.text }}>{entry?.summary || 'Untitled task group'}</Text>
              <Text style={{ color: colors.error }}>
                Group move paused. Some tasks may already be in the destination. Check both lists in
                Nextcloud before retrying. The app will check every task again.
              </Text>
              <TaskButton
                disabled={busy}
                label="Retry group move"
                onPress={() => onRetryGroup(edit.id)}
              />
            </View>
          );
        }
        const deletion = edit.kind === 'task-delete';
        const move = edit.kind === 'task-move';
        const discard = deletion
          ? 'Discard deletion request'
          : move
            ? 'Discard move request'
            : 'Discard local edit';
        return (
          <View key={edit.id} style={{ gap: 4, backgroundColor: colors.surface, padding: 8 }}>
            <Text style={{ color: colors.text }}>{entry?.summary || 'Untitled task'}</Text>
            <Text style={{ color: colors.error }}>
              {deletion
                ? 'Conflict · Could not delete this task safely. Check the current task and its subtasks.'
                : move
                  ? 'Conflict · Could not move this task safely. Check the source task and destination list.'
                  : edit.baseEtag === null
                    ? 'Conflict · Could not create this task without risking an overwrite. Your new task is still saved here.'
                    : 'Conflict · The server task changed or is no longer writable. Your edit is still saved here.'}
            </Text>
            {entry && edit.kind === 'basic-task-edit' && (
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
            {entry && edit.kind === 'basic-task-edit' && (
              <EditConflictReview
                key={`${edit.baseEtag}:${edit.id}`}
                local={entry}
                busy={busy}
                load={() => loadCurrent(edit)}
                apply={(server, change) => onResolve(edit, server, change)}
              />
            )}
            <TaskButton
              disabled={busy}
              label={discard}
              onPress={() =>
                Alert.alert(
                  `${discard}?`,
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

function EditConflictReview({
  local,
  busy,
  load,
  apply,
}: {
  local: TaskOccurrence;
  busy: boolean;
  load: () => Promise<ServerVersion>;
  apply: (server: ServerVersion, change: BasicTaskChange) => Promise<void>;
}) {
  const colors = useAuthColors();
  const [server, setServer] = useState<ServerVersion | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function compare() {
    setError(null);
    if (server) {
      setServer(null);
      return;
    }
    setLoading(true);
    try {
      const current = await load();
      if (taskEntry(current.task).uid !== local.uid) {
        setError('The task in Nextcloud no longer matches your saved edit.');
        return;
      }
      setServer(current);
    } catch (error) {
      setError(comparisonFailure(error));
    } finally {
      setLoading(false);
    }
  }

  return (
    <View style={{ gap: 8 }}>
      <TaskButton
        label={
          server
            ? 'Hide comparison'
            : loading
              ? 'Loading Nextcloud version…'
              : 'Compare with Nextcloud'
        }
        disabled={busy || loading}
        onPress={() => void compare()}
      />
      {error && (
        <Text accessibilityRole="alert" style={{ color: colors.error }}>
          {error}
        </Text>
      )}
      {server && (
        <TaskConflictComparison
          local={local}
          server={taskEntry(server.task)}
          busy={busy}
          onApply={(change) => {
            setError(null);
            void apply(server, change)
              .then(() => setServer(null))
              .catch(() => {
                setError('Could not apply the selected fields. The local change is still saved.');
              });
          }}
        />
      )}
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
