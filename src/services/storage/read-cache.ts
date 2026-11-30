import type { CalDAVCalendar, CalDAVCredentials, DavTask } from '@/services/caldav';
import type { SavedTask } from '@/services/caldav/tasks';
import { parseVTodoResource } from '@/services/caldav/vtodo';

type Account = Pick<CalDAVCredentials, 'serverUrl' | 'loginName'>;
interface CacheDatabase {
  getFirstAsync<T>(sql: string, ...params: string[]): Promise<T | null>;
  runAsync(sql: string, ...params: string[]): Promise<unknown>;
}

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
  ): Promise<void> {
    try {
      const db = await open();
      if (signal?.aborted) return;
      await db.runAsync(
        `INSERT INTO read_snapshots (server_url, login_name, scope, payload) VALUES (?, ?, ?, ?)
         ON CONFLICT (server_url, login_name, scope) DO UPDATE SET payload = excluded.payload`,
        account.serverUrl,
        account.loginName,
        scope,
        JSON.stringify(value),
      );
    } catch {
      // Cache failure must not prevent normal online use.
    }
  }

  return {
    readLists: (account: Account) => read<CalDAVCalendar[]>(account, 'lists'),
    writeLists: (account: Account, lists: CalDAVCalendar[]) => write(account, 'lists', lists),
    async readTasks(account: Account, listUrl: string): Promise<SavedTask[] | null> {
      const rows = await read<{ url: string; source: string; revision?: string | null }[]>(
        account,
        `tasks:${listUrl}`,
      );
      try {
        return (
          rows?.map(({ url, source, revision }) => ({
            url,
            etag: null,
            syncRevision: revision ?? null,
            resource: parseVTodoResource(source),
          })) ?? null
        );
      } catch {
        return null;
      }
    },
    writeTasks: (account: Account, listUrl: string, tasks: DavTask[], signal?: AbortSignal) =>
      write(
        account,
        `tasks:${listUrl}`,
        tasks.map(({ url, etag, resource }) => ({
          url,
          source: resource.serialize(),
          revision: etag,
        })),
        signal,
      ),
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
