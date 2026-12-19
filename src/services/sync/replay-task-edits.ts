import { discoverCalendars } from '@/services/caldav/discovery';
import { CalDAVError } from '@/services/caldav/http';
import type { MutationDeps } from '@/services/caldav/mutations';
import { putPreparedTaskCreation, putPreparedTaskEdit } from '@/services/caldav/tasks';
import type { CalDAVCredentials } from '@/services/caldav/types';
import { taskEditQueue } from '@/services/storage/task-edit-queue';

export type ReplayResult =
  | { status: 'complete'; applied: number }
  | { status: 'conflict' | 'failed'; applied: number; pendingId: number; error: unknown };

/** Replay the same conditional writes for both manual and automatic sync. */
export function createTaskEditReplayer(
  queue: Pick<typeof taskEditQueue, 'first' | 'acknowledge' | 'markConflict'>,
  deps: MutationDeps = {},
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
          if (edit.baseEtag === null)
            await putPreparedTaskCreation(credentials, calendar, edit, deps);
          else
            await putPreparedTaskEdit(
              credentials,
              calendar,
              { ...edit, baseEtag: edit.baseEtag },
              deps,
            );
        } catch (error) {
          const conflict =
            error instanceof CalDAVError &&
            ['conflict', 'not_found', 'forbidden'].includes(error.code);
          if (conflict) await queue.markConflict(credentials, edit.id);
          return { status: conflict ? 'conflict' : 'failed', applied, pendingId: edit.id, error };
        }
        // If this fails after PUT, the next replay still uses the original
        // If-Match. A resulting conflict is retained for explicit resolution.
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

const replay = createTaskEditReplayer(taskEditQueue);
const inFlight = new Map<string, Promise<ReplayResult>>();

export function replayTaskEdits(credentials: CalDAVCredentials, signal?: AbortSignal) {
  const key = JSON.stringify([credentials.serverUrl, credentials.loginName]);
  const existing = inFlight.get(key);
  if (existing) return existing;
  const result = replay(credentials, signal).finally(() => inFlight.delete(key));
  inFlight.set(key, result);
  return result;
}
