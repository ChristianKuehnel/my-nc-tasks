import { useEffect, useRef, useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import type { CalDAVCalendar } from '@/services/caldav';
import type { PreparedTaskMove } from '@/services/caldav/tasks';
import { TaskButton } from './task-controls';

export function TaskMovePicker({
  busy,
  offline,
  load,
  prepareGroup,
  onMove,
}: {
  busy: boolean;
  offline: boolean;
  load: () => Promise<CalDAVCalendar[]>;
  prepareGroup?: (destination: CalDAVCalendar) => Promise<PreparedTaskMove[] | null>;
  onMove: (destination: CalDAVCalendar, group: PreparedTaskMove[] | null) => void;
}) {
  const colors = useAuthColors();
  const [choices, setChoices] = useState<CalDAVCalendar[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  async function open() {
    setLoading(true);
    setFailed(false);
    try {
      setChoices(await load());
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  async function confirmMove(destination: CalDAVCalendar) {
    setMoveError(null);
    setLoading(true);
    try {
      const group = (await prepareGroup?.(destination)) ?? null;
      if (!active.current) return;
      const name = destination.displayName;
      const message = group
        ? `Move this task and its ${group.length - 1} ${group.length === 2 ? 'subtask' : 'subtasks'} to “${name}”?`
        : offline
          ? `Move this task to “${name}” when Nextcloud is reachable again?`
          : `Move this task to “${name}”?`;
      Alert.alert(group ? 'Move task group?' : 'Move task?', message, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Move', onPress: () => onMove(destination, group) },
      ]);
    } catch (error) {
      if (active.current) {
        setMoveError(error instanceof Error ? error.message : 'Could not check the task group.');
      }
    } finally {
      if (active.current) setLoading(false);
    }
  }

  return (
    <View style={{ gap: 8 }}>
      <TaskButton
        label={choices ? 'Hide destination lists' : 'Move to another list'}
        disabled={busy || loading}
        onPress={() => (choices ? setChoices(null) : void open())}
      />
      {loading && (
        <Text style={{ color: colors.muted }}>
          {choices ? 'Checking the task group…' : 'Loading destination lists…'}
        </Text>
      )}
      {failed && (
        <Text accessibilityRole="alert" style={{ color: colors.error }}>
          Could not load destination lists. Try again when connected.
        </Text>
      )}
      {choices?.length === 0 && (
        <Text style={{ color: colors.muted }}>There are no other writable task lists.</Text>
      )}
      {moveError && (
        <Text accessibilityRole="alert" style={{ color: colors.error }}>
          {moveError}
        </Text>
      )}
      {choices?.map((destination) => (
        <TaskButton
          key={destination.url}
          label={destination.displayName}
          disabled={busy || loading}
          onPress={() => void confirmMove(destination)}
        />
      ))}
    </View>
  );
}
