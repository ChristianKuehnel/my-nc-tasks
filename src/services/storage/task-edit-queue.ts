import { CalDAVError } from '@/services/caldav/http';
import { readTaskGroupMembers } from '@/services/caldav/task-group-move';
import {
  prepareTaskCreation,
  prepareTaskDeletion,
  prepareTaskEdit,
  prepareTaskMove,
  type DavTask,
  type PreparedTaskEdit,
  type PreparedTaskMove,
} from '@/services/caldav/tasks';
import type { CalDAVCalendar, CalDAVCredentials } from '@/services/caldav/types';
import { parseVTodoResource, type BasicTaskChange } from '@/services/caldav/vtodo';

type Account = Pick<CalDAVCredentials, 'serverUrl' | 'loginName'>;
type Bind = string | number | null;
interface QueueDatabase {
  getFirstAsync<T>(sql: string, ...params: Bind[]): Promise<T | null>;
  getAllAsync<T>(sql: string, ...params: Bind[]): Promise<T[]>;
  runAsync(sql: string, ...params: Bind[]): Promise<{ changes: number }>;
}

export type QueuedTaskEdit = Omit<PreparedTaskEdit, 'baseEtag'> & {
  id: number;
  listUrl: string;
  conflicted: 0 | 1;
} & (
    | (({ kind: typeof MOVE; groupTasks?: null } | { kind: typeof GROUP; groupTasks: string }) &
        Pick<PreparedTaskMove, 'baseEtag' | 'destinationListUrl' | 'destinationTaskUrl'>)
    | ((
        | { kind: typeof CREATE; baseEtag: null }
        | { kind: typeof EDIT | typeof DELETE; baseEtag: string }
      ) & {
        destinationListUrl?: null;
        destinationTaskUrl?: null;
        groupTasks?: null;
      })
  );

const EDIT = 'basic-task-edit';
const CREATE = 'task-create';
const DELETE = 'task-delete';
const MOVE = 'task-move';
const GROUP = 'task-group-move';
const KINDS = `('${EDIT}', '${CREATE}', '${DELETE}', '${MOVE}', '${GROUP}')`;
const COLUMNS = `p.id, p.kind, p.list_url AS listUrl, p.task_url AS taskUrl, p.base_etag AS baseEtag,
                 p.payload, p.conflicted, p.destination_list_url AS destinationListUrl,
                 p.destination_task_url AS destinationTaskUrl, p.group_tasks AS groupTasks`;
const FROM = `
                FROM pending_operations p JOIN accounts a ON a.id = p.account_id
                WHERE a.server_url = ? AND a.login_name = ? AND p.kind IN ${KINDS}
                ORDER BY p.id`;

export function queuedTaskAddresses(
  edit: Pick<QueuedTaskEdit, 'taskUrl' | 'destinationTaskUrl' | 'groupTasks'>,
): string[] {
  if (edit.groupTasks) {
    return readTaskGroupMembers(edit.groupTasks).flatMap(({ taskUrl, destinationTaskUrl }) => [
      taskUrl,
      destinationTaskUrl,
    ]);
  }
  return edit.destinationTaskUrl ? [edit.taskUrl, edit.destinationTaskUrl] : [edit.taskUrl];
}

