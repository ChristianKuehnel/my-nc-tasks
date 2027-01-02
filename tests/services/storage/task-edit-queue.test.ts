import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { discoverCalendars } from '@/services/caldav/discovery';
import { prepareTaskGroupMove } from '@/services/caldav/task-group-move';
import type { PreparedTaskMove } from '@/services/caldav/tasks';
import type { CalDAVCalendar } from '@/services/caldav/types';
import { editBasicTask, parseVTodoResource } from '@/services/caldav/vtodo';
import { escapeXmlText } from '@/services/caldav/xml';
import { migrateStorage } from '@/services/storage/schema';
import { createTaskEditQueue } from '@/services/storage/task-edit-queue';
import { createTaskEditReplayer } from '@/services/sync/replay-task-edits';

jest.mock('@/services/caldav/discovery', () => ({ discoverCalendars: jest.fn() }));

const account = { serverUrl: 'https://example.test', loginName: 'one', appPassword: 'mock' };
const other = { ...account, loginName: 'two' };
const calendar: CalDAVCalendar = {
  url: `${account.serverUrl}/tasks/`,
  displayName: 'Tasks',
  isOwned: true,
  isSharedWithMe: false,
  canRead: true,
  canWrite: true,
  isTaskList: true,
  ownerUrl: null,
  components: ['VTODO'],
  sharedAddresses: [],
};
const source =
  'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:fixture\r\nSUMMARY:Old\r\nX-CUSTOM:preserve\r\nEND:VTODO\r\nEND:VCALENDAR\r\n';
const task = {
  url: `${calendar.url}first.ics`,
  etag: '"original"',
  resource: parseVTodoResource(source),
};
const second = { ...task, url: `${calendar.url}second.ics` };
const destination = { ...calendar, url: `${account.serverUrl}/other/`, displayName: 'Destination' };
const movedUrl = `${destination.url}first.ics`;
const change = { summary: 'Updated' };
const discover = jest.mocked(discoverCalendars);
const discovered = {
  calendars: [calendar],
  principalUrl: `${account.serverUrl}/principal/`,
  homeSetUrl: `${account.serverUrl}/home/`,
  davRootUrl: `${account.serverUrl}/dav/`,
  capabilities: { sharing: false },
};

function linkedGroup() {
  const child = {
    url: `${calendar.url}child.ics`,
    etag: '"child-original"',
    resource: parseVTodoResource(source.replace('UID:fixture', 'UID:child\r\nRELATED-TO:fixture')),
  };
  const grandchild = {
    url: `${calendar.url}grandchild.ics`,
    etag: '"grandchild-original"',
    resource: parseVTodoResource(
      source.replace('UID:fixture', 'UID:grandchild\r\nRELATED-TO:child'),
    ),
  };
  const members = prepareTaskGroupMove(account, calendar, destination, task, [
    task,
    child,
    grandchild,
  ])!;
  return { members, child };
}

function beforeMove(member: PreparedTaskMove) {
  return { url: member.taskUrl, etag: member.baseEtag, source: member.payload };
}

function afterMove(member: PreparedTaskMove) {
  return { url: member.destinationTaskUrl, etag: '"destination"', source: member.payload };
}

function adapter(sqlite: DatabaseSync) {
  return {
    async execAsync(sql: string) {
      sqlite.exec(sql);
    },
    async getFirstAsync<T>(sql: string, ...params: (string | number)[]) {
      return (sqlite.prepare(sql).get(...params) as T | undefined) ?? null;
    },
    async getAllAsync<T>(sql: string, ...params: (string | number)[]) {
      return sqlite.prepare(sql).all(...params) as T[];
    },
    async runAsync(sql: string, ...params: (string | number | null)[]) {
      return { changes: Number(sqlite.prepare(sql).run(...params).changes) };
    },
  };
}

let dir: string;
let sqlite: DatabaseSync;
let queue: ReturnType<typeof createTaskEditQueue>;

async function open() {
  sqlite = new DatabaseSync(join(dir, 'tasks.db'));
  const db = adapter(sqlite);
  await migrateStorage(db);
  queue = createTaskEditQueue(async () => db);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'task-edit-queue-'));
  await open();
  discover.mockReset().mockResolvedValue(discovered);
});

