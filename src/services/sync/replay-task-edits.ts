import { Platform } from 'react-native';
import { discoverCalendars } from '@/services/caldav/discovery';
import { CalDAVError } from '@/services/caldav/http';
import type { MutationDeps } from '@/services/caldav/mutations';
import { readTaskGroupMembers, replayTaskGroupMove } from '@/services/caldav/task-group-move';
import {
  putPreparedTaskCreation,
  putPreparedTaskEdit,
  readTask,
  replayTaskDeletion,
  replayTaskMove,
  type PreparedTaskMove,
  type sendConditionalTaskMove,
} from '@/services/caldav/tasks';
import type { CalDAVCalendar, CalDAVCredentials } from '@/services/caldav/types';
import { taskEditQueue, type QueuedTaskEdit } from '@/services/storage/task-edit-queue';
import type { moveTaskWithReminder } from '@/services/notifications/task-reminders';

export type ReplayResult =
  | { status: 'complete'; applied: number }
  | { status: 'conflict' | 'failed'; applied: number; pendingId: number; error: unknown };

async function applyQueuedWrite(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  edit: Exclude<QueuedTaskEdit, { kind: 'task-move' | 'task-group-move' }>,
  deps: MutationDeps,
  signal?: AbortSignal,
) {
  if (edit.kind === 'task-delete') {
    await replayTaskDeletion(credentials, calendar, edit, { ...deps, signal });
    return;
  }
  try {
    if (edit.kind === 'task-create')
      await putPreparedTaskCreation(credentials, calendar, edit, deps);
    else await putPreparedTaskEdit(credentials, calendar, edit, deps);
  } catch (error) {
    if (!(error instanceof CalDAVError) || error.status !== 412) throw error;

    // The earlier PUT may have succeeded before its response was lost.
    // Read back the entire resource without retrying against a new ETag.
    try {
      const current = await readTask(credentials, calendar, edit.taskUrl, { ...deps, signal });
      if (current.resource.serialize() === edit.payload) return;
    } catch (readError) {
      if (
        !(readError instanceof CalDAVError) ||
        (readError.code !== 'not_found' && readError.code !== 'forbidden')
      ) {
        throw readError;
      }
    }
    throw error;
  }
}

/** Replay the same conditional writes for both manual and automatic sync. */
export function createTaskEditReplayer(
  queue: Pick<typeof taskEditQueue, 'first' | 'acknowledge' | 'markConflict'>,
  deps: MutationDeps = {},
  withMoveReminder?: typeof moveTaskWithReminder,
) {
  const running = new Set<string>();

  return async (credentials: CalDAVCredentials, signal?: AbortSignal): Promise<ReplayResult> => {
    const key = JSON.stringify([credentials.serverUrl, credentials.loginName]);
    if (running.has(key))
      throw new Error('Queued task replay is already running for this account.');
    running.add(key);
    let applied = 0;
    try {
      let edit = await queue.first(credentials);
      if (!edit) return { status: 'complete', applied };
      const blocked = (pendingId: number): ReplayResult => ({
        status: 'conflict',
        applied,
        pendingId,
        error: new Error('A queued edit has a conflict.'),
      });
      if (edit.conflicted) return blocked(edit.id);

      let calendars: Awaited<ReturnType<typeof discoverCalendars>>['calendars'];
      try {
        ({ calendars } = await discoverCalendars(credentials, { ...deps, signal }));
      } catch (error) {
        return { status: 'failed', applied, pendingId: edit.id, error };
      }
      const byUrl = new Map(calendars.map((calendar) => [calendar.url, calendar]));
      while (edit) {
        if (edit.conflicted) return blocked(edit.id);
        if (signal?.aborted) {
          return {
            status: 'failed',
            applied,
            pendingId: edit.id,
            error: new CalDAVError('cancelled', 'Sync was interrupted.'),
          };
        }
        try {
          const calendar = byUrl.get(edit.listUrl);
          if (!calendar)
            throw new CalDAVError('not_found', 'The queued edit’s list is unavailable.');
          if (edit.kind === 'task-move' || edit.kind === 'task-group-move') {
            const destination = byUrl.get(edit.destinationListUrl);
            if (!destination) {
              throw new CalDAVError('not_found', 'The saved destination is unavailable.');
            }
            const sourceListUrl = calendar.url;
            function moveOne(
              member: PreparedTaskMove,
              move: (beforeMove?: Parameters<typeof sendConditionalTaskMove>[4]) => Promise<string>,
            ) {
              return withMoveReminder
                ? withMoveReminder(
                    {
                      serverUrl: credentials.serverUrl,
                      loginName: credentials.loginName,
                      listUrl: sourceListUrl,
                      taskUrl: member.taskUrl,
                    },
                    member.destinationListUrl,
                    (prepare) => move((url, task) => prepare(url, task.resource.serialize())),
                  )
                : move();
            }
            if (edit.kind === 'task-group-move') {
              await replayTaskGroupMove(
                credentials,
                calendar,
                destination,
                readTaskGroupMembers(edit.groupTasks),
                { ...deps, signal },
                moveOne,
              );
            } else {
              const move = edit;
              await moveOne(move, (beforeMove) =>
                replayTaskMove(
                  credentials,
                  calendar,
                  destination,
                  move,
                  { ...deps, signal },
                  beforeMove,
                ),
              );
            }
          } else {
            await applyQueuedWrite(credentials, calendar, edit, deps, signal);
          }
        } catch (error) {
          const conflict =
            error instanceof CalDAVError &&
            (['conflict', 'not_found', 'forbidden'].includes(error.code) ||
              ((edit.kind === 'task-move' || edit.kind === 'task-group-move') &&
                (error.code === 'bad_request' || [405, 409, 501].includes(error.status ?? 0))));
          if (conflict) await queue.markConflict(credentials, edit.id);
          return { status: conflict ? 'conflict' : 'failed', applied, pendingId: edit.id, error };
        }
        // If acknowledgement fails, replay still uses the original precondition
        // and can acknowledge only after a confirmed write or exact read-back.
        try {
          await queue.acknowledge(credentials, edit.id);
        } catch (error) {
          return { status: 'failed', applied, pendingId: edit.id, error };
        }
        applied++;
        edit = await queue.first(credentials);
      }
      return { status: 'complete', applied };
    } finally {
      running.delete(key);
    }
  };
}

const replay = createTaskEditReplayer(
  taskEditQueue,
  {},
  Platform.OS === 'ios'
    ? async (...args) =>
        (await import('@/services/notifications/task-reminders')).moveTaskWithReminder(...args)
    : undefined,
);
const inFlight = new Map<string, Promise<ReplayResult>>();

export function replayTaskEdits(credentials: CalDAVCredentials, signal?: AbortSignal) {
  const key = JSON.stringify([credentials.serverUrl, credentials.loginName]);
  const existing = inFlight.get(key);
  if (existing) return existing;
  const result = replay(credentials, signal).finally(() => inFlight.delete(key));
  inFlight.set(key, result);
  return result;
}
