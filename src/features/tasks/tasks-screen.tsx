import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputInstance,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppIcon } from '@/components/app-icon';
import { Group, GroupRow } from '@/components/grouped-controls';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import { assertSingleTask, editBasicTask, parseVTodoResource } from '@/services/caldav/vtodo';
import {
  createTask,
  createSubtask,
  deleteTask,
  discoverCalendars,
  listTasks,
  readTask,
  refreshTaskSnapshot,
  moveTask,
  taskRecurrenceOf,
  setTaskParent,
  updateTask,
  updateTaskRecurrence,
  type BasicTaskChange,
  type CalDAVCalendar,
  type DavTask,
  type FetchLike,
  type TaskMetadataChange,
} from '@/services/caldav';
import type { AuthSession } from '@/services/nextcloud/types';
import type { PreparedTaskMove, SavedTask, TaskSnapshot } from '@/services/caldav/tasks';
import { prepareTaskGroupMove } from '@/services/caldav/task-group-move';
import { moveTaskWithReminder, removeTaskReminder } from '@/services/notifications/task-reminders';
import { readCache } from '@/services/storage/read-cache';
import { CalDAVError } from '@/services/caldav/http';
import {
  queuedTaskAddresses,
  taskEditQueue,
  type QueuedTaskEdit,
} from '@/services/storage/task-edit-queue';
import { replayTaskEdits } from '@/services/sync/replay-task-edits';
import { TaskButton } from './task-controls';
import { TaskIconButton } from './task-icon-button';
import { TaskEditor } from './task-editor';
import { TaskReminder } from './task-reminder';
import { TaskSyncConflicts, readPendingTaskResource } from './task-sync-conflicts';
import { reconcileListReminders } from './reconcile-list-reminders';
import { subscribeAutomaticTaskSync } from './use-automatic-task-sync';
import { rowHierarchyActions, supportsParentLink, taskHierarchy } from './task-hierarchy';
import { taskEntry } from './smart-views';
import { TaskParentPicker } from './task-parent-picker';
import { TaskMovePicker } from './task-move-picker';
import { taskDateLabel } from './task-date-label';

