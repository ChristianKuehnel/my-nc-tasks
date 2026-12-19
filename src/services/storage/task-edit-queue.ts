import { CalDAVError } from '@/services/caldav/http';
import {
  prepareTaskCreation,
  prepareTaskEdit,
  type DavTask,
  type PreparedTaskEdit,
} from '@/services/caldav/tasks';
import type { CalDAVCalendar, CalDAVCredentials } from '@/services/caldav/types';
import type { BasicTaskChange } from '@/services/caldav/vtodo';

type Account = Pick<CalDAVCredentials, 'serverUrl' | 'loginName'>;
type Bind = string | number | null;
interface QueueDatabase {
  getFirstAsync<T>(sql: string, ...params: Bind[]): Promise<T | null>;
  getAllAsync<T>(sql: string, ...params: Bind[]): Promise<T[]>;
  runAsync(sql: string, ...params: Bind[]): Promise<{ changes: number }>;
}

export interface QueuedTaskEdit extends Omit<PreparedTaskEdit, 'baseEtag'> {
  baseEtag: string | null;
  id: number;
  listUrl: string;
  conflicted: 0 | 1;
}

const EDIT = 'basic-task-edit';
const CREATE = 'task-create';
const KINDS = `('${EDIT}', '${CREATE}')`;
const COLUMNS = `p.id, p.list_url AS listUrl, p.task_url AS taskUrl, p.base_etag AS baseEtag,
                 p.payload, p.conflicted`;
const FROM = `
                FROM pending_operations p JOIN accounts a ON a.id = p.account_id
                WHERE a.server_url = ? AND a.login_name = ? AND p.kind IN ${KINDS}
                ORDER BY p.id`;

export function createTaskEditQueue(open: () => Promise<QueueDatabase>) {
  const listeners = new Set<(account: Account) => void>();
  async function insert(
    account: Account,
    calendar: CalDAVCalendar,
    kind: string,
    edit: Pick<QueuedTaskEdit, 'taskUrl' | 'baseEtag' | 'payload'>,
  ) {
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
             WHERE p.account_id = a.id AND p.task_url = ? AND p.kind IN ${KINDS}
           )`,
      calendar.url,
      edit.taskUrl,
      kind,
      edit.baseEtag,
      edit.payload,
      Date.now(),
      account.serverUrl,
      account.loginName,
      edit.taskUrl,
    );
    if (result.changes !== 1) {
      throw new CalDAVError('conflict', 'This task already has a queued edit.');
    }
    listeners.forEach((listener) => listener(account));
  }

  return {
    subscribe(listener: (account: Account) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async enqueue(
      account: Account,
      calendar: CalDAVCalendar,
      task: DavTask,
      change: BasicTaskChange,
    ) {
      await insert(account, calendar, EDIT, prepareTaskEdit(calendar, task, change));
    },

    async enqueueCreation(
      account: Account,
      calendar: CalDAVCalendar,
      uid: string,
      summary: string,
      at: Date,
    ) {
      await insert(account, calendar, CREATE, {
        ...prepareTaskCreation(calendar, uid, summary, at),
        baseEtag: null,
      });
    },

    async first(account: Account): Promise<QueuedTaskEdit | null> {
      const row = await (
        await open()
      ).getFirstAsync<QueuedTaskEdit & { kind: string }>(
        `SELECT p.kind, ${COLUMNS} ${FROM} LIMIT 1`,
        account.serverUrl,
        account.loginName,
      );
      if (row && (!row.payload || (row.kind === EDIT ? !row.baseEtag : row.baseEtag !== null))) {
        throw new Error('A queued task edit is missing its revision or payload.');
      }
      if (!row) return null;
      const { kind: _kind, ...edit } = row;
      return edit;
    },

    async list(account: Account): Promise<QueuedTaskEdit[]> {
      return (await open()).getAllAsync<QueuedTaskEdit>(
        `SELECT ${COLUMNS} ${FROM}`,
        account.serverUrl,
        account.loginName,
      );
    },

    async markConflict(account: Account, id: number): Promise<void> {
      const result = await (
        await open()
      ).runAsync(
        `UPDATE pending_operations SET conflicted = 1 WHERE id = ? AND kind IN ${KINDS} AND account_id IN (
           SELECT id FROM accounts WHERE server_url = ? AND login_name = ?
         )`,
        id,
        account.serverUrl,
        account.loginName,
      );
      if (result.changes !== 1) throw new Error('Could not record the queued task conflict.');
    },

    async discardConflict(account: Account, id: number): Promise<void> {
      const result = await (
        await open()
      ).runAsync(
        `DELETE FROM pending_operations WHERE id = ? AND kind IN ${KINDS} AND conflicted = 1 AND account_id IN (
           SELECT id FROM accounts WHERE server_url = ? AND login_name = ?
         )`,
        id,
        account.serverUrl,
        account.loginName,
      );
      if (result.changes) listeners.forEach((listener) => listener(account));
    },

    async acknowledge(account: Account, id: number): Promise<void> {
      const result = await (
        await open()
      ).runAsync(
        `DELETE FROM pending_operations WHERE id = ? AND kind IN ${KINDS} AND account_id IN (
           SELECT id FROM accounts WHERE server_url = ? AND login_name = ?
         )`,
        id,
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
