import { useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import type { CalDAVCalendar } from '@/services/caldav';
import { TaskButton } from './task-controls';

export function TaskMovePicker({
  busy,
  offline,
  load,
  onMove,
}: {
  busy: boolean;
  offline: boolean;
  load: () => Promise<CalDAVCalendar[]>;
  onMove: (destination: CalDAVCalendar) => void;
}) {
  const colors = useAuthColors();
  const [choices, setChoices] = useState<CalDAVCalendar[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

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

  return (
    <View style={{ gap: 8 }}>
      <TaskButton
        label={choices ? 'Hide destination lists' : 'Move to another list'}
        disabled={busy || loading}
        onPress={() => (choices ? setChoices(null) : void open())}
      />
      {loading && <Text style={{ color: colors.muted }}>Loading destination lists…</Text>}
      {failed && (
        <Text accessibilityRole="alert" style={{ color: colors.error }}>
          Could not load destination lists. Try again when connected.
        </Text>
      )}
      {choices?.length === 0 && (
        <Text style={{ color: colors.muted }}>There are no other writable task lists.</Text>
      )}
      {choices?.map((destination) => (
        <TaskButton
          key={destination.url}
          label={destination.displayName}
          disabled={busy}
          onPress={() =>
            Alert.alert(
              'Move task?',
              offline
                ? `Move this task to “${destination.displayName}” when Nextcloud is reachable again?`
                : `Move this task to “${destination.displayName}”?`,
              [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Move', onPress: () => onMove(destination) },
              ],
            )
          }
        />
      ))}
    </View>
  );
}