afterEach(() => {
  sqlite.close();
  rmSync(dir, { recursive: true });
});

it('persists exact payloads across reopening and isolates accounts even for the same URL', async () => {
  await queue.enqueue(account, calendar, task, change);
  await queue.enqueue(other, calendar, task, { summary: 'Other account' });
  sqlite.close();
  await open();
  const edit = await queue.first(account);
  expect(edit).toMatchObject({
    listUrl: calendar.url,
    taskUrl: task.url,
    baseEtag: task.etag,
    payload: source.replace('SUMMARY:Old', 'SUMMARY:Updated'),
  });
  expect((await queue.first(other))?.payload).toContain('SUMMARY:Other account');
  await expect(queue.acknowledge(other, edit!.id)).rejects.toThrow('Could not acknowledge');
  expect(await queue.first(account)).toEqual(edit);
});

it('refuses weak revisions, read-only lists, foreign origins and duplicate pending edits', async () => {
  await expect(
    queue.enqueue(account, calendar, { ...task, etag: null }, change),
  ).rejects.toMatchObject({ code: 'conflict' });
  await expect(
    queue.enqueue(account, calendar, { ...task, etag: 'W/"weak"' }, change),
  ).rejects.toMatchObject({ code: 'conflict' });
  await expect(
    queue.enqueue(account, { ...calendar, canWrite: false }, task, change),
  ).rejects.toMatchObject({ code: 'forbidden' });
  await expect(
    queue.enqueue({ ...account, serverUrl: 'https://other.test' }, calendar, task, change),
  ).rejects.toMatchObject({ code: 'bad_request' });
  expect(await queue.first(account)).toBeNull();
  const results = await Promise.allSettled([
    queue.enqueue(account, calendar, task, change),
    queue.enqueue(account, calendar, task, change),
  ]);
  expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
});

it('replays FIFO, acknowledges only confirmed writes, and stops at a conflict', async () => {
  await queue.enqueue(account, calendar, task, change);
  await queue.enqueue(account, calendar, second, change);
  await queue.enqueue(account, calendar, { ...task, url: `${calendar.url}third.ics` }, change);
  const fetchImpl = jest
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 412 }))
    .mockResolvedValueOnce(
      new Response(
        source
          .replace('SUMMARY:Old', 'SUMMARY:Updated')
          .replace('X-CUSTOM:preserve', 'X-CUSTOM:server'),
      ),
    );
  const replay = createTaskEditReplayer(queue, { fetchImpl });
  await expect(replay(account)).resolves.toMatchObject({ status: 'conflict', applied: 1 });
  expect(fetchImpl.mock.calls.map(([url, request]) => [url, request.method])).toEqual([
    [task.url, 'PUT'],
    [second.url, 'PUT'],
    [second.url, 'GET'],
  ]);
  expect(fetchImpl).toHaveBeenNthCalledWith(
    1,
    task.url,
    expect.objectContaining({
      method: 'PUT',
      headers: expect.objectContaining({ 'If-Match': task.etag }),
      body: source.replace('SUMMARY:Old', 'SUMMARY:Updated'),
    }),
  );
  expect(await queue.first(account)).toMatchObject({ taskUrl: second.url, baseEtag: task.etag });
  expect(sqlite.prepare('SELECT count(*) AS count FROM pending_operations').get()).toMatchObject({
    count: 2,
  });
});

it('retains edits when discovery fails or the list is no longer writable', async () => {
  await queue.enqueue(account, calendar, task, change);
  const before = await queue.first(account);
  const fetchImpl = jest.fn();
  const replay = createTaskEditReplayer(queue, { fetchImpl });
  discover.mockRejectedValueOnce(new Error('Offline'));
  await expect(replay(account)).resolves.toMatchObject({ status: 'failed', applied: 0 });
  const original = await discover(account);
  discover.mockResolvedValueOnce({ ...original, calendars: [{ ...calendar, canWrite: false }] });
  await expect(replay(account)).resolves.toMatchObject({ status: 'conflict', applied: 0 });
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(await queue.first(account)).toEqual({ ...before, conflicted: 1 });
});

