import { discoverCalendars } from '@/services/caldav/discovery';
import { CalDAVError } from '@/services/caldav/http';
import { refreshTaskSnapshot } from '@/services/caldav/tasks';
import type { CalDAVCalendar, CalDAVCredentials } from '@/services/caldav/types';
import { readCache } from '@/services/storage/read-cache';
import { reconcileListReminders } from './reconcile-list-reminders';

const STEP_DELAY_MS = 150;

/** One quiet, resumable pass per signed-in session. No caller waits on this queue. */
export function createStartupTaskRefresh(
  credentials: CalDAVCredentials,
  deps = { discover: discoverCalendars, list: refreshTaskSnapshot, cache: readCache },
) {
  let queue: CalDAVCalendar[] | undefined;
  let enabled = false;
  let running: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function schedule() {
    if (!enabled || running || timer !== undefined || queue?.length === 0) return;
    // Give navigation and rendering a turn before each list, not just discovery.
    timer = setTimeout(() => {
      timer = undefined;
      const controller = new AbortController();
      running = controller;
      void step(controller.signal).finally(() => {
        running = undefined;
        schedule();
      });
    }, STEP_DELAY_MS);
  }

  async function step(signal: AbortSignal) {
    const calendar = queue?.[0];
    try {
      if (!calendar) {
        const { calendars } = await deps.discover(credentials, { signal });
        if (!signal.aborted) {
          const readable = calendars.filter(({ isTaskList, canRead }) => isTaskList && canRead);
          queue = [...new Map(readable.map((list) => [list.url, list])).values()];
        }
        return;
      }
      const previous = await deps.cache.readTaskSnapshot(credentials, calendar.url);
      if (signal.aborted) return;
      const startedAt = Date.now();
      const snapshot = await deps.list(credentials, calendar, { signal }, previous);
      if (signal.aborted) return;
      await deps.cache.writeTaskSnapshot(credentials, calendar.url, snapshot, startedAt, signal);
      await reconcileListReminders(
        credentials,
        calendar.url,
        snapshot.tasks,
        previous?.tasks ?? null,
        startedAt,
        signal,
      ).catch(() => undefined);
    } catch (error) {
      if (signal.aborted) return;
      // Stop on connection/session failures rather than sending one doomed
      // request per list. A single list's failure does not affect its peers.
      if (
        !calendar ||
        (error instanceof CalDAVError &&
          ['network', 'timeout', 'unauthorized'].includes(error.code))
      ) {
        queue = [];
      }
    } finally {
      if (calendar && !signal.aborted) queue?.shift();
    }
  }

  return {
    setEnabled(value: boolean) {
      enabled = value;
      if (enabled) {
        schedule();
      } else {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        running?.abort();
      }
    },
  };
}
