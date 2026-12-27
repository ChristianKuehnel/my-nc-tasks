import { useEffect, useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Group, GroupDivider, GroupRow, GroupSheet } from '@/components/grouped-controls';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import { discoverCalendars, listTasks } from '@/services/caldav';
import type { AuthSession } from '@/services/nextcloud/types';
import { TaskIconButton } from './task-icon-button';
import { taskDateLabel } from './task-date-label';
import {
  selectSmartTasks,
  taskEntry,
  type ListedTask,
  type SmartSort,
  type SmartView,
} from './smart-views';

export function SmartTasksScreen({
  session,
  view,
  onBack,
  onOpen,
}: {
  session: AuthSession;
  view: SmartView;
  onBack: () => void;
  onOpen: (item: ListedTask) => void;
}) {
  const colors = useAuthColors();
  const [sort, setSort] = useState<SmartSort>('Date');
  const [sortOpen, setSortOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ attempt: number; tasks: ListedTask[]; failed: number }>();
  const [error, setError] = useState<{ attempt: number }>();
  const busy = result?.attempt !== attempt && error?.attempt !== attempt;

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const { calendars } = await discoverCalendars(session);
        const readable = calendars.filter(({ isTaskList, canRead }) => isTaskList && canRead);
        const tasks: ListedTask[] = [];
        let failed = 0;
        for (let i = 0; active && i < readable.length; i += 3) {
          const batch = await Promise.allSettled(
            readable
              .slice(i, i + 3)
              .map(async (calendar) =>
                (await listTasks(session, calendar)).map((task) => ({ task, calendar })),
              ),
          );
          for (const group of batch) {
            if (group.status === 'fulfilled') tasks.push(...group.value);
            else failed++;
          }
        }
        if (active) setResult({ attempt, tasks, failed });
      } catch {
        if (active) setError({ attempt });
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [session, attempt]);

  const rows = selectSmartTasks(result?.tasks ?? [], view, sort, new Date());
  const refresh = () => setAttempt((value) => value + 1);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.groupBackground }}>
      <View style={styles.toolbar}>
        <TaskIconButton icon="back" label="Back to lists" onPress={onBack} />
        <View style={{ flex: 1 }} />
        <TaskIconButton icon="sort" label="Sort tasks" onPress={() => setSortOpen(true)} />
        <TaskIconButton icon="refresh" label="Refresh tasks" disabled={busy} onPress={refresh} />
      </View>
      <FlatList
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl refreshing={busy} onRefresh={refresh} tintColor={colors.tint} />
        }
        data={rows}
        keyExtractor={({ task }) => task.url}
        ItemSeparatorComponent={() => (
          <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.separator }} />
        )}
        ListHeaderComponent={
          <View style={styles.header}>
            <Text
              accessibilityRole="header"
              style={{ color: colors.text, fontSize: 34, fontWeight: '700' }}
            >
              {view}
            </Text>
            {busy && !result && (
              <Text accessibilityLiveRegion="polite" style={{ color: colors.muted }}>
                Loading tasks…
              </Text>
            )}
            {error?.attempt === attempt && (
              <Text accessibilityRole="alert" style={{ color: colors.error }}>
                Could not load task lists.
              </Text>
            )}
            {result?.attempt === attempt && result.failed > 0 && (
              <Text accessibilityRole="alert" style={{ color: colors.error }}>
                Some lists could not be loaded ({result.failed}).
              </Text>
            )}
          </View>
        }
        ListEmptyComponent={
          !busy && error?.attempt !== attempt && !result?.failed ? (
            <Text style={{ color: colors.muted }}>No matching tasks.</Text>
          ) : undefined
        }
        renderItem={({ item, index }) => {
          const entry = taskEntry(item.task);
          const title = entry.summary || 'Untitled task';
          const date = entry.due
            ? ` · Due ${taskDateLabel(entry.due)}`
            : entry.start
              ? ` · Starts ${taskDateLabel(entry.start)}`
              : '';
          return (
            <GroupRow
              label={title}
              accessibilityLabel={`Open ${title} from ${item.calendar.displayName}${entry.completed ? ', completed' : ''}`}
              subtitle={item.calendar.displayName + date}
              icon={entry.completed ? 'checkmark-circle-outline' : 'ellipse-outline'}
              disclosure
              onPress={() => onOpen(item)}
              style={[
                { backgroundColor: colors.groupSurface },
                index === 0 && styles.firstRow,
                index === rows.length - 1 && styles.lastRow,
              ]}
            />
          );
        }}
      />
      {sortOpen && (
        <GroupSheet title="Sort by" onClose={() => setSortOpen(false)}>
          <Group>
            {(['Date', 'Title', 'Priority'] as const).map((option, index) => (
              <View key={option}>
                {index > 0 && <GroupDivider />}
                <GroupRow
                  label={option}
                  accessibilityLabel={`Sort by ${option}`}
                  selected={sort === option}
                  onPress={() => {
                    setSort(option);
                    setSortOpen(false);
                  }}
                />
              </View>
            ))}
          </Group>
        </GroupSheet>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 16, paddingBottom: 16 },
  toolbar: { flexDirection: 'row', paddingHorizontal: 10 },
  header: { gap: 8, paddingBottom: 16 },
  firstRow: { borderTopStartRadius: 12, borderTopEndRadius: 12 },
  lastRow: { borderBottomStartRadius: 12, borderBottomEndRadius: 12 },
});