it('keeps conflicts across reopening, does not retry them, and scopes discard to the account', async () => {
  await queue.enqueue(account, calendar, task, change);
  await queue.enqueue(account, calendar, second, change);
  const fetchImpl = jest
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 412 }))
    .mockResolvedValueOnce(new Response(source));
  await expect(createTaskEditReplayer(queue, { fetchImpl })(account)).resolves.toMatchObject({
    status: 'conflict',
  });
  sqlite.close();
  await open();
  const [conflict, waiting] = await queue.list(account);
  expect(conflict.conflicted).toBe(1);
  await expect(createTaskEditReplayer(queue, { fetchImpl })(account)).resolves.toMatchObject({
    status: 'conflict',
  });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  await queue.discardConflict(other, conflict.id);
  await queue.discardConflict(account, waiting.id);
  expect(await queue.list(account)).toEqual([conflict, waiting]);
  await queue.discardConflict(account, conflict.id);
  expect(await queue.list(account)).toEqual([waiting]);
});

it('requeues selected local fields against the reviewed revision without replacing other server properties', async () => {
  await queue.enqueue(account, calendar, task, { summary: 'Local title', notes: 'Local notes' });
  const queued = (await queue.first(account))!;
  await queue.markConflict(account, queued.id);
  const conflicted = (await queue.first(account))!;
  const serverBody = editBasicTask(source.replace('X-CUSTOM:preserve', 'X-CUSTOM:server'), {
    notes: 'Server notes',
  });
  const reviewed = { ...task, etag: '"reviewed"', resource: parseVTodoResource(serverBody) };

  await expect(
    queue.resolveEditConflict(other, conflicted, calendar, reviewed, change),
  ).rejects.toMatchObject({ code: 'conflict' });
  const replacement = {
    ...reviewed,
    resource: parseVTodoResource(serverBody.replace('UID:fixture', 'UID:different')),
  };
  await expect(
    queue.resolveEditConflict(account, conflicted, calendar, replacement, change),
  ).rejects.toMatchObject({ code: 'conflict' });
  expect(await queue.first(account)).toEqual(conflicted);

  await queue.resolveEditConflict(account, conflicted, calendar, reviewed, {
    summary: 'Local title',
  });
  const rebased = (await queue.first(account))!;
  expect(rebased).toMatchObject({
    id: queued.id,
    conflicted: 0,
    baseEtag: '"reviewed"',
    payload: serverBody.replace('SUMMARY:Old', 'SUMMARY:Local title'),
  });
  const fetchImpl = jest
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 412 }))
    .mockResolvedValueOnce(new Response(serverBody.replace('Server notes', 'Newer server notes')));
  const replay = createTaskEditReplayer(queue, { fetchImpl });
  await expect(replay(account)).resolves.toMatchObject({ status: 'conflict', applied: 0 });
  expect(fetchImpl).toHaveBeenNthCalledWith(
    1,
    task.url,
    expect.objectContaining({
      method: 'PUT',
      headers: expect.objectContaining({ 'If-Match': '"reviewed"' }),
    }),
  );
  expect(await queue.first(account)).toEqual({ ...rebased, conflicted: 1 });
});

it.each([201, 412])(
  'replays a durable creation without overwriting an existing task (HTTP %i)',
  async (status) => {
    await queue.enqueueCreation(
      account,
      calendar,
      'new-task',
      'New task',
      new Date('2026-11-25T10:30:00Z'),
    );
    sqlite.close();
    await open();
    const creation = await queue.first(account);
    expect(creation).toMatchObject({ taskUrl: `${calendar.url}new-task.ics`, baseEtag: null });
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(new Response(null, { status }))
      .mockResolvedValueOnce(new Response(source));
    await expect(createTaskEditReplayer(queue, { fetchImpl })(account)).resolves.toMatchObject(
      status === 201 ? { status: 'complete', applied: 1 } : { status: 'conflict', applied: 0 },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(status === 201 ? 1 : 2);
    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      creation?.taskUrl,
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({ 'If-None-Match': '*' }),
        body: creation?.payload,
      }),
    );
    if (status === 201) expect(await queue.first(account)).toBeNull();
    else expect(await queue.first(account)).toEqual({ ...creation, conflicted: 1 });
  },
);

