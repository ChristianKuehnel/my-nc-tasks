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
    await cache.writeTasks(account, list, [
      { url: `${list}fixture.ics`, etag: '"revision"', resource: parseVTodoResource(source) },
    ]);
    expect(await cache.readTasks({ ...account, loginName: 'two' }, list)).toBeNull();
    expect(await cache.readTasks(account, '/other/')).toBeNull();
    const rows = await cache.readTasks(account, list);
    expect(rows?.[0].etag).toBeNull();
    expect(rows?.[0].syncRevision).toBe('"revision"');
    expect(rows?.[0].resource.serialize()).toBe(source);
    await cache.writeTasks(account, list, []);
    expect(await cache.readTasks(account, list)).toEqual([]);
  } finally {
    sqlite.close();
  }
});
