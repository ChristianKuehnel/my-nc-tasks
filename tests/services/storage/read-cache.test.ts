import { DatabaseSync } from 'node:sqlite';
import { parseVTodoResource } from '@/services/caldav/vtodo';
import { createReadCache } from '@/services/storage/read-cache';
import { migrateStorage } from '@/services/storage/schema';

it('isolates saved task snapshots by account and list, without restoring write revisions', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const db = {
    async execAsync(sql: string) {
      sqlite.exec(sql);
    },
    async getFirstAsync<T>(sql: string, ...params: string[]) {
      return (sqlite.prepare(sql).get(...params) as T | undefined) ?? null;
    },
    async runAsync(sql: string, ...params: string[]) {
      return sqlite.prepare(sql).run(...params);
    },
  };
  try {
    await migrateStorage(db);
    const cache = createReadCache(async () => db);
    const account = { serverUrl: 'https://example.test', loginName: 'one' };
    const list = '/tasks/';
    const source =
      'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:fixture\r\nEND:VTODO\r\nEND:VCALENDAR\r\n';
    const task = {
      url: `${list}fixture.ics`,
      etag: '"revision"',
      resource: parseVTodoResource(source),
    };
    const token = 'https://example.test/token';
    await cache.writeTaskSnapshot(
      account,
      list,
      { tasks: [task], syncToken: token, fullSyncAt: 2 },
      2,
    );
    expect(await cache.readTasks({ ...account, loginName: 'two' }, list)).toBeNull();
    expect(await cache.readTasks(account, '/other/')).toBeNull();
    const rows = (await cache.readTaskSnapshot(account, list))?.tasks;
    expect((await cache.readTaskSnapshot(account, list))?.syncToken).toBe(token);
    expect((await cache.readTaskSnapshot(account, list))?.fullSyncAt).toBe(2);
    expect(rows?.[0].etag).toBeNull();
    expect(rows?.[0].syncRevision).toBe('"revision"');
    expect(rows?.[0].resource.serialize()).toBe(source);
    await cache.writeTaskSnapshot(account, list, { tasks: [], syncToken: null }, 1);
    expect((await cache.readTaskSnapshot(account, list))?.syncToken).toBe(token);
    const controller = new AbortController();
    controller.abort();
    await cache.writeTaskSnapshot(
      account,
      list,
      { tasks: [], syncToken: null },
      3,
      controller.signal,
    );
    expect((await cache.readTaskSnapshot(account, list))?.syncToken).toBe(token);
    await cache.writeTaskSnapshot(account, list, { tasks: [], syncToken: null }, 4);
    expect(await cache.readTasks(account, list)).toEqual([]);
    expect((await cache.readTaskSnapshot(account, list))?.syncToken).toBeNull();

    await db.runAsync(
      'INSERT INTO read_snapshots VALUES (?, ?, ?, ?)',
      account.serverUrl,
      account.loginName,
      'tasks:/legacy/',
      JSON.stringify([{ url: '/legacy/fixture.ics', revision: task.etag, source }]),
    );
    const legacy = await cache.readTaskSnapshot(account, '/legacy/');
    expect(legacy?.syncToken).toBeNull();
    expect(legacy?.tasks[0]).toMatchObject({
      url: '/legacy/fixture.ics',
      etag: null,
      syncRevision: task.etag,
    });
  } finally {
    sqlite.close();
  }
});