export function createTaskEditQueue(open: () => Promise<QueueDatabase>) {
  const listeners = new Set<(account: Account) => void>();
  async function insert(
    account: Account,
    calendar: CalDAVCalendar,
    kind: QueuedTaskEdit['kind'],
    edit: Pick<
      QueuedTaskEdit,
      | 'taskUrl'
      | 'baseEtag'
      | 'payload'
      | 'destinationListUrl'
      | 'destinationTaskUrl'
      | 'groupTasks'
    >,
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
           (account_id, list_url, task_url, kind, base_etag, payload, enqueued_at,
            destination_list_url, destination_task_url, group_tasks)
         SELECT a.id, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM accounts a
         WHERE a.server_url = ? AND a.login_name = ?
           AND NOT EXISTS (
             SELECT 1 FROM pending_operations p
              WHERE p.account_id = a.id AND p.kind IN ${KINDS}
                AND EXISTS (
                  SELECT 1 FROM json_each(?) incoming
                  WHERE incoming.value IN (p.task_url, p.destination_task_url)
                    OR EXISTS (
                      SELECT 1 FROM json_each(p.group_tasks) member
                      WHERE incoming.value IN (
                        json_extract(member.value, '$.taskUrl'),
                        json_extract(member.value, '$.destinationTaskUrl')
                      )
                    )
                )
           )`,
      calendar.url,
      edit.taskUrl,
      kind,
      edit.baseEtag,
      edit.payload,
      Date.now(),
      edit.destinationListUrl ?? null,
      edit.destinationTaskUrl ?? null,
      edit.groupTasks ?? null,
      account.serverUrl,
      account.loginName,
      JSON.stringify(queuedTaskAddresses(edit)),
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

    async enqueueDeletion(account: Account, calendar: CalDAVCalendar, task: DavTask) {
      await insert(account, calendar, DELETE, prepareTaskDeletion(calendar, task));
    },

    async enqueueMove(
      account: Account,
      source: CalDAVCalendar,
      destination: CalDAVCalendar,
      task: DavTask,
    ) {
      await insert(account, source, MOVE, prepareTaskMove(account, source, destination, task));
    },

    async enqueueGroupMove(account: Account, source: CalDAVCalendar, members: PreparedTaskMove[]) {
      if (members.length < 2) throw new CalDAVError('bad_request', 'Choose a task with subtasks.');
      await insert(account, source, GROUP, { ...members[0], groupTasks: JSON.stringify(members) });
    },

    async first(account: Account): Promise<QueuedTaskEdit | null> {
      const row = await (
        await open()
      ).getFirstAsync<QueuedTaskEdit>(
        `SELECT ${COLUMNS} ${FROM} LIMIT 1`,
        account.serverUrl,
        account.loginName,
      );
      if (
        row &&
        (!row.payload ||
          (row.kind === CREATE ? row.baseEtag !== null : !row.baseEtag) ||
          ((row.kind === MOVE || row.kind === GROUP) &&
            (!row.destinationListUrl || !row.destinationTaskUrl)) ||
          (row.kind === GROUP && !row.groupTasks))
      ) {
        throw new Error('A queued task edit is missing its revision or payload.');
      }
      return row;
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

    async resolveEditConflict(
      account: Account,
      original: QueuedTaskEdit,
      calendar: CalDAVCalendar,
      current: DavTask,
      change: BasicTaskChange,
    ): Promise<void> {
      if (
        original.kind !== EDIT ||
        original.conflicted !== 1 ||
        original.listUrl !== calendar.url ||
        original.taskUrl !== current.url ||
        parseVTodoResource(original.payload).occurrences[0].uid !==
          current.resource.occurrences[0].uid
      ) {
        throw new CalDAVError('conflict', 'This task no longer matches the saved change.');
      }
      const { payload, baseEtag } = prepareTaskEdit(calendar, current, change);
      const result = await (
        await open()
      ).runAsync(
        `UPDATE pending_operations SET payload = ?, base_etag = ?, conflicted = 0
         WHERE id = ? AND kind = ? AND conflicted = 1
           AND list_url = ? AND task_url = ? AND base_etag = ? AND payload = ?
           AND account_id IN (
             SELECT id FROM accounts WHERE server_url = ? AND login_name = ?
           )`,
        payload,
        baseEtag,
        original.id,
        EDIT,
        original.listUrl,
        original.taskUrl,
        original.baseEtag,
        original.payload,
        account.serverUrl,
        account.loginName,
      );
      if (result.changes !== 1) {
        throw new CalDAVError('conflict', 'The saved change was already updated.');
      }
      listeners.forEach((listener) => listener(account));
    },

    async discardConflict(account: Account, id: number): Promise<void> {
      const result = await (
        await open()
      ).runAsync(
        `DELETE FROM pending_operations WHERE id = ? AND kind IN ${KINDS} AND kind <> '${GROUP}' AND conflicted = 1 AND account_id IN (
           SELECT id FROM accounts WHERE server_url = ? AND login_name = ?
         )`,
        id,
        account.serverUrl,
        account.loginName,
      );
      if (result.changes) listeners.forEach((listener) => listener(account));
    },

    async retryGroupMove(account: Account, id: number): Promise<void> {
      const { changes } = await (
        await open()
      ).runAsync(
        `UPDATE pending_operations SET conflicted = 0
         WHERE id = ? AND kind = ? AND conflicted = 1 AND account_id IN (
           SELECT id FROM accounts WHERE server_url = ? AND login_name = ?
         )`,
        id,
        GROUP,
        account.serverUrl,
        account.loginName,
      );
      if (changes !== 1) throw new CalDAVError('conflict', 'This saved move is no longer paused.');
      listeners.forEach((listener) => listener(account));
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
