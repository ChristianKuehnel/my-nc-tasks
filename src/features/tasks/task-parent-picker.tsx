import { useState } from 'react';
import { Text, View } from 'react-native';
import { Group, GroupDivider, GroupRow, GroupSheet } from '@/components/grouped-controls';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import type { DavTask } from '@/services/caldav';
import { taskEntry } from './smart-views';
import { supportsParentLink, taskHierarchy } from './task-hierarchy';

export function TaskParentPicker({
  task,
  busy,
  load,
  onSelect,
}: {
  task: DavTask;
  busy: boolean;
  load: () => Promise<DavTask[]>;
  onSelect: (uid: string | null) => void;
}) {
  const colors = useAuthColors();
  const [choices, setChoices] = useState<DavTask[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = taskEntry(task);
  const links = current.relationships.filter(({ type }) => type === 'PARENT');

  async function open() {
    setLoading(true);
    setFailed(false);
    try {
      const tasks = await load();
      const { children } = taskHierarchy(tasks);
      const excluded = new Set([task.url]);
      const descendants = tasks.filter((candidate) => taskEntry(candidate).uid === current.uid);
      while (descendants.length) {
        const node = descendants.pop()!;
        excluded.add(node.url);
        for (const child of children.get(node) ?? []) descendants.push(child);
      }
      const counts = new Map<string, number>();
      for (const candidate of tasks) {
        const { uid } = taskEntry(candidate);
        counts.set(uid, (counts.get(uid) ?? 0) + 1);
      }
      setChoices(
        tasks.filter(
          (candidate) =>
            !excluded.has(candidate.url) &&
            counts.get(taskEntry(candidate).uid) === 1 &&
            supportsParentLink(candidate),
        ),
      );
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  return (
    <View>
      <GroupRow
        label="Parent task"
        icon="git-branch-outline"
        value={links.length ? 'Set' : 'None'}
        disclosure
        disabled={busy || loading}
        onPress={() => void open()}
      />
      {loading && <Text style={{ color: colors.muted, padding: 14 }}>Loading parent choices…</Text>}
      {failed && (
        <Text accessibilityRole="alert" style={{ color: colors.error, padding: 14 }}>
          Could not load parent choices. Try again when connected.
        </Text>
      )}
      {choices && (
        <GroupSheet title="Parent task" onClose={() => setChoices(null)}>
          <Group>
            <GroupRow
              label="No parent"
              selected={links.length === 0}
              disabled={busy || links.length === 0}
              onPress={() => {
                setChoices(null);
                onSelect(null);
              }}
            />
            {choices.map((candidate) => {
              const { uid, summary } = taskEntry(candidate);
              const isParent = links.length === 1 && links[0].uid === uid;
              return (
                <View key={candidate.url}>
                  <GroupDivider />
                  <GroupRow
                    label={summary || 'Untitled task'}
                    selected={isParent}
                    disabled={busy || isParent}
                    onPress={() => {
                      setChoices(null);
                      onSelect(uid);
                    }}
                  />
                </View>
              );
            })}
          </Group>
        </GroupSheet>
      )}
    </View>
  );
}