function TaskRow({
  name,
  due,
  busy,
  completed,
  onOpen,
  onToggle,
  onDelete,
  subtasks,
  hierarchyActions = [],
}: {
  name: string;
  due?: string;
  busy: boolean;
  completed: boolean;
  onOpen: () => void;
  onToggle?: () => void;
  onDelete?: () => void;
  subtasks?: { expanded: boolean; done: number; total: number; toggle: () => void };
  hierarchyActions?: readonly { label: string; onPress: () => void }[];
}) {
  const colors = useAuthColors();
  const [menu, setMenu] = useState<'all' | 'delete' | 'hierarchy' | null>(null);
  const canDelete = !!onDelete;
  const canOrganize = hierarchyActions.length > 0;
  const expanded =
    (canDelete && (menu === 'all' || menu === 'delete')) ||
    (canOrganize && (menu === 'all' || menu === 'hierarchy'));
  // PanResponder.create is expensive; recreating it for every row on every
  // render made large lists sluggish (#210). The gesture config only depends
  // on these rarely changing values, so reuse it across renders.
  const swipe = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_, { dx, dy, moveX }) =>
          !busy &&
          Math.abs(dx) > 24 &&
          Math.abs(dx) > 2 * Math.abs(dy) &&
          (dx > 0 ? moveX - dx > 24 && (canOrganize || expanded) : canDelete || expanded),
        onPanResponderRelease: (_, { dx }) => {
          if (dx < -44) setMenu(canDelete ? 'delete' : null);
          if (dx > 44) setMenu(canOrganize ? 'hierarchy' : null);
        },
      }),
    [busy, canDelete, canOrganize, expanded],
  );
  return (
    <View
      {...swipe.panHandlers}
      style={[rowStyles.container, { borderTopColor: colors.separator }]}
    >
      <View style={rowStyles.row}>
        <Pressable
          accessibilityRole="checkbox"
          accessibilityLabel={onToggle ? `${completed ? 'Reopen' : 'Complete'} ${name}` : name}
          accessibilityState={{ checked: completed, disabled: busy || !onToggle }}
          disabled={busy || !onToggle}
          onPress={onToggle}
          style={rowStyles.iconTarget}
        >
          <View
            accessible={false}
            style={[
              rowStyles.circle,
              {
                borderColor: completed ? colors.action : colors.border,
                backgroundColor: completed ? colors.action : undefined,
              },
            ]}
          >
            {completed && <AppIcon name="checkmark" size={13} color={colors.actionText} />}
          </View>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open ${name}`}
          accessibilityHint={due ? `Due ${due}` : undefined}
          disabled={busy}
          onPress={onOpen}
          style={rowStyles.titleTarget}
        >
          <Text
            style={{
              color: completed ? colors.muted : colors.text,
              fontSize: 17,
              textDecorationLine: completed ? 'line-through' : 'none',
            }}
          >
            {name}
          </Text>
          {due && <Text style={{ color: colors.muted, fontSize: 13 }}>Due {due}</Text>}
        </Pressable>
        {subtasks && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${subtasks.expanded ? 'Hide' : 'Show'} subtasks for ${name}, ${subtasks.done} of ${subtasks.total} done`}
            accessibilityState={{ expanded: subtasks.expanded }}
            onPress={subtasks.toggle}
            style={rowStyles.iconTarget}
          >
            <Text style={{ color: colors.action }}>
              {subtasks.done}/{subtasks.total} {subtasks.expanded ? '⌄' : '›'}
            </Text>
          </Pressable>
        )}
        {(canDelete || canOrganize) && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${expanded ? 'Hide actions for' : 'Actions for'} ${name}`}
            accessibilityState={{ expanded }}
            disabled={busy}
            onPress={() => setMenu(expanded ? null : 'all')}
            style={rowStyles.iconTarget}
          >
            <AppIcon name="ellipsis-horizontal" size={19} color={colors.tint} />
          </Pressable>
        )}
      </View>
      {expanded && (
        <View style={rowStyles.actions}>
          {menu !== 'delete' &&
            hierarchyActions.map((action) => (
              <GroupRow
                key={action.label}
                label={action.label}
                accessibilityLabel={`${action.label} ${name}`}
                tone="action"
                disabled={busy}
                onPress={action.onPress}
              />
            ))}
          {onDelete && menu !== 'hierarchy' && (
            <GroupRow
              label="Delete"
              accessibilityLabel={`Delete ${name}`}
              tone="destructive"
              disabled={busy}
              onPress={onDelete}
            />
          )}
        </View>
      )}
    </View>
  );
}

const rowStyles = StyleSheet.create({
  container: { borderTopWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: 'row', alignItems: 'center' },
  iconTarget: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  circle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleTarget: { flex: 1, minHeight: 44, justifyContent: 'center', paddingVertical: 6 },
  actions: { paddingStart: 30, paddingBottom: 4 },
});

const headerStyles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1, fontSize: 28, fontWeight: '700' },
});

const quickAddStyles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 10,
    borderWidth: 1,
  },
  prefix: { paddingLeft: 12, fontSize: 17, fontWeight: '600' },
  input: { flex: 1, minHeight: 44, paddingLeft: 8, paddingRight: 12, fontSize: 17 },
});

const sectionStyles = StyleSheet.create({
  separator: {
    minHeight: 44,
    paddingHorizontal: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
});

const revealStyles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 8,
  },
});

type TaskNotice = { kind: 'warning' | 'error'; text: string };

/**
 * Rows beyond the first batch are revealed in later passes so a tap on a
 * large list paints immediately and the spinner can run while the rest
 * fills in (#210). A synchronous freeze cannot animate a spinner at all.
 */
const REVEAL_BATCH = 100;

/**
 * Debounce for the optimistic-completion reconciliation (#219): a short
 * pause after the last tap folds several parallel writes into a single
 * server refresh, while the overlay keeps the list showing every tap.
 */
export const OPTIMISTIC_RECONCILE_DELAY_MS = 1000;

export function TasksScreen({
  session,
  calendar,
  onBack,
  options,
  task: selected,
  onOpenTask,
  onEditorRefresh,
}: {
  session: AuthSession;
  calendar: CalDAVCalendar;
  onBack: () => void;
  options?: { fetchImpl?: FetchLike; timeoutMs?: number };
  task?: DavTask;
  onOpenTask?: (task: DavTask) => void;
  onEditorRefresh?: () => void;
}) {
  const colors = useAuthColors();
  const [taskSnapshot, setTaskSnapshot] = useState<TaskSnapshot | null>(null);
  const tasks = taskSnapshot?.tasks ?? null;
  const [completedExpanded, setCompletedExpanded] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  // Revealed batches restart for each structural change (subtree or
  // completed-section toggle), so the paint right after a toggle never shows
  // the stale, larger batch and a huge expansion fills in from batch one
  // while the spinner runs (#210).
  const [reveal, setReveal] = useState(() => ({
    collapsed,
    expanded: completedExpanded,
    batches: 1,
  }));
  const [title, setTitle] = useState('');
  const quickAddRef = useRef<TextInputInstance | null>(null);
  // busy = a user-triggered operation (run()) is in flight; refreshing = a
  // read-only list refresh (initial load or automatic sync) is in flight.
  // Only busy blocks interactions; refreshing keeps the UI fully usable (#210).
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(!selected);
  const [notice, setNotice] = useState<TaskNotice | null>(null);
  const [reminderCleanupFailed, setReminderCleanupFailed] = useState(false);
  const [stale, setStale] = useState(!selected);
  const [edits, setEdits] = useState<QueuedTaskEdit[] | null>(null);
  const [queueNotice, setQueueNotice] = useState<TaskNotice | null>(null);
  const [syncFailed, setSyncFailed] = useState(false);
  const [queueRevision, setQueueRevision] = useState(0);
  const [listRevision, setListRevision] = useState(0);
  const pending = useRef(false);
  // Optimistic completion (#219): a tap shows its target state immediately
  // and the write runs in the background, so rapid taps never land in a dead
  // window. Entries stay until the debounced reconciliation confirms them.
  const [optimistic, setOptimistic] = useState<ReadonlyMap<string, boolean>>(new Map());
  // Per-task write chains keep same-task taps ordered; distinct tasks write
  // in parallel.
  const optimisticWrites = useRef(new Map<string, Promise<void>>());
  const reconcileTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Always the latest reconciliation closure; the timer must not capture a
  // stale snapshot from an earlier render.
  const reconcileRef = useRef<() => void>(() => {});
  // The in-flight read-only refresh, so a user action can take it over (#210).
  const refreshController = useRef<AbortController | null>(null);
  const autoUpdate = useRef<boolean | null>(null);
  const reloadQueueAfterRefresh = useRef(false);
  const accept = useCallback(
    (
      snapshot: TaskSnapshot,
      previous: readonly DavTask[] | null,
      startedAt: number,
      signal?: AbortSignal,
    ) => {
      setTaskSnapshot(snapshot);
      setStale(false);
      setOptimistic((previous) => {
        if (previous.size === 0) return previous;
        const next = new Map(previous);
        for (const [url, target] of previous) {
          // Keep overlays for writes still in flight; drop them once this
          // snapshot agrees with the tap (or the task is gone) so the server
          // truth wins (#219).
          if (optimisticWrites.current.has(url)) continue;
          const task = snapshot.tasks.find((candidate) => candidate.url === url);
          if (task === undefined || taskEntry(task).completed === target) next.delete(url);
        }
        return next.size === previous.size ? previous : next;
      });
      if (reloadQueueAfterRefresh.current) {
        reloadQueueAfterRefresh.current = false;
        setQueueRevision((revision) => revision + 1);
      }
      void readCache.writeTaskSnapshot(session, calendar.url, snapshot, startedAt, signal);
      void reconcileListReminders(
        session,
        calendar.url,
        snapshot.tasks,
        previous,
        startedAt,
        signal,
      ).catch(() => {
        if (!signal?.aborted) setReminderCleanupFailed(true);
      });
    },
    [session, calendar.url],
  );
  useEffect(() => {
    reconcileRef.current = () => {
      void reconcileOptimisticWrites();
    };
  });
  useEffect(
    () => () => {
      if (reconcileTimer.current !== null) clearTimeout(reconcileTimer.current);
    },
    [],
  );
  useEffect(() => {
    let active = true;
    taskEditQueue.list(session).then(
      (items) => {
        if (active) setEdits(items);
      },
      () => {
        if (active)
          setQueueNotice({ kind: 'error', text: 'Could not open saved edits on this device.' });
      },
    );
    return () => {
      active = false;
    };
  }, [session, queueRevision]);

  const applyAutoUpdate = useCallback(() => {
    const refresh = autoUpdate.current;
    if (pending.current || refresh === null) return;
    autoUpdate.current = null;
    setQueueNotice(null);
    if (refresh) {
      reloadQueueAfterRefresh.current = true;
      setStale(true);
      setRefreshing(true);
      setListRevision((revision) => revision + 1);
    } else {
      setQueueRevision((revision) => revision + 1);
    }
  }, []);

  useEffect(() => {
    if (selected) return;
    return subscribeAutomaticTaskSync(session, (result) => {
      setSyncFailed(result.status === 'failed' && !isConnectionError(result.error));
      autoUpdate.current =
        autoUpdate.current === true || result.applied > 0 || result.refreshList === true;
      applyAutoUpdate();
    });
  }, [session, selected, applyAutoUpdate]);

  useEffect(() => {
    if (selected) return;
    const controller = new AbortController();
    refreshController.current = controller;
    // Mount starts with refreshing=true for lists, and every later re-run is
    // driven by applyAutoUpdate(), which sets refreshing beforehand.
    let active = true;
    const cached = calendar.canRead
      ? readCache.readTaskSnapshot(session, calendar.url).then((snapshot) => {
          if (active && snapshot !== null) setTaskSnapshot(snapshot);
          return snapshot;
        })
      : Promise.resolve(null);
    cached
      .then(async (snapshot) => {
        if (!active) return;
        const startedAt = Date.now();
        const fresh = await refreshTaskSnapshot(
          session,
          calendar,
          { ...options, signal: controller.signal },
          snapshot,
        );
        if (active) {
          accept(fresh, snapshot?.tasks ?? null, startedAt, controller.signal);
          setNotice(null);
        }
      })
      .catch((err: unknown) => {
        // A takeover by a user action (#210) owns the UI now and reports its
        // own outcome; the abandoned refresh must not surface an error.
        if (!active || controller.signal.aborted) return;
        if (isAccessError(err)) setTaskSnapshot(null);
        setNotice(taskFailure(err, true));
      })
      .finally(() => {
        if (active && refreshController.current === controller) {
          refreshController.current = null;
          setRefreshing(false);
        }
      });
    return () => {
      active = false;
      controller.abort();
      if (refreshController.current === controller) refreshController.current = null;
    };
  }, [accept, calendar, listRevision, options, selected, session]);

  const back = () => {
    if (pending.current) return;
    if (selected && stale) onEditorRefresh?.();
    onBack();
  };

  async function run(write?: () => Promise<unknown>, afterWrite?: () => void, local = false) {
    if (
      pending.current ||
      (write && !local && ((stale && !refreshing) || !calendar.canWrite || edits === null))
    )
      return;
    // A user action during a read-only refresh takes it over: abort the
    // background refresh and re-read the list after this run completes, so
    // taps never get silently swallowed while syncing (#210).
    const takeover = refreshController.current;
    refreshController.current = null;
    takeover?.abort();
    pending.current = true;
    setBusy(true);
    setNotice(null);
    let saved = false;
    let didRefresh = false;
    try {
      if (write) {
        const result = await write();
        if (result === 'write-skipped') return;
        const queued = result === 'queued-locally';
        saved = !local && !queued;
        afterWrite?.();
        if (queued) return;
      }
      if (selected) {
        onEditorRefresh?.();
        onBack();
      } else {
        didRefresh = true;
        setStale(true);
        const previous: TaskSnapshot<SavedTask> | null = taskSnapshot && {
          ...taskSnapshot,
          tasks: taskSnapshot.tasks.map((item) => ({
            ...item,
            syncRevision: comparisonRevision(item),
            etag: null,
          })),
        };
        const startedAt = Date.now();
        const fresh = await refreshTaskSnapshot(session, calendar, options, previous);
        accept(fresh, previous?.tasks ?? null, startedAt);
      }
    } catch (err) {
      setStale(true);
      if (isAccessError(err)) setTaskSnapshot(null);
      setNotice(taskFailure(err, didRefresh, saved));
    } finally {
      pending.current = false;
      setBusy(false);
      // A takeover cleared the background refresh's ownership; this run owns
      // the list state now, including its own post-write refresh.
      setRefreshing(false);
      applyAutoUpdate();
    }
  }

  // Offline staleness (no refresh running) keeps routing writes to the local
  // queue, but a read-only refresh must not strip row affordances or block
  // user actions: writes carry conditional revisions and the refresh is
  // aborted when an action takes over (#210).
  const canWrite = calendar.canWrite && (!stale || refreshing);
  const knownWritable = calendar.canWrite || calendar.cachedCanWrite === true;

  async function removeFinishedReminder(taskUrl: string) {
    if (Platform.OS !== 'ios') return;
    try {
      await removeTaskReminder({
        serverUrl: session.serverUrl,
        loginName: session.loginName,
        taskUrl,
      });
    } catch {
      // The server write has already succeeded. Still refresh the list.
      setReminderCleanupFailed(true);
    }
  }

  const editsByTask = new Map<string, QueuedTaskEdit>();
  for (const edit of edits ?? []) {
    for (const url of queuedTaskAddresses(edit)) editsByTask.set(url, edit);
  }
  const selectedEdit = selected && editsByTask.get(selected.url);
  const selectedRevision = selected && comparisonRevision(selected);
  const onlineEdit = !!selected?.etag && canWrite;
  const eligible =
    edits !== null &&
    !selectedEdit &&
    !!selectedRevision &&
    (onlineEdit || (selected?.etag === null && knownWritable));

  async function loadMoveDestinations() {
    let calendars: CalDAVCalendar[] | null = null;
    if (onlineEdit) {
      try {
        ({ calendars } = await discoverCalendars(session, options));
      } catch (error) {
        if (!isConnectionError(error)) throw error;
      }
    }
    calendars ??= await readCache.readLists(session);
    const origin = new URL(calendar.url).origin;
    return (calendars ?? []).filter(
      (candidate) =>
        candidate.url !== calendar.url &&
        new URL(candidate.url).origin === origin &&
        candidate.isTaskList &&
        candidate.canRead &&
        candidate.canWrite,
    );
  }

  async function loadGroupMove(task: DavTask, destination: CalDAVCalendar) {
    if (onlineEdit) {
      try {
        const current = await listTasks(session, calendar, options);
        return prepareTaskGroupMove(session, calendar, destination, task, current);
      } catch (error) {
        if (!isConnectionError(error)) throw error;
      }
    }
    const snapshot = await readCache.readTasks(session, calendar.url);
    const uid = taskEntry(task).uid;
    if (
      snapshot?.some(({ resource }) =>
        resource.occurrences.some(({ relationships }) =>
          relationships.some((link) => link.type === 'PARENT' && link.uid === uid),
        ),
      )
    ) {
      throw new Error('Connect to Nextcloud to check and move this task with its subtasks.');
    }
    return null;
  }

  function moveSelectedTask(
    task: DavTask,
    destination: CalDAVCalendar,
    group: PreparedTaskMove[] | null,
  ) {
    void run(
      async () => {
        const currentEdits = await taskEditQueue.list(session);
        if (currentEdits.some((edit) => queuedTaskAddresses(edit).includes(task.url))) {
          setEdits(currentEdits);
          setNotice({ kind: 'error', text: 'Sync this task’s saved change before moving it.' });
          return 'write-skipped';
        }
        if (group) {
          await taskEditQueue.enqueueGroupMove(session, calendar, group);
          return;
        }
        if (onlineEdit) {
          try {
            if (Platform.OS === 'ios') {
              const bound = await moveTaskWithReminder(
                {
                  serverUrl: session.serverUrl,
                  loginName: session.loginName,
                  taskUrl: task.url,
                  listUrl: calendar.url,
                },
                destination.url,
                (prepare) =>
                  moveTask(session, calendar, destination, task, options, (url, current) =>
                    prepare(url, current.resource.serialize()),
                  ),
              );
              if (!bound) {
                Alert.alert(
                  'Task moved',
                  'Your reminder is still scheduled. Its new list association will be checked when both lists refresh.',
                );
              }
            } else {
              await moveTask(session, calendar, destination, task, options);
            }
            return;
          } catch (error) {
            if (!isConnectionError(error)) throw error;
          }
        }
        await taskEditQueue.enqueueMove(
          session,
          { ...calendar, canWrite: knownWritable },
          destination,
          { ...task, etag: comparisonRevision(task) },
        );
      },
      undefined,
      !onlineEdit,
    );
  }

  async function saveEdit(change: TaskMetadataChange) {
    if (!selected || !selectedRevision || !eligible) return;
    const enqueue = () =>
      taskEditQueue.enqueue(
        session,
        { ...calendar, canWrite: knownWritable },
        { ...selected, etag: selectedRevision },
        change,
      );
    await run(
      async () => {
        if (onlineEdit) {
          try {
            await updateTask(session, calendar, selected, change, options);
            return;
          } catch (err) {
            if (!isConnectionError(err)) throw err;
          }
        }
        await enqueue();
      },
      undefined,
      !onlineEdit,
    );
  }

  function toggleCompletion(item: DavTask, revision: string, completed: boolean, online: boolean) {
    const change = { completed, at: new Date() };
    // A tap on a task that already carries an unresolved overlay (a write in
    // flight, or written but not reconciled yet) must re-read the task before
    // writing: the revision captured at tap time is stale by definition
    // (#219).
    const reread = optimistic.has(item.url);
    // The tap lands immediately: the overlay shows the target state right
    // away while the write runs in the background, so consecutive taps never
    // land in a dead window (#219).
    setOptimistic((previous) => new Map(previous).set(item.url, completed));
    setNotice(null);
    const previousWrite = optimisticWrites.current.get(item.url);
    const current: Promise<void> = (previousWrite ?? Promise.resolve())
      .catch(() => {
        // A failed predecessor write must not block this tap.
      })
      .then(() => writeCompletion(item, revision, change, completed, online, reread))
      .finally(() => {
        if (optimisticWrites.current.get(item.url) === current) {
          optimisticWrites.current.delete(item.url);
        }
      });
    optimisticWrites.current.set(item.url, current);
  }

  function revertOptimistic(url: string) {
    setOptimistic((previous) => {
      if (!previous.has(url)) return previous;
      const next = new Map(previous);
      next.delete(url);
      return next;
    });
  }

  function scheduleOptimisticReconcile() {
    if (reconcileTimer.current !== null) clearTimeout(reconcileTimer.current);
    reconcileTimer.current = setTimeout(
      () => reconcileRef.current(),
      OPTIMISTIC_RECONCILE_DELAY_MS,
    );
  }

  async function writeCompletion(
    item: DavTask,
    revision: string,
    change: BasicTaskChange,
    completed: boolean,
    online: boolean,
    reread: boolean,
  ) {
    if (online) {
      try {
        const target = reread ? await readTask(session, calendar, item.url, options) : item;
        await updateTask(session, calendar, target, change, options);
        if (completed) await removeFinishedReminder(item.url);
        // The overlay stays until the debounced reconciliation confirms it.
        scheduleOptimisticReconcile();
        return;
      } catch (error) {
        if (!isConnectionError(error)) {
          // The write was rejected (e.g. a conflicting revision): drop the
          // overlay, report it, and reconcile so the list shows server truth.
          revertOptimistic(item.url);
          setNotice(taskFailure(error, false));
          scheduleOptimisticReconcile();
          return;
        }
        setNotice(taskFailure(error, true));
      }
    } else if (notice?.kind === 'warning') {
      setNotice(notice);
    }
    // Offline or unreachable: the edit queue owns the change; its preview
    // takes over from the overlay once the queue state has reloaded.
    await taskEditQueue.enqueue(
      session,
      { ...calendar, canWrite: true },
      { ...item, etag: revision },
      change,
    );
    await showQueuedChange();
    revertOptimistic(item.url);
  }

  async function reconcileOptimisticWrites() {
    reconcileTimer.current = null;
    // A user action owns the list and refreshes it after its own write.
    if (pending.current) return;
    // Nothing left to reconcile: every overlay is confirmed or rolled back.
    if (optimisticWrites.current.size === 0 && optimistic.size === 0) return;
    // Take over a hung background refresh so its older snapshot cannot land
    // after the reconciled one (same pattern as run(), #210).
    const takeover = refreshController.current;
    refreshController.current = null;
    if (takeover) {
      takeover.abort();
      // The takeover owned the header's refreshing state; this silent
      // reconciliation shows no progress, so it must retire the spinner.
      setRefreshing(false);
    }
    const previous: TaskSnapshot<SavedTask> | null = taskSnapshot && {
      ...taskSnapshot,
      tasks: taskSnapshot.tasks.map((task) => ({
        ...task,
        syncRevision: comparisonRevision(task),
        etag: null,
      })),
    };
    const startedAt = Date.now();
    try {
      const fresh = await refreshTaskSnapshot(session, calendar, options, previous);
      accept(fresh, previous?.tasks ?? null, startedAt);
    } catch {
      // A background reconciliation fails silently; the next action or sync
      // pass retries, and the overlay keeps the list showing what the user
      // did in the meantime.
    }
  }

  async function showQueuedChange() {
    try {
      setEdits(await taskEditQueue.list(session));
    } catch {
      // Do not allow another write against a task whose queue state is unknown.
      setEdits(null);
      setQueueNotice({
        kind: 'error',
        text: 'Change saved on this device. Reopen this list to see it.',
      });
    }
    return 'queued-locally';
  }

  function removeTask(item: DavTask, revision: string, online: boolean) {
    void run(
      async () => {
        if (online) {
          try {
            await deleteTask(session, calendar, item, options);
            await removeFinishedReminder(item.url);
            return;
          } catch (error) {
            if (!isConnectionError(error)) throw error;
            setStale(true);
            setNotice(taskFailure(error, true));
          }
        } else if (notice?.kind === 'warning') {
          setNotice(notice);
        }
        await taskEditQueue.enqueueDeletion(
          session,
          { ...calendar, canWrite: true },
          { ...item, etag: revision },
        );
        return showQueuedChange();
      },
      undefined,
      !online,
    );
  }

  async function syncEdits() {
    setQueueNotice(null);
    await run(
      async () => {
        const result = await replayTaskEdits(session);
        setSyncFailed(result.status === 'failed');
        if (result.applied > 0) reloadQueueAfterRefresh.current = true;
        else setEdits(await taskEditQueue.list(session));
        if (result.status === 'failed') {
          setQueueNotice(
            isConnectionError(result.error)
              ? {
                  kind: 'warning',
                  text: 'Couldn’t reach Nextcloud. Your changes are saved on this device.',
                }
              : {
                  kind: 'error',
                  text: 'Could not finish syncing. Unsynced edits are still saved on this device.',
                },
          );
        }
      },
      undefined,
      true,
    );
  }

  async function updateConflict(id: number, retryGroup = false) {
    if (pending.current || busy) return;
    pending.current = true;
    setBusy(true);
    try {
      if (retryGroup) await taskEditQueue.retryGroupMove(session, id);
      else await taskEditQueue.discardConflict(session, id);
      setEdits(await taskEditQueue.list(session));
    } catch {
      setQueueNotice({
        kind: 'error',
        text: retryGroup ? 'Could not retry the group move.' : 'Could not discard the local edit.',
      });
    } finally {
      pending.current = false;
      setBusy(false);
      applyAutoUpdate();
    }
  }

  async function loadCurrentConflict(edit: QueuedTaskEdit) {
    const { calendars } = await discoverCalendars(session, options);
    const destination = calendars.find(({ url, isTaskList }) => url === edit.listUrl && isTaskList);
    if (!destination) throw new CalDAVError('not_found', 'The task list is no longer available.');
    if (!destination.canRead || !destination.canWrite) {
      throw new CalDAVError('forbidden', 'The task list is no longer writable.');
    }

    // Use the same calendar-data and ETag pair that list refresh uses, including
    // when the task is accessed through a Nextcloud share.
    const currentTasks = await listTasks(session, destination, options);
    const task = currentTasks.find(({ url }) => url === edit.taskUrl);
    if (!task) throw new CalDAVError('not_found', 'The task is no longer in this list.');
    if (!comparisonRevision(task)) {
      throw new CalDAVError('conflict', 'The task does not have a strong revision.');
    }
    try {
      assertSingleTask(task.resource.serialize());
    } catch {
      throw new CalDAVError('bad_request', 'This task cannot be edited as a single task.');
    }
    return { calendar: destination, task };
  }

  async function resolveEdit(
    edit: QueuedTaskEdit,
    server: { calendar: CalDAVCalendar; task: DavTask },
    change: BasicTaskChange,
  ) {
    if (pending.current || busy) throw new Error('Another task operation is in progress');
    pending.current = true;
    setBusy(true);
    try {
      await taskEditQueue.resolveEditConflict(session, edit, server.calendar, server.task, change);
      await showQueuedChange();
    } finally {
      pending.current = false;
      setBusy(false);
      applyAutoUpdate();
    }
  }

  const canAddLocally =
    tasks !== null &&
    (calendar.canWrite || calendar.cachedCanWrite === true) &&
    (notice?.kind === 'warning' || (!stale && calendar.cachedCanWrite === true));
  const newTaskTitle = title.trim();
  const addDisabled = busy || !newTaskTitle || edits === null || (!canWrite && !canAddLocally);
  const add = () => {
    if (addDisabled) return;
    void run(
      async () => {
        const uid = randomUUID();
        const at = new Date();
        if (canWrite) {
          try {
            await createTask(session, calendar, uid, newTaskTitle, at, options);
            return;
          } catch (error) {
            if (!isConnectionError(error)) throw error;
            setStale(true);
            setNotice(taskFailure(error, true));
          }
        }
        await taskEditQueue.enqueueCreation(
          session,
          { ...calendar, canWrite: true },
          uid,
          newTaskTitle,
          at,
        );
        if (!canWrite && notice?.kind === 'warning') setNotice(notice);
        try {
          setEdits(await taskEditQueue.list(session));
        } catch {
          setQueueNotice({
            kind: 'error',
            text: 'Task saved on this device. Reopen this list to see pending changes.',
          });
        }
        return 'queued-locally';
      },
      () => {
        // Clear the field and keep it focused so more tasks can be added in a row (#211).
        setTitle('');
        TextInput.State.focusTextInput(quickAddRef.current ?? undefined);
      },
      !canWrite,
    );
  };
  const openRows: ReactElement[] = [];
  const completedRows: ReactElement[] = [];
  const previews = new Map<string, DavTask>();
  const pendingRemovals = new Set<string>();
  for (const task of selected ? [selected] : (tasks ?? [])) {
    const edit = editsByTask.get(task.url);
    if (
      !edit ||
      edit.kind === 'task-group-move' ||
      edit.conflicted ||
      edit.baseEtag !== comparisonRevision(task)
    )
      continue;
    if (edit.kind === 'task-delete' || edit.kind === 'task-move') {
      if (edit.taskUrl === task.url) pendingRemovals.add(task.url);
      continue;
    }
    const resource = readPendingTaskResource(edit);
    if (resource) previews.set(task.url, { ...task, resource });
  }
  // Optimistic-completion overlay (#219): tapped tasks display their target
  // state until the server reconciliation confirms it, so the row moves
  // sections and re-labels immediately.
  const optimisticPreviews = useMemo(() => {
    const map = new Map<string, DavTask>();
    if (optimistic.size === 0) return map;
    for (const task of tasks ?? []) {
      const completed = optimistic.get(task.url);
      if (completed === undefined) continue;
      try {
        map.set(task.url, {
          ...task,
          resource: parseVTodoResource(
            editBasicTask(task.resource.serialize(), { completed, at: new Date(0) }),
          ),
        });
      } catch {
        // A task that cannot be edited locally keeps its stored state.
      }
    }
    return map;
  }, [optimistic, tasks]);
  const displayedTask = (task: DavTask) =>
    previews.get(task.url) ?? optimisticPreviews.get(task.url) ?? task;
  const savedUrls = new Set(tasks?.map(({ url }) => url));
  const localAdditions = [...editsByTask].flatMap(([url, edit]) => {
    if (edit.conflicted || savedUrls.has(url)) return [];
    const creation = edit.kind === 'task-create' && edit.listUrl === calendar.url;
    const arrival =
      edit.kind === 'task-move' &&
      edit.destinationListUrl === calendar.url &&
      edit.destinationTaskUrl === url;
    if (!creation && !arrival) return [];
    const resource = readPendingTaskResource(edit);
    return resource ? [{ url, etag: null, resource }] : [];
  });
  const visibleServerTasks = (tasks ?? []).filter(({ url }) => !pendingRemovals.has(url));
  const visibleTasks = [...visibleServerTasks, ...localAdditions];
  const parentsWithChildren = new Set(
    (tasks ?? []).flatMap(({ resource }) =>
      resource.occurrences.flatMap(({ uid, relationships }) =>
        relationships
          .filter((link) => link.type === 'PARENT' && link.uid !== uid)
          .map(({ uid }) => uid),
      ),
    ),
  );
  const isCompleted = (task: DavTask) => taskEntry(displayedTask(task)).completed;
  const hierarchy = taskHierarchy(visibleTasks, isCompleted);
  const hierarchyActions = rowHierarchyActions(
    localAdditions.length ? taskHierarchy(visibleServerTasks, isCompleted) : hierarchy,
  );
  const completedCount = visibleTasks.length - hierarchy.active.size;
  const stack = hierarchy.roots
    .map((item) => ({
      item,
      depth: 0,
      active: hierarchy.active.has(item),
    }))
    .reverse();
  while (stack.length) {
    const { item, depth, active } = stack.pop()!;
    const entry = taskEntry(displayedTask(item));
    const children = hierarchy.children.get(item) ?? [];
    const expanded = !collapsed.has(item.url);
    if (expanded) {
      for (let i = children.length - 1; i >= 0; i--) {
        stack.push({ item: children[i], depth: depth + 1, active });
      }
    }
    const name = entry.summary || 'Untitled task';
    // Cached per resource: the render pass must never re-parse task bodies (#210).
    const recurrence = taskRecurrenceOf(item.resource);
    const revision = comparisonRevision(item);
    const mutable =
      edits !== null &&
      !editsByTask.has(item.url) &&
      revision !== null &&
      (recurrence.kind === 'none' || recurrence.kind === 'unavailable');
    const basic = mutable && canWrite && item.etag === revision;
    const offlineWrite =
      !busy &&
      mutable &&
      knownWritable &&
      (notice?.kind === 'warning' || calendar.cachedCanWrite === true);
    const rows = active ? openRows : completedRows;
    rows.push(
      <View key={item.url} style={{ marginStart: Math.min(depth, 4) * 16 }}>
        <TaskRow
          hierarchyActions={
            basic
              ? hierarchyActions.get(item)?.map((hierarchyAction) => ({
                  label: hierarchyAction.label,
                  onPress: () =>
                    void run(
                      () =>
                        setTaskParent(session, calendar, item, hierarchyAction.parentUid, options),
                      () => {
                        if (hierarchyAction.parentUid === null) return;
                        const parent = tasks?.find(
                          (task) => taskEntry(task).uid === hierarchyAction.parentUid,
                        );
                        if (parent)
                          setCollapsed((previous) => {
                            const next = new Set(previous);
                            next.delete(parent.url);
                            return next;
                          });
                      },
                    ),
                }))
              : undefined
          }
          subtasks={
            children.length
              ? {
                  expanded,
                  total: children.length,
                  done: children.filter(isCompleted).length,
                  toggle: () =>
                    setCollapsed((previous) => {
                      const next = new Set(previous);
                      if (!next.delete(item.url)) next.add(item.url);
                      return next;
                    }),
                }
              : undefined
          }
          name={name}
          /* Only a user operation in flight disables rows; a read-only refresh
             keeps them tappable, and a run() list refresh keeps “open” safe
             because opening does not go through run() (#210). */
          busy={busy && !stale}
          completed={isCompleted(item)}
          onOpen={() => {
            const saved: SavedTask = {
              ...item,
              etag: null,
              syncRevision: comparisonRevision(item),
            };
            onOpenTask?.(stale || calendar.cachedCanWrite ? saved : item);
          }}
          due={entry.due ? taskDateLabel(entry.due) : undefined}
          onToggle={
            (basic || offlineWrite) && revision !== null
              ? () => toggleCompletion(item, revision, !entry.completed, basic)
              : undefined
          }
          onDelete={
            (basic || offlineWrite) && revision !== null && !parentsWithChildren.has(entry.uid)
              ? () =>
                  Alert.alert(
                    'Delete task?',
                    basic
                      ? `Remove “${name}” from this list?`
                      : `Remove “${name}” when Nextcloud is reachable again?`,
                    [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Delete',
                        style: 'destructive',
                        onPress: () => removeTask(item, revision, basic),
                      },
                    ],
                  )
              : undefined
          }
        />
      </View>,
    );
  }

  // Progressive reveal (#210): only the first revealedCount rows are mounted;
  // later passes add more batches until the visible set is complete.
  const rowsToShow = openRows.length + (completedExpanded ? completedRows.length : 0);
  const structureChanged = reveal.collapsed !== collapsed || reveal.expanded !== completedExpanded;
  const revealedCount = Math.min(
    rowsToShow,
    (structureChanged ? 1 : reveal.batches) * REVEAL_BATCH,
  );
  useEffect(() => {
    if (revealedCount >= rowsToShow) return;
    const timer = setTimeout(
      () =>
        setReveal({
          collapsed,
          expanded: completedExpanded,
          batches: (structureChanged ? 1 : reveal.batches) + 1,
        }),
      0,
    );
    return () => clearTimeout(timer);
  }, [revealedCount, rowsToShow, structureChanged, collapsed, completedExpanded, reveal.batches]);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.groupBackground }}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={{ padding: 20, gap: 12 }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          {!selected && (
            <View style={headerStyles.row}>
              <TaskIconButton
                icon="back"
                label="Back to lists"
                disabled={busy && !stale}
                onPress={back}
              />
              <Text accessibilityRole="header" style={[headerStyles.title, { color: colors.text }]}>
                {calendar.displayName}
              </Text>
              <TaskIconButton
                icon="refresh"
                label="Refresh tasks"
                disabled={busy || refreshing}
                busy={busy || refreshing}
                onPress={() => void run()}
              />
            </View>
          )}
          {!knownWritable && <Text style={{ color: colors.muted }}>Read-only list</Text>}
          {/* Gated with !busy/!refreshing: the sync progress spinner lives in
              the header, and this line must not flash while a refresh is in
              flight (#210). */}
          {!selected &&
            stale &&
            !busy &&
            !refreshing &&
            tasks !== null &&
            notice?.kind !== 'warning' && (
              <Text style={{ color: colors.muted }}>Showing saved tasks</Text>
            )}
          {notice && <Notice notice={notice} hasSnapshot={tasks !== null} />}
          {reminderCleanupFailed && (
            <Notice
              notice={{
                kind: 'warning',
                text: 'Some outdated task reminders may still ring on this iPhone.',
              }}
            />
          )}
          {queueNotice &&
            !(queueNotice.kind === 'warning' && notice?.kind === 'warning' && tasks !== null) && (
              <Notice notice={queueNotice} />
            )}
          {selectedEdit?.conflicted === 1 && (
            <Text style={{ color: colors.error }}>
              This task has a conflicting local edit. See Sync conflicts in the task list.
            </Text>
          )}
          {!selected && edits && (
            <TaskSyncConflicts
              edits={edits}
              busy={busy || !calendar.canRead}
              onDiscard={(id) => void updateConflict(id)}
              onRetryGroup={(id) => void updateConflict(id, true)}
              loadCurrent={loadCurrentConflict}
              onResolve={resolveEdit}
            />
          )}
          {!selected && syncFailed && !!edits?.length && !edits[0].conflicted && (
            <View style={{ gap: 8 }}>
              {!queueNotice && (
                <Text accessibilityRole="alert" style={{ color: colors.error }}>
                  Could not sync with Nextcloud. Your changes are saved on this device.
                </Text>
              )}
              <TaskButton
                label="Retry sync"
                disabled={busy || !calendar.canRead}
                onPress={() => void syncEdits()}
              />
            </View>
          )}
          {selected ? (
            <TaskEditor
              key={selected.url}
              task={displayedTask(selected)}
              listName={calendar.displayName}
              localPreview={previews.has(selected.url)}
              writable={eligible}
              offline={!onlineEdit}
              busy={busy}
              onClose={back}
              reminder={
                Platform.OS === 'ios' &&
                selectedEdit?.baseEtag !== null &&
                selectedEdit?.destinationTaskUrl !== selected.url && (
                  <TaskReminder
                    serverUrl={session.serverUrl}
                    loginName={session.loginName}
                    taskUrl={selected.url}
                    listUrl={calendar.url}
                    taskTitle={taskEntry(displayedTask(selected)).summary}
                    completed={taskEntry(selected).completed || isCompleted(selected)}
                    busy={busy}
                  />
                )
              }
              onAddSubtask={
                eligible && onlineEdit && supportsParentLink(selected)
                  ? (summary) =>
                      void run(() =>
                        createSubtask(
                          session,
                          calendar,
                          selected,
                          { uid: randomUUID(), summary, at: new Date() },
                          options,
                        ),
                      )
                  : undefined
              }
              parentPicker={
                eligible &&
                onlineEdit &&
                supportsParentLink(selected) && (
                  <TaskParentPicker
                    task={selected}
                    busy={busy}
                    load={() => listTasks(session, calendar, options)}
                    onSelect={(uid) =>
                      void run(() => setTaskParent(session, calendar, selected, uid, options))
                    }
                  />
                )
              }
              movePicker={
                eligible &&
                selected.resource.occurrences.every(
                  ({ relationships }) => relationships.length === 0,
                ) && (
                  <TaskMovePicker
                    busy={busy}
                    offline={!onlineEdit}
                    listName={calendar.displayName}
                    load={loadMoveDestinations}
                    prepareGroup={(destination) => loadGroupMove(selected, destination)}
                    onMove={(destination, group) => moveSelectedTask(selected, destination, group)}
                  />
                )
              }
              onSave={(change) => void saveEdit(change)}
              onRepeat={(rule, startIfMissing) =>
                void run(() =>
                  updateTaskRecurrence(session, calendar, selected, rule, options, startIfMissing),
                )
              }
            />
          ) : (
            <>
              {knownWritable && (
                <View
                  style={[
                    quickAddStyles.row,
                    { backgroundColor: colors.groupSurface, borderColor: colors.tint },
                  ]}
                >
                  <Text
                    accessible={false}
                    importantForAccessibility="no-hide-descendants"
                    style={[quickAddStyles.prefix, { color: colors.tint }]}
                  >
                    +
                  </Text>
                  {/* blurOnSubmit={false}: single-line inputs default to blur-and-submit;
                      keep the cursor in the field instead (#211). */}
                  <TextInput
                    ref={quickAddRef}
                    accessibilityLabel="New task title"
                    placeholder="Add a task…"
                    placeholderTextColor={colors.muted}
                    style={[quickAddStyles.input, { color: colors.text }]}
                    value={title}
                    onChangeText={setTitle}
                    returnKeyType="done"
                    blurOnSubmit={false}
                    onSubmitEditing={add}
                  />
                  <TaskIconButton
                    icon="add"
                    label="Add task"
                    disabled={addDisabled}
                    onPress={add}
                  />
                </View>
              )}
              {tasks !== null && visibleTasks.length === 0 && (
                <Text style={{ color: colors.muted }}>No tasks yet.</Text>
              )}
              {!!openRows.length && <Group>{openRows.slice(0, revealedCount)}</Group>}
              {completedCount > 0 && (
                <>
                  {openRows.length === 0 && (
                    <Text style={{ color: colors.muted }}>No open tasks.</Text>
                  )}
                  <Group>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Completed tasks (${completedCount})`}
                      accessibilityState={{ expanded: completedExpanded }}
                      onPress={() => setCompletedExpanded((expanded) => !expanded)}
                      style={[
                        sectionStyles.separator,
                        { backgroundColor: colors.groupSurface, borderTopColor: colors.separator },
                      ]}
                    >
                      <Text style={{ color: colors.text, fontWeight: '600' }}>
                        Completed ({completedCount})
                      </Text>
                      <Text style={{ color: colors.muted }}>{completedExpanded ? '⌃' : '⌄'}</Text>
                    </Pressable>
                    {completedExpanded &&
                      completedRows.slice(0, Math.max(0, revealedCount - openRows.length))}
                  </Group>
                </>
              )}
              {revealedCount < rowsToShow && (
                <View
                  style={revealStyles.row}
                  accessible
                  accessibilityRole="progressbar"
                  accessibilityLabel="Showing more tasks"
                >
                  <ActivityIndicator size="small" color={colors.tint} />
                  <Text style={{ color: colors.muted, fontSize: 13 }}>Showing more tasks…</Text>
                </View>
              )}
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Notice({ notice, hasSnapshot = true }: { notice: TaskNotice; hasSnapshot?: boolean }) {
  const colors = useAuthColors();
  const warning = notice.kind === 'warning' && hasSnapshot;
  return (
    <Text
      accessibilityRole={warning ? undefined : 'alert'}
      accessibilityLiveRegion={warning ? 'polite' : undefined}
      style={{ color: warning ? colors.warning : colors.error }}
    >
      {notice.kind === 'warning' && !hasSnapshot
        ? 'Couldn’t reach Nextcloud, and there are no saved tasks for this list. Try again when connected.'
        : notice.text}
    </Text>
  );
}

function taskFailure(error: unknown, refreshing: boolean, saved = false): TaskNotice {
  if (refreshing && isConnectionError(error)) {
    const prefix = saved
      ? 'Change saved, but Nextcloud couldn’t be reached for a refresh.'
      : 'Couldn’t reach Nextcloud.';
    return {
      kind: 'warning',
      text: `${prefix} Showing saved tasks.`,
    };
  }
  const text = error instanceof Error ? error.message : 'Something went wrong.';
  return { kind: 'error', text: saved ? `Change saved, but refresh failed: ${text}` : text };
}

function isConnectionError(error: unknown): boolean {
  return error instanceof CalDAVError && (error.code === 'network' || error.code === 'timeout');
}

function comparisonRevision(task: DavTask): string | null {
  const revision = task.etag ?? ('syncRevision' in task ? task.syncRevision : null);
  return typeof revision === 'string' && /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(revision)
    ? revision
    : null;
}

function isAccessError(error: unknown): boolean {
  return (
    error instanceof CalDAVError && ['unauthorized', 'forbidden', 'not_found'].includes(error.code)
  );
}
