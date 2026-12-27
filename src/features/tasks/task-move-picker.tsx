import { useEffect, useRef, useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { Group, GroupDivider, GroupRow, GroupSheet } from '@/components/grouped-controls';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import type { CalDAVCalendar } from '@/services/caldav';
import type { PreparedTaskMove } from '@/services/caldav/tasks';

export function TaskMovePicker({
  busy,
  offline,
  listName,
  load,
  prepareGroup,
  onMove,
}: {
  busy: boolean;
  offline: boolean;
  listName: string;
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
        {
          text: 'Move',
          onPress: () => {
            setChoices(null);
            onMove(destination, group);
          },
        },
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
    <View>
      <GroupRow
        label="List"
        accessibilityLabel="Move to another list"
        icon="list-outline"
        value={listName}
        disclosure
        disabled={busy || loading}
        onPress={() => {
          setMoveError(null);
          void open();
        }}
      />
      {loading && !choices && (
        <Text style={{ color: colors.muted, padding: 14 }}>Loading destination lists…</Text>
      )}
      {failed && (
        <Text accessibilityRole="alert" style={{ color: colors.error, padding: 14 }}>
          Could not load destination lists. Try again when connected.
        </Text>
      )}
      {choices && (
        <GroupSheet
          title="Move to another list"
          closeDisabled={loading}
          onClose={() => setChoices(null)}
        >
          {loading && <Text style={{ color: colors.muted }}>Checking the task group…</Text>}
          {choices.length === 0 && (
            <Text style={{ color: colors.muted }}>There are no other writable task lists.</Text>
          )}
          {moveError && (
            <Text accessibilityRole="alert" style={{ color: colors.error }}>
              {moveError}
            </Text>
          )}
          {!!choices.length && (
            <Group>
              {choices.map((destination, index) => (
                <View key={destination.url}>
                  {index > 0 && <GroupDivider />}
                  <GroupRow
                    label={destination.displayName}
                    disabled={busy || loading}
                    onPress={() => void confirmMove(destination)}
                  />
                </View>
              ))}
            </Group>
          )}
        </GroupSheet>
      )}
    </View>
  );
}