it.each(['creation', 'edit'] as const)(
  'acknowledges a queued %s only after reading back its exact payload following a lost response',
  async (kind) => {
    if (kind === 'creation') {
      await queue.enqueueCreation(account, calendar, 'new-task', 'New task', new Date());
    } else {
      await queue.enqueue(account, calendar, task, change);
    }
    const pending = (await queue.first(account))!;
    const fetchImpl = jest
      .fn()
      .mockRejectedValueOnce(new Error('Connection lost after write'))
      .mockResolvedValueOnce(new Response(null, { status: 412 }))
      .mockResolvedValueOnce(new Response(pending.payload, { headers: { ETag: '"current"' } }));
    const replay = createTaskEditReplayer(queue, { fetchImpl });
    await expect(replay(account)).resolves.toMatchObject({ status: 'failed', applied: 0 });
    expect(await queue.first(account)).toEqual(pending);
    await expect(replay(account)).resolves.toEqual({ status: 'complete', applied: 1 });
    expect(await queue.first(account)).toBeNull();
    const precondition =
      pending.baseEtag === null ? { 'If-None-Match': '*' } : { 'If-Match': pending.baseEtag };
    expect(fetchImpl.mock.calls).toEqual([
      [
        pending.taskUrl,
        expect.objectContaining({ method: 'PUT', headers: expect.objectContaining(precondition) }),
      ],
      [
        pending.taskUrl,
        expect.objectContaining({ method: 'PUT', headers: expect.objectContaining(precondition) }),
      ],
      [pending.taskUrl, expect.objectContaining({ method: 'GET' })],
    ]);
  },
);

it('keeps an unconfirmed write retryable when read-back is temporarily unavailable', async () => {
  await queue.enqueue(account, calendar, task, change);
  const pending = (await queue.first(account))!;
  const fetchImpl = jest
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 412 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 412 }))
    .mockResolvedValueOnce(new Response(pending.payload));
  const replay = createTaskEditReplayer(queue, { fetchImpl });
  await expect(replay(account)).resolves.toMatchObject({
    status: 'failed',
    applied: 0,
    error: { status: 503 },
  });
  expect(await queue.first(account)).toEqual(pending);
  await expect(replay(account)).resolves.toEqual({ status: 'complete', applied: 1 });
  expect(await queue.first(account)).toBeNull();
});

