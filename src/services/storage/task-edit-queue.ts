import { CalDAVError } from '@/services/caldav/http';
import { prepareTaskEdit, type DavTask, type PreparedTaskEdit } from '@/services/caldav/tasks';
import type { CalDAVCalendar, CalDAVCredentials } from '@/services/caldav/types';
import type { BasicTaskChange } from '@/services/caldav/vtodo';

type Account = Pick<CalDAVCredentials, 'serverUrl' | 'loginName'>;
type Bind = string | number;
interface QueueDatabase {
  getFirstAsync<T>(sql: string, ...params: Bind[]): Promise<T | null>;
  getAllAsync<T>(sql: string, ...params: Bind[]): Promise<T[]>;
  runAsync(sql: string, ...params: Bind[]): Promise<{ changes: number }>;
}

export interface QueuedTaskEdit extends PreparedTaskEdit {
  id: number;
  listUrl: string;
  conflicted: 0 | 1;
}

const KIND = 'basic-task-edit';
const SELECT = `SELECT p.id, p.list_url AS listUrl, p.task_url AS taskUrl, p.base_etag AS baseEtag,
                        p.payload, p.conflicted
                FROM pending_operations p JOIN accounts a ON a.id = p.account_id
                WHERE a.server_url = ? AND a.login_name = ? AND p.kind = ?
                ORDER BY p.id`;

export function createTaskEditQueue(open: () => Promise<QueueDatabase>) {
  return {
    async enqueue(
      account: Account,
      calendar: CalDAVCalendar,
      task: DavTask,
      change: BasicTaskChange,
    ) {
      const edit = prepareTaskEdit(calendar, task, change);
      if (new URL(calendar.url).origin !== new URL(account.serverUrl).origin) {
        throw new CalDAVError('bad_request', 'This list does not belong to the configured server.');
      }
      const db = await open();
      await db.runAsync(
        `INSERT INTO accounts (server_url, login_name) VALUES (?, ?)
         ON CONFLICT (server_url, login_name) DO NOTHING`,
        account.serverUrl,
        account.loginName,
      );
      // No implicit replacement/coalescing: a second edit cannot be prepared
      // against the same server revision while an earlier payload is pending.
      const result = await db.runAsync(
        `INSERT INTO pending_operations
           (account_id, list_url, task_url, kind, base_etag, payload, enqueued_at)
         SELECT a.id, ?, ?, ?, ?, ?, ? FROM accounts a
         WHERE a.server_url = ? AND a.login_name = ?
           AND NOT EXISTS (
             SELECT 1 FROM pending_operations p
             WHERE p.account_id = a.id AND p.task_url = ? AND p.kind = ?
           )`,
        calendar.url,
        edit.taskUrl,
        KIND,
        edit.baseEtag,
        edit.payload,
        Date.now(),
        account.serverUrl,
        account.loginName,
        edit.taskUrl,
        KIND,
      );
      if (result.changes !== 1) {
        throw new CalDAVError('conflict', 'This task already has a queued edit.');
      }
    },

    async first(account: Account): Promise<QueuedTaskEdit | null> {
      const row = await (
        await open()
      ).getFirstAsync<QueuedTaskEdit>(
        `${SELECT} LIMIT 1`,
        account.serverUrl,
        account.loginName,
        KIND,
      );
      if (row && (!row.baseEtag || !row.payload)) {
        throw new Error('A queued task edit is missing its revision or payload.');
      }
      return row;
    },

    async list(account: Account): Promise<QueuedTaskEdit[]> {
      return (await open()).getAllAsync<QueuedTaskEdit>(
        SELECT,
        account.serverUrl,
        account.loginName,
        KIND,
      );
    },

    async markConflict(account: Account, id: number): Promise<void> {
      const result = await (
        await open()
      ).runAsync(
        `UPDATE pending_operations SET conflicted = 1 WHERE id = ? AND kind = ? AND account_id IN (
           SELECT id FROM accounts WHERE server_url = ? AND login_name = ?
         )`,
        id,
        KIND,
        account.serverUrl,
        account.loginName,
      );
      if (result.changes !== 1) throw new Error('Could not record the queued task conflict.');
    },

    async discardConflict(account: Account, id: number): Promise<void> {
      await (
        await open()
      ).runAsync(
        `DELETE FROM pending_operations WHERE id = ? AND kind = ? AND conflicted = 1 AND account_id IN (
           SELECT id FROM accounts WHERE server_url = ? AND login_name = ?
         )`,
        id,
        KIND,
        account.serverUrl,
        account.loginName,
      );
    },

    async acknowledge(account: Account, id: number): Promise<void> {
      const result = await (
        await open()
      ).runAsync(
        `DELETE FROM pending_operations WHERE id = ? AND kind = ? AND account_id IN (
           SELECT id FROM accounts WHERE server_url = ? AND login_name = ?
         )`,
        id,
        KIND,
        account.serverUrl,
        account.loginName,
      );
      if (result.changes !== 1) throw new Error('Could not acknowledge the queued task edit.');
    },
  };
}

let connection: Promise<QueueDatabase> | undefined;
export const taskEditQueue = createTaskEditQueue(() => {
  connection ??= import('./database')
    .then(({ openTaskDatabase }) => openTaskDatabase())
    .catch((error: unknown) => {
      connection = undefined;
      throw error;
    });
  return connection;
});
