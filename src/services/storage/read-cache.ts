import type { CalDAVCalendar, CalDAVCredentials, DavTask } from '@/services/caldav';
import type { SavedTask, TaskSnapshot } from '@/services/caldav/tasks';
import { parseVTodoResource } from '@/services/caldav/vtodo';

type Account = Pick<CalDAVCredentials, 'serverUrl' | 'loginName'>;
interface CacheDatabase {
  getFirstAsync<T>(sql: string, ...params: string[]): Promise<T | null>;
  runAsync(sql: string, ...params: string[]): Promise<unknown>;
}
type StoredTask = { url: string; source: string; revision?: string | null };
type StoredTaskSnapshot = {
  tasks: StoredTask[];
  syncToken: string | null;
  fullSyncAt?: number;
  startedAt: number;
};

/**
 * Tasks serialized per slice before yielding to the event loop, so caching a
 * several-hundred-task snapshot never blocks the UI in one long frame (#219).
 */
const SNAPSHOT_SERIALIZE_CHUNK = 50;

export function createReadCache(open: () => Promise<CacheDatabase>) {
  async function read<T>(account: Account, scope: string): Promise<T | null> {
    try {
      const row = await (
        await open()
      ).getFirstAsync<{ payload: string }>(
        'SELECT payload FROM read_snapshots WHERE server_url = ? AND login_name = ? AND scope = ?',
        account.serverUrl,
        account.loginName,
        scope,
      );
      return row ? (JSON.parse(row.payload) as T) : null;
    } catch {
      return null;
    }
  }

  async function write(
    account: Account,
    scope: string,
    value: unknown,
    signal?: AbortSignal,
    startedAt?: number,
  ): Promise<void> {
    try {
      const db = await open();
      if (signal?.aborted) return;
      await db.runAsync(
        `INSERT INTO read_snapshots (server_url, login_name, scope, payload) VALUES (?, ?, ?, ?)
         ON CONFLICT (server_url, login_name, scope) DO UPDATE SET payload = excluded.payload
         ${
           startedAt === undefined
             ? ''
             : `WHERE COALESCE(
           CASE WHEN json_valid(read_snapshots.payload)
             THEN json_extract(read_snapshots.payload, '$.startedAt') END, -1
         ) <= CAST(? AS INTEGER)`
         }`,
        account.serverUrl,
        account.loginName,
        scope,
        JSON.stringify(value),
        ...(startedAt === undefined ? [] : [String(startedAt)]),
      );
    } catch {
      // Cache failure must not prevent normal online use.
    }
  }

  async function readTaskSnapshot(
    account: Account,
    listUrl: string,
  ): Promise<TaskSnapshot<SavedTask> | null> {
    const stored = await read<StoredTaskSnapshot | StoredTask[]>(account, `tasks:${listUrl}`);
    if (stored === null) return null;
    try {
      const rows = Array.isArray(stored) ? stored : stored.tasks;
      const ids = new Set(rows.map(({ url }) => url));
      if (ids.size !== rows.length) return null;
      const token = Array.isArray(stored) ? null : stored.syncToken;
      const fullSyncAt = Array.isArray(stored) ? undefined : stored.fullSyncAt;
      return {
        tasks: rows.map(({ url, source, revision }) => ({
          url,
          etag: null,
          syncRevision: revision ?? null,
          resource: parseVTodoResource(source),
        })),
        syncToken: typeof token === 'string' && token && !/\s/.test(token) ? token : null,
        fullSyncAt:
          typeof fullSyncAt === 'number' && Number.isFinite(fullSyncAt) ? fullSyncAt : undefined,
      };
    } catch {
      return null;
    }
  }

  return {
    readLists: (account: Account) => read<CalDAVCalendar[]>(account, 'lists'),
    writeLists: (account: Account, lists: CalDAVCalendar[]) => write(account, 'lists', lists),
    readTasks: async (account: Account, listUrl: string) =>
      (await readTaskSnapshot(account, listUrl))?.tasks ?? null,
    readTaskSnapshot,
    writeTaskSnapshot: async (
      account: Account,
      listUrl: string,
      snapshot: TaskSnapshot<DavTask>,
      startedAt: number,
      signal?: AbortSignal,
    ) => {
      // Serialize in slices with yields between them: one synchronous pass
      // over a large snapshot froze the tap frame for seconds (#219).
      const stored: StoredTask[] = [];
      for (const { url, etag, resource } of snapshot.tasks) {
        if (signal?.aborted) return;
        stored.push({ url, source: resource.serialize(), revision: etag });
        if (stored.length % SNAPSHOT_SERIALIZE_CHUNK === 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
      await write(
        account,
        `tasks:${listUrl}`,
        {
          startedAt,
          syncToken: snapshot.syncToken,
          fullSyncAt: snapshot.fullSyncAt,
          tasks: stored,
        } satisfies StoredTaskSnapshot,
        signal,
        startedAt,
      );
    },
  };
}

let connection: Promise<CacheDatabase> | undefined;
export const readCache = createReadCache(() => {
  connection ??= import('./database')
    .then(({ openTaskDatabase }) => openTaskDatabase())
    .catch((error: unknown) => {
      connection = undefined;
      throw error;
    });
  return connection;
});