it('does not overlap replay for an account or discard a write with no confirmed response', async () => {
  await queue.enqueue(account, calendar, task, change);
  let fail!: (error: Error) => void;
  let started!: () => void;
  const requestStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const fetchImpl = jest.fn().mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
        started();
      }),
  );
  const replay = createTaskEditReplayer(queue, { fetchImpl });
  const pending = replay(account);
  await expect(replay(account)).rejects.toThrow('already running');
  // Resolve the transport only after it has received the request.
  await requestStarted;
  fail(new Error('Connection lost'));
  await expect(pending).resolves.toMatchObject({ status: 'failed', applied: 0 });
  expect(await queue.first(account)).toMatchObject({ baseEtag: task.etag });
  fetchImpl
    .mockResolvedValueOnce(new Response(null, { status: 412 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(replay(account)).resolves.toMatchObject({ status: 'conflict', applied: 0 });
  expect(fetchImpl).toHaveBeenCalledTimes(3);
});

it('drains confirmed edits without touching another account’s queue', async () => {
  await queue.enqueue(account, calendar, task, change);
  await queue.enqueue(other, calendar, task, change);
  const fetchImpl = jest.fn().mockResolvedValueOnce(new Response(null, { status: 204 }));
  const replay = createTaskEditReplayer(queue, { fetchImpl });
  await expect(replay(account)).resolves.toEqual({ status: 'complete', applied: 1 });
  await expect(replay(account)).resolves.toEqual({ status: 'complete', applied: 0 });
  expect(await queue.first(account)).toBeNull();
  expect(await queue.first(other)).not.toBeNull();
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(discover).toHaveBeenCalledTimes(1);
});

function taskSnapshot(...entries: { url: string; etag: string; source: string }[]) {
  const body = entries
    .map(
      ({ url, etag, source: body }) => `
    <d:response><d:href>${url}</d:href><d:propstat><d:prop>
    <d:getetag>${etag}</d:getetag>
    <c:calendar-data>${escapeXmlText(body).replace(/\r/g, '&#13;')}</c:calendar-data>
    </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
    )
    .join('');
  return new Response(
    `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${body}</d:multistatus>`,
    { status: 207 },
  );
}

it('persists queued deletion and replays it with the original conditional revision', async () => {
  await queue.enqueueDeletion(account, calendar, task);
  sqlite.close();
  await open();
  expect(await queue.first(account)).toMatchObject({
    kind: 'task-delete',
    baseEtag: task.etag,
    taskUrl: task.url,
    payload: source,
  });
  const fetchImpl = jest
    .fn()
    .mockResolvedValueOnce(taskSnapshot({ url: task.url, etag: task.etag, source }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  await expect(createTaskEditReplayer(queue, { fetchImpl })(account)).resolves.toEqual({
    status: 'complete',
    applied: 1,
  });
  expect(fetchImpl).toHaveBeenNthCalledWith(
    2,
    task.url,
    expect.objectContaining({
      method: 'DELETE',
      headers: expect.objectContaining({ 'If-Match': task.etag }),
    }),
  );
  expect(await queue.first(account)).toBeNull();
});

it.each(['changed revision', 'new subtask', 'already absent'] as const)(
  'does not send DELETE when the complete server snapshot shows %s',
  async (state) => {
    await queue.enqueueDeletion(account, calendar, task);
    const entries = [
      { url: task.url, etag: state === 'changed revision' ? '"newer"' : task.etag, source },
    ];
    if (state === 'new subtask') {
      entries.push({
        url: second.url,
        etag: '"child"',
        source: source.replace('UID:fixture', 'UID:child\r\nRELATED-TO:fixture'),
      });
    }
    const absent = state === 'already absent';
    const fetchImpl = jest.fn().mockResolvedValueOnce(taskSnapshot(...(absent ? [] : entries)));
    await expect(createTaskEditReplayer(queue, { fetchImpl })(account)).resolves.toMatchObject(
      absent ? { status: 'complete', applied: 1 } : { status: 'conflict', applied: 0 },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      calendar.url,
      expect.objectContaining({ method: 'REPORT' }),
    );
    if (absent) expect(await queue.first(account)).toBeNull();
    else expect(await queue.first(account)).toMatchObject({ kind: 'task-delete', conflicted: 1 });
  },
);

it('replays a durable move with its original revision and recovers after a lost response', async () => {
  await queue.enqueueMove(account, calendar, destination, task);
  const original = (await queue.first(account))!;
  await expect(
    queue.enqueue(account, destination, { ...task, url: movedUrl }, change),
  ).rejects.toMatchObject({ code: 'conflict' });
  sqlite.close();
  await open();
  expect(await queue.first(account)).toEqual(original);
  expect(original).toMatchObject({
    kind: 'task-move',
    baseEtag: task.etag,
    payload: source,
    destinationListUrl: destination.url,
    destinationTaskUrl: movedUrl,
  });
  discover.mockResolvedValue({ ...discovered, calendars: [calendar, destination] });
  const fetchImpl = jest
    .fn()
    .mockResolvedValueOnce(taskSnapshot({ url: task.url, etag: task.etag, source }))
    .mockResolvedValueOnce(taskSnapshot())
    .mockRejectedValueOnce(new Error('Connection lost after MOVE'))
    .mockResolvedValueOnce(taskSnapshot())
    .mockResolvedValueOnce(taskSnapshot({ url: movedUrl, etag: '"moved"', source }));
  const prepareReminder = jest.fn(async () => {});
  const replay = createTaskEditReplayer(queue, { fetchImpl }, async (_, __, move) => {
    await move(prepareReminder);
    return true;
  });
  await expect(replay(account)).resolves.toMatchObject({ status: 'failed', applied: 0 });
  expect(await queue.first(account)).toEqual(original);
  await expect(replay(account)).resolves.toEqual({ status: 'complete', applied: 1 });
  expect(await queue.first(account)).toBeNull();
  expect(prepareReminder).toHaveBeenCalledTimes(1);
  expect(prepareReminder).toHaveBeenCalledWith(movedUrl, source);
  expect(fetchImpl.mock.calls.map(([, request]) => request.method)).toEqual([
    'REPORT',
    'REPORT',
    'MOVE',
    'REPORT',
    'REPORT',
  ]);
  expect(fetchImpl).toHaveBeenNthCalledWith(
    3,
    task.url,
    expect.objectContaining({
      headers: expect.objectContaining({
        'If-Match': task.etag,
        Overwrite: 'F',
        Destination: movedUrl,
      }),
      body: undefined,
    }),
  );
});

it.each(['newer revision', 'same path with other data', 'lost permission'] as const)(
  'retains a move conflict without writing when replay finds %s',
  async (state) => {
    await queue.enqueueMove(account, calendar, destination, task);
    discover.mockResolvedValue({
      ...discovered,
      calendars: [calendar, { ...destination, canWrite: state !== 'lost permission' }],
    });
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        state === 'same path with other data'
          ? taskSnapshot()
          : taskSnapshot({ url: task.url, etag: '"changed"', source }),
      )
      .mockResolvedValueOnce(
        taskSnapshot({
          url: movedUrl,
          etag: '"destination"',
          source: source.replace('SUMMARY:Old', 'SUMMARY:Other'),
        }),
      );
    await expect(createTaskEditReplayer(queue, { fetchImpl })(account)).resolves.toMatchObject({
      status: 'conflict',
      applied: 0,
    });
    expect(await queue.first(account)).toMatchObject({ kind: 'task-move', conflicted: 1 });
    expect(fetchImpl.mock.calls.every(([, request]) => request.method === 'REPORT')).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(
      state === 'lost permission' ? 0 : state === 'newer revision' ? 1 : 2,
    );
  },
);

it('resumes a group after process restart and a lost middle MOVE response', async () => {
  const { members, child } = linkedGroup();
  await queue.enqueueGroupMove(account, calendar, members);
  const pending = (await queue.first(account))!;
  expect(pending).toMatchObject({ kind: 'task-group-move', groupTasks: JSON.stringify(members) });
  await expect(queue.enqueue(account, calendar, child, change)).rejects.toMatchObject({
    code: 'conflict',
  });
  await expect(
    queue.enqueue(account, destination, { ...child, url: members[1].destinationTaskUrl }, change),
  ).rejects.toMatchObject({ code: 'conflict' });
  discover.mockResolvedValue({ ...discovered, calendars: [calendar, destination] });
  const fetchImpl = jest
    .fn()
    .mockResolvedValueOnce(taskSnapshot(...members.map(beforeMove)))
    .mockResolvedValueOnce(taskSnapshot())
    .mockResolvedValueOnce(new Response(null, { status: 201 }))
    .mockRejectedValueOnce(new Error('Connection lost after moving the child'));
  await expect(createTaskEditReplayer(queue, { fetchImpl })(account)).resolves.toMatchObject({
    status: 'failed',
    applied: 0,
  });

  sqlite.close();
  await open();
  expect(await queue.first(account)).toEqual(pending);
  fetchImpl
    .mockResolvedValueOnce(taskSnapshot(beforeMove(members[2])))
    .mockResolvedValueOnce(taskSnapshot(...members.slice(0, 2).map(afterMove)))
    .mockResolvedValueOnce(new Response(null, { status: 201 }));
  const prepareReminder = jest.fn(async () => {});
  const replay = createTaskEditReplayer(queue, { fetchImpl }, async (_, __, move) => {
    await move(prepareReminder);
    return true;
  });
  await expect(replay(account)).resolves.toEqual({ status: 'complete', applied: 1 });
  expect(await queue.first(account)).toBeNull();
  expect(prepareReminder).toHaveBeenCalledTimes(1);
  expect(prepareReminder).toHaveBeenCalledWith(members[2].destinationTaskUrl, members[2].payload);
  const writes = fetchImpl.mock.calls.filter(([, request]) => request.method !== 'REPORT');
  expect(writes).toEqual(
    members.map((member) => [
      member.taskUrl,
      expect.objectContaining({
        method: 'MOVE',
        body: undefined,
        headers: expect.objectContaining({
          Destination: member.destinationTaskUrl,
          Overwrite: 'F',
          'If-Match': member.baseEtag,
        }),
      }),
    ]),
  );
});

it('pauses the whole remaining group for a collision and keeps the partial move recoverable', async () => {
  const { members } = linkedGroup();
  await queue.enqueueGroupMove(account, calendar, members);
  const pending = (await queue.first(account))!;
  discover.mockResolvedValue({ ...discovered, calendars: [calendar, destination] });
  const fetchImpl = jest
    .fn()
    .mockResolvedValueOnce(taskSnapshot(...members.slice(1).map(beforeMove)))
    .mockResolvedValueOnce(
      taskSnapshot(afterMove(members[0]), {
        ...afterMove(members[2]),
        source: source.replace('UID:fixture', 'UID:other'),
      }),
    );
  const replay = createTaskEditReplayer(queue, { fetchImpl });
  await expect(replay(account)).resolves.toMatchObject({ status: 'conflict', applied: 0 });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  await queue.discardConflict(account, pending.id);
  expect(await queue.first(account)).toEqual({ ...pending, conflicted: 1 });
  await expect(queue.retryGroupMove(other, pending.id)).rejects.toMatchObject({ code: 'conflict' });
  await queue.retryGroupMove(account, pending.id);

  fetchImpl
    .mockResolvedValueOnce(taskSnapshot(...members.slice(1).map(beforeMove)))
    .mockResolvedValueOnce(taskSnapshot(afterMove(members[0])))
    .mockResolvedValueOnce(new Response(null, { status: 201 }))
    .mockResolvedValueOnce(new Response(null, { status: 201 }));
  await expect(replay(account)).resolves.toEqual({ status: 'complete', applied: 1 });
  expect(await queue.first(account)).toBeNull();
  expect(
    fetchImpl.mock.calls.filter(([, request]) => request.method === 'MOVE').map(([url]) => url),
  ).toEqual(members.slice(1).map(({ taskUrl }) => taskUrl));
});

it('does not continue a group if a new outside task points to a member', async () => {
  const { members } = linkedGroup();
  await queue.enqueueGroupMove(account, calendar, members);
  discover.mockResolvedValue({ ...discovered, calendars: [calendar, destination] });
  const outsider = source.replace('UID:fixture', 'UID:unrelated\r\nRELATED-TO:child');
  const fetchImpl = jest
    .fn()
    .mockResolvedValueOnce(
      taskSnapshot(...members.slice(1).map(beforeMove), {
        url: `${calendar.url}new-child.ics`,
        etag: '"other"',
        source: outsider,
      }),
    )
    .mockResolvedValueOnce(taskSnapshot(afterMove(members[0])));
  await expect(createTaskEditReplayer(queue, { fetchImpl })(account)).resolves.toMatchObject({
    status: 'conflict',
    applied: 0,
  });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(await queue.first(account)).toMatchObject({ kind: 'task-group-move', conflicted: 1 });
});

// ---------------------------------------------------------------------------
// Interruption and failure injection (#223): an interrupted replay or a
// transient failure must leave the queue resumable — no duplicate writes, no
// lost edits, and no acknowledgement without a confirmed server write.
// ---------------------------------------------------------------------------

async function enqueueKind(kind: 'create' | 'edit' | 'delete' | 'move') {
  if (kind === 'create') {
    await queue.enqueueCreation(account, calendar, 'new-task', 'New task', new Date());
  } else if (kind === 'edit') {
    await queue.enqueue(account, calendar, task, change);
  } else if (kind === 'delete') {
    await queue.enqueueDeletion(account, calendar, task);
  } else {
    await queue.enqueueMove(account, calendar, destination, task);
    discover.mockResolvedValue({ ...discovered, calendars: [calendar, destination] });
  }
  return (await queue.first(account))!;
}

it.each(['create', 'edit', 'delete', 'move'] as const)(
  'resumes an interrupted %s replay idempotently after an abort before any write',
  async (kind) => {
    const original = await enqueueKind(kind);
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = jest.fn();
    await expect(
      createTaskEditReplayer(queue, { fetchImpl })(account, controller.signal),
    ).resolves.toMatchObject({ status: 'failed', applied: 0, pendingId: original.id });
    // Nothing was sent and nothing changed: the edit is byte-identical.
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await queue.first(account)).toEqual(original);

    // The next attempt writes each resource exactly once.
    const fetch =
      kind === 'create'
        ? jest.fn().mockResolvedValueOnce(new Response(null, { status: 201 }))
        : kind === 'edit'
          ? jest.fn().mockResolvedValueOnce(new Response(null, { status: 204 }))
          : kind === 'delete'
            ? jest
                .fn()
                .mockResolvedValueOnce(taskSnapshot({ url: task.url, etag: task.etag, source }))
                .mockResolvedValueOnce(new Response(null, { status: 204 }))
            : jest
                .fn()
                .mockResolvedValueOnce(taskSnapshot({ url: task.url, etag: task.etag, source }))
                .mockResolvedValueOnce(taskSnapshot())
                .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(createTaskEditReplayer(queue, { fetchImpl: fetch })(account)).resolves.toEqual({
      status: 'complete',
      applied: 1,
    });
    expect(fetch).toHaveBeenCalledTimes(kind === 'delete' ? 2 : kind === 'move' ? 3 : 1);
    expect(await queue.first(account)).toBeNull();
  },
);

it('keeps the queue resumable when an abort interrupts a replay between two edits', async () => {
  await queue.enqueue(account, calendar, task, change);
  await queue.enqueue(account, calendar, second, change);
  const controller = new AbortController();
  // The first write confirms, then the signal trips before the next one.
  const fetchImpl = jest.fn().mockImplementation(async () => {
    controller.abort();
    return new Response(null, { status: 204 });
  });
  await expect(
    createTaskEditReplayer(queue, { fetchImpl })(account, controller.signal),
  ).resolves.toMatchObject({ status: 'failed', applied: 1 });
  // The confirmed edit was acknowledged; the second was never sent.
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(fetchImpl).toHaveBeenCalledWith(task.url, expect.anything());
  expect(await queue.first(account)).toMatchObject({ taskUrl: second.url, conflicted: 0 });
  expect(sqlite.prepare('SELECT count(*) AS count FROM pending_operations').get()).toMatchObject({
    count: 1,
  });

  const retry = jest.fn().mockResolvedValueOnce(new Response(null, { status: 204 }));
  await expect(createTaskEditReplayer(queue, { fetchImpl: retry })(account)).resolves.toEqual({
    status: 'complete',
    applied: 1,
  });
  expect(retry).toHaveBeenCalledTimes(1);
  expect(retry).toHaveBeenCalledWith(second.url, expect.anything());
  expect(await queue.first(account)).toBeNull();
});

it.each(['a network error', 'HTTP 503'] as const)(
  'retains an edit after a transient %s and completes on retry',
  async (failure) => {
    await queue.enqueue(account, calendar, task, change);
    const original = (await queue.first(account))!;
    const fetchImpl = jest.fn().mockImplementationOnce(async () => {
      if (failure === 'HTTP 503') return new Response(null, { status: 503 });
      throw new Error('Network request failed');
    });
    await expect(createTaskEditReplayer(queue, { fetchImpl })(account)).resolves.toMatchObject({
      status: 'failed',
      applied: 0,
      pendingId: original.id,
    });
    // A transient failure is not a conflict: the edit stays retryable, intact.
    expect(await queue.first(account)).toEqual(original);

    const retry = jest.fn().mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(createTaskEditReplayer(queue, { fetchImpl: retry })(account)).resolves.toEqual({
      status: 'complete',
      applied: 1,
    });
    expect(retry).toHaveBeenCalledWith(
      task.url,
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({ 'If-Match': task.etag }),
        body: source.replace('SUMMARY:Old', 'SUMMARY:Updated'),
      }),
    );
    expect(await queue.first(account)).toBeNull();
  },
);
