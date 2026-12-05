import { useState } from 'react';
import { Text, View } from 'react-native';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import type { DavTask } from '@/services/caldav';
import { taskEntry } from './smart-views';
import { TaskButton } from './task-controls';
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
    <View style={{ gap: 8 }}>
      <TaskButton
        label={choices ? 'Hide parent choices' : 'Parent task'}
        disabled={busy || loading}
        onPress={() => (choices ? setChoices(null) : void open())}
      />
      {loading && <Text style={{ color: colors.muted }}>Loading parent choices…</Text>}
      {failed && (
        <Text accessibilityRole="alert" style={{ color: colors.error }}>
          Could not load parent choices. Try again when connected.
        </Text>
      )}
      {choices && (
        <>
          <TaskButton
            label="No parent"
            disabled={busy || links.length === 0}
            onPress={() => onSelect(null)}
          />
          {choices.map((candidate) => {
            const { uid, summary } = taskEntry(candidate);
            const isParent = links.length === 1 && links[0].uid === uid;
            return (
              <TaskButton
                key={candidate.url}
                label={`${summary || 'Untitled task'}${isParent ? ' · current parent' : ''}`}
                disabled={busy || isParent}
                onPress={() => onSelect(uid)}
              />
            );
          })}
        </>
      )}
    </View>
  );
}
