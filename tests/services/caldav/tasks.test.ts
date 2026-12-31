import {
  createTask,
  createSubtask,
  deleteTask,
  listTasks,
  moveTask,
  readTask,
  refreshTaskSnapshot,
  setTaskParent,
  snapshotTasks,
  updateTask,
  type SavedTask,
  type TaskSnapshot,
} from '@/services/caldav/tasks';
import type { CalDAVCalendar } from '@/services/caldav/types';
import { parseVTodoResource } from '@/services/caldav/vtodo';
import { escapeXmlText } from '@/services/caldav/xml';

const credentials = {
  serverUrl: 'https://cloud.example.test',
  loginName: 'user',
  appPassword: 'mock',
};
const calendar: CalDAVCalendar = {
  url: `${credentials.serverUrl}/calendars/user/tasks/`,
  isTaskList: true,
  isOwned: true,
  isSharedWithMe: false,
  canRead: true,
  canWrite: true,
  components: ['VTODO'],
  displayName: 'Tasks',
  ownerUrl: null,
  sharedAddresses: [],
};
const at = new Date('2026-11-25T10:30:00Z');
const url = `${calendar.url}task.ics`;
const alarm = 'BEGIN:VALARM\r\nDESCRIPTION:Alarm\r\nX-EXTENSION:opaque\r\nEND:VALARM\r\n';
const source = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:task\r\nSUMMARY;LANGUAGE=en:Old\r\nSTATUS:NEEDS-ACTION\r\nX-UNKNOWN:keep  \r\n${alarm}END:VTODO\r\nEND:VCALENDAR\r\n`;
const task = { url, etag: '"one"', resource: parseVTodoResource(source) };

const destination = { ...calendar, url: `${credentials.serverUrl}/calendars/user/other/` };

function multistatus(...entries: string[]): Response {
  return new Response(
    `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${entries.join('')}</d:multistatus>`,
    { status: 207 },
  );
}

function propstat(properties: string, status = '200 OK') {
  return `<d:propstat><d:prop>${properties}</d:prop><d:status>HTTP/1.1 ${status}</d:status></d:propstat>`;
}

function entry(href: string, etag: string, body?: string) {
  const data =
    body === undefined
      ? ''
      : `<c:calendar-data>${escapeXmlText(body).replace(/\r/g, '&#13;')}</c:calendar-data>`;
  return `<d:response><d:href>${escapeXmlText(href)}</d:href>${propstat(`<d:getetag>${etag}</d:getetag>${data}`)}</d:response>`;
}

function snapshot(child = source, parent?: string) {
  const parentUrl = `${calendar.url}parent.ics`;
  return jest
    .fn()
    .mockResolvedValueOnce(
      multistatus(
        entry(url, '"one"', child),
        ...(parent ? [entry(parentUrl, '"parent"', parent)] : []),
      ),
    );
}

describe('task hierarchy and moves', () => {
  it('creates a child with the parent link in its initial conditional PUT', async () => {
    const fetchImpl = snapshot().mockResolvedValueOnce(new Response(null, { status: 201 }));
    const input = { uid: 'new-child', summary: 'Child', at };
    const childUrl = `${calendar.url}new-child.ics`;
    await expect(createSubtask(credentials, calendar, task, input, { fetchImpl })).resolves.toBe(
      childUrl,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      childUrl,
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({ 'If-None-Match': '*' }),
      }),
    );
    const body = fetchImpl.mock.calls[1][1].body as string;
    expect(parseVTodoResource(body).occurrences[0]).toMatchObject({
      uid: 'new-child',
      summary: 'Child',
      relationships: [{ type: 'PARENT', uid: 'task' }],
    });
  });

  it('does not create a child against a stale parent revision', async () => {
    const fetchImpl = snapshot();
    await expect(
      createSubtask(
        credentials,
        calendar,
        { ...task, etag: '"stale"' },
        { uid: 'new-child', summary: 'Child', at },
        { fetchImpl },
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  const parent = source.replace('UID:task', 'UID:parent');
  const linked = source.replace(
    'STATUS:NEEDS-ACTION',
    'RELATED-TO:old\r\nRELATED-TO;RELTYPE=SIBLING:sibling',
  );

  it.each(['parent', null])('updates only the parent link (%s)', async (parentUid) => {
    const fetchImpl = snapshot(linked, parent).mockResolvedValueOnce(
      new Response(null, { status: 204 }),
    );
    await setTaskParent(credentials, calendar, task, parentUid, { fetchImpl });
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      url,
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({ 'If-Match': '"one"' }),
        body: linked.replace('RELATED-TO:old\r\n', parentUid ? 'RELATED-TO:parent\r\n' : ''),
      }),
    );
  });

  it('rejects a cycle seen in the current list', async () => {
    const fetchImpl = snapshot(source, parent.replace('STATUS:NEEDS-ACTION', 'RELATED-TO:task'));
    await expect(
      setTaskParent(credentials, calendar, task, 'parent', { fetchImpl }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('moves with a source revision and without overwriting or resending the task', async () => {
    const fetchImpl = snapshot()
      .mockResolvedValueOnce(multistatus())
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    const newUrl = `${destination.url}task.ics`;
    const prepare = jest.fn(async () => {
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });
    await expect(
      moveTask(credentials, calendar, destination, task, { fetchImpl }, prepare),
    ).resolves.toBe(newUrl);
    expect(prepare).toHaveBeenCalledWith(newUrl, expect.objectContaining({ url, etag: task.etag }));
    expect(fetchImpl).toHaveBeenNthCalledWith(
      3,
      url,
      expect.objectContaining({
        method: 'MOVE',
        body: undefined,
        headers: expect.objectContaining({
          Destination: newUrl,
          Overwrite: 'F',
          'If-Match': '"one"',
        }),
      }),
    );
  });

  it.each([false, true])(
    'moves the entire recurring resource unless an exception has links (%s)',
    async (linked) => {
      const recurring = source
        .replace(
          'UID:task\r\n',
          'UID:task\r\nDTSTART:20261125T103000Z\r\nRRULE:FREQ=DAILY;COUNT=4\r\n',
        )
        .replace(
          'END:VCALENDAR\r\n',
          `BEGIN:VTODO\r\nUID:task\r\nRECURRENCE-ID:20261126T103000Z\r\nSUMMARY:Exception\r\n${linked ? 'RELATED-TO:another\r\n' : ''}END:VTODO\r\nEND:VCALENDAR\r\n`,
        );
      const series = { ...task, resource: parseVTodoResource(recurring) };
      const fetchImpl = snapshot(recurring)
        .mockResolvedValueOnce(multistatus())
        .mockResolvedValueOnce(new Response(null, { status: 201 }));
      const moved = moveTask(credentials, calendar, destination, series, { fetchImpl });
      if (linked) {
        await expect(moved).rejects.toMatchObject({ code: 'bad_request' });
        expect(fetchImpl).not.toHaveBeenCalled();
      } else {
        const newUrl = `${destination.url}task.ics`;
        await expect(moved).resolves.toBe(newUrl);
        expect(fetchImpl).toHaveBeenNthCalledWith(
          3,
          url,
          expect.objectContaining({
            method: 'MOVE',
            body: undefined,
            headers: expect.objectContaining({
              Destination: newUrl,
              Overwrite: 'F',
              'If-Match': task.etag,
            }),
          }),
        );
      }
    },
  );

  it('does not strand subtasks or overwrite a duplicate UID', async () => {
    const linkedChild = parent.replace('STATUS:NEEDS-ACTION', 'RELATED-TO:task');
    const fetchImpl = snapshot(source, linkedChild);
    await expect(
      moveTask(credentials, calendar, destination, task, { fetchImpl }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const duplicate = snapshot().mockResolvedValueOnce(
      multistatus(entry(`${destination.url}duplicate.ics`, '"other"', source)),
    );
    await expect(
      moveTask(credentials, calendar, destination, task, { fetchImpl: duplicate }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(duplicate).toHaveBeenCalledTimes(2);
  });

  it('refuses a stale hierarchy edit and a cross-origin move', async () => {
    const fetchImpl = snapshot();
    await expect(
      setTaskParent(credentials, calendar, { ...task, etag: '"old"' }, null, { fetchImpl }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const other = { ...destination, url: 'https://elsewhere.example.test/tasks/' };
    await expect(moveTask(credentials, calendar, other, task, { fetchImpl })).rejects.toMatchObject(
      { code: 'bad_request' },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('incremental task refresh', () => {
  const firstToken = 'https://example.test/sync/token?part=1&value=2';
  const nextToken = 'https://example.test/sync/token/2';
  const removedUrl = `${calendar.url}removed.ics`;
  const unchangedUrl = `${calendar.url}unchanged.ics`;
  const cached: TaskSnapshot<SavedTask> = {
    syncToken: firstToken,
    fullSyncAt: Date.now(),
    tasks: [
      { ...task, etag: null, syncRevision: task.etag },
      { ...task, url: removedUrl, etag: null, syncRevision: '"removed"' },
      { ...task, url: unchangedUrl, etag: null, syncRevision: '"steady"' },
    ],
  };
  const sync = (token: string, ...entries: string[]) =>
    multistatus(...entries, `<d:sync-token>${escapeXmlText(token)}</d:sync-token>`);
  const deleted = (href: string, status = 404) =>
    `<d:response><d:href>${escapeXmlText(href)}</d:href><d:status>HTTP/1.1 ${status}</d:status></d:response>`;

  it('uses only one sync-collection report for an unchanged task list', async () => {
    const fetchImpl = jest.fn().mockResolvedValueOnce(sync(nextToken));
    const result = await refreshTaskSnapshot(credentials, calendar, { fetchImpl }, cached);
    expect(result.syncToken).toBe(nextToken);
    expect(result.tasks.map(({ url, etag }) => [url, etag])).toEqual(
      cached.tasks.map(({ url, syncRevision }) => [url, syncRevision]),
    );
    expect(result.tasks[0].resource).toBe(task.resource);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1].body).toContain(escapeXmlText(firstToken));
  });

  it('confirms removals against a new inventory and retrieves only the changed task body', async () => {
    const changed = source.replace('Old', 'Changed');
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(sync(nextToken, deleted(removedUrl), entry(url, '"two"')))
      .mockResolvedValueOnce(sync(nextToken, entry(url, '"two"'), entry(unchangedUrl, '"steady"')))
      .mockResolvedValueOnce(multistatus(entry(url, '"two"', changed)));
    const result = await refreshTaskSnapshot(credentials, calendar, { fetchImpl }, cached);
    expect(result.syncToken).toBe(nextToken);
    expect(result.tasks.map(({ url }) => url)).toEqual([url, unchangedUrl]);
    expect(result.tasks[0].resource.serialize()).toBe(changed);
    expect(result.tasks[1].resource).toBe(cached.tasks[2].resource);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(fetchImpl.mock.calls[1][1].body).toContain('<D:sync-token></D:sync-token>');
    const request = fetchImpl.mock.calls[2][1].body;
    expect(request).toContain('<C:calendar-multiget');
    expect(request).toContain(new URL(url).pathname);
    expect(request).not.toContain('unchanged.ics');
    expect(request).not.toContain('removed.ics');
  });

  it('keeps a task reported as deleted when it is back at its original URL', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(sync(nextToken, deleted(url)))
      .mockResolvedValueOnce(
        sync(
          nextToken,
          entry(url, task.etag),
          entry(removedUrl, '"removed"'),
          entry(unchangedUrl, '"steady"'),
        ),
      );
    const result = await refreshTaskSnapshot(credentials, calendar, { fetchImpl }, cached);
    expect(result.syncToken).toBe(nextToken);
    expect(result.tasks.map(({ url }) => url)).toEqual(cached.tasks.map(({ url }) => url));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('rebuilds the whole snapshot when the stored token is rejected', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(sync(nextToken, entry(url, task.etag)));
    const result = await refreshTaskSnapshot(credentials, calendar, { fetchImpl }, cached);
    expect(result).toEqual({ tasks: [task], syncToken: nextToken, fullSyncAt: expect.any(Number) });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1][1].body).toContain('<D:sync-token></D:sync-token>');
  });

  it('rebuilds the inventory when a SabreDAV counter goes backward', async () => {
    const previous = { ...cached, syncToken: 'http://sabre.io/ns/sync/22' };
    const reset = 'http://sabre.io/ns/sync/2';
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(sync(reset))
      .mockResolvedValueOnce(sync(reset, entry(url, task.etag)));
    await expect(
      refreshTaskSnapshot(credentials, calendar, { fetchImpl }, previous),
    ).resolves.toMatchObject({ tasks: [task], syncToken: reset });
    expect(fetchImpl.mock.calls[1][1].body).toContain('<D:sync-token></D:sync-token>');
  });

  it('revalidates an old baseline even if the collection did not reject its token', async () => {
    const fetchImpl = jest.fn().mockResolvedValueOnce(sync(nextToken, entry(url, task.etag)));
    const { tasks, syncToken } = await refreshTaskSnapshot(
      credentials,
      calendar,
      { fetchImpl },
      { ...cached, fullSyncAt: Date.now() - 25 * 60 * 60 * 1000 },
    );
    expect(tasks).toEqual([task]);
    expect(syncToken).toBe(nextToken);
    expect(fetchImpl.mock.calls[0][1].body).toContain('<D:sync-token></D:sync-token>');
  });

  it('falls back to a complete list read rather than applying a truncated sync report', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(sync(nextToken, deleted(url), deleted(calendar.url, 507)))
      .mockResolvedValueOnce(multistatus(entry(url, task.etag), entry(removedUrl, '"removed"')));
    const result = await refreshTaskSnapshot(credentials, calendar, { fetchImpl }, cached);
    expect(result.syncToken).toBeNull();
    expect(result.tasks.map(({ url }) => url)).toEqual([url, removedUrl]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1][1].body).toContain('<C:calendar-query');
  });

  it('does not accept a delta if a resource changes before multiget', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(sync(nextToken, entry(url, '"two"')))
      .mockResolvedValueOnce(multistatus(entry(url, '"three"', source)));
    await expect(
      refreshTaskSnapshot(credentials, calendar, { fetchImpl }, cached),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(cached.syncToken).toBe(firstToken);
    expect(cached.tasks[0].resource.serialize()).toBe(source);
  });

  it('continues to filter only VTODO resources on mixed-component calendars', async () => {
    const mixed = { ...calendar, components: ['VEVENT', 'VTODO'] };
    const fetchImpl = jest.fn().mockResolvedValueOnce(multistatus(entry(url, task.etag)));
    await expect(refreshTaskSnapshot(credentials, mixed, { fetchImpl }, cached)).resolves.toEqual({
      tasks: [task],
      syncToken: null,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1].body).toContain('<C:comp-filter name="VTODO"/>');
  });
});

describe('task downloads', () => {
  it.each([
    ['https://another.example.test/tasks/private.ics', 'ORIGIN'],
    ['/other/private.ics', 'LIST'],
    [`${calendar.url}nested%2Fprivate.ics`, 'CHILD'],
    [`${calendar.url}private%ZZ.ics`, 'ESCAPE'],
    [`${calendar.url}private.ics?secret=value`, 'EXTRA'],
  ])('reports a redacted validation code (%s)', async (href, reason) => {
    const fetchImpl = jest.fn().mockResolvedValueOnce(multistatus(entry(href, '"one"', source)));
    await expect(listTasks(credentials, calendar, { fetchImpl })).rejects.toMatchObject({
      code: 'bad_request',
      message: `Task URL must identify an item directly in this list. [DAV-INDEX-${reason}]`,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('distinguishes invalid URLs in the inventory and multiget', async () => {
    const unexpected = '/other/private.ics';
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(multistatus(entry(unexpected, '"one"')))
      .mockResolvedValueOnce(multistatus(entry(url, '"one"')))
      .mockResolvedValueOnce(multistatus(entry(unexpected, '"one"', source)));
    await expect(listTasks(credentials, calendar, { fetchImpl }, [])).rejects.toThrow(
      '[DAV-INDEX-LIST]',
    );
    await expect(listTasks(credentials, calendar, { fetchImpl }, [])).rejects.toThrow(
      '[DAV-BATCH-LIST]',
    );
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('loads an accented list when discovery and REPORTs differ in percent-escape case', async () => {
    const accented = { ...calendar, url: `${credentials.serverUrl}/calendars/user/testm%C3%BCll/` };
    const href = '/calendars/user/testm%c3%bcll/t%C3%a4sk.ics';
    const canonicalHref = '/calendars/user/testm%C3%BCll/t%C3%A4sk.ics';
    const fetchImpl = jest
      .fn()
      // Cold load: inventory, then a multiget batch.
      .mockResolvedValueOnce(multistatus(entry(href, '"one"')))
      .mockResolvedValueOnce(multistatus(entry(href, '"one"', source)))
      // Changed revision: inventory reports the new revision, multiget refetches.
      .mockResolvedValueOnce(multistatus(entry(canonicalHref, '"two"')))
      .mockResolvedValueOnce(multistatus(entry(href, '"two"', source)))
      // Unchanged revision: the inventory alone revalidates the saved body.
      .mockResolvedValueOnce(multistatus(entry(href, '"two"')));
    const [cold] = await listTasks(credentials, accented, { fetchImpl });
    expect(cold.url).toBe(`${credentials.serverUrl}${canonicalHref}`);
    const [changed] = await listTasks(credentials, accented, { fetchImpl }, [
      { ...cold, etag: null, syncRevision: cold.etag },
    ]);
    expect(fetchImpl.mock.calls[3][1].body).toContain(`<D:href>${canonicalHref}</D:href>`);
    expect(changed.url).toBe(cold.url);
    expect(changed.etag).toBe('"two"');
    const [unchanged] = await listTasks(credentials, accented, { fetchImpl }, [
      { ...changed, etag: null, syncRevision: changed.etag },
    ]);
    expect(unchanged.resource).toBe(changed.resource);
    expect(fetchImpl).toHaveBeenCalledTimes(5);
  });

  it('rejects duplicate report entries that differ only in hex case', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        multistatus(
          entry(`${calendar.url}t%C3%A4sk.ics`, '"one"', source),
          entry(`${calendar.url}t%c3%a4sk.ics`, '"one"', source),
        ),
      );
    await expect(listTasks(credentials, calendar, { fetchImpl })).rejects.toThrow('Duplicate task');
  });

  const saved = { ...task, etag: null, syncRevision: task.etag };
  const second = `${calendar.url}second&new.ics`;

  it('downloads 100 full VTODO resources in bounded multiget batches', async () => {
    const recurring = source
      .replace('BEGIN:VTODO', 'BEGIN:VTIMEZONE\r\nTZID:Custom/Zone\r\nEND:VTIMEZONE\r\nBEGIN:VTODO')
      .replace(
        'STATUS:NEEDS-ACTION',
        'DTSTART;TZID=Custom/Zone:20261125T103000\r\nRRULE:FREQ=DAILY',
      )
      .replace('X-UNKNOWN:keep', 'X-UNKNOWN:&amp; &#13; <keep>\r\n folded');
    const hrefs = Array.from({ length: 100 }, (_, i) => `/calendars/user/tasks/${i}.ics`);
    const body = (i: number) => recurring.replace('UID:task', `UID:task-${i}`);
    const fetchImpl = jest
      .fn()
      // The cold read starts from an ETag-only inventory ...
      .mockResolvedValueOnce(multistatus(...hrefs.map((href) => entry(href, '"one"'))))
      // ... then downloads the bodies in bounded batches (#210).
      .mockResolvedValueOnce(
        multistatus(...hrefs.slice(0, 50).map((href, i) => entry(href, '"one"', body(i)))),
      )
      .mockResolvedValueOnce(
        multistatus(...hrefs.slice(50).map((href, i) => entry(href, '"one"', body(i + 50)))),
      );
    const items = await listTasks(credentials, calendar, { fetchImpl });
    expect(items).toHaveLength(100);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(fetchImpl.mock.calls[0][1].body).toContain('<C:calendar-query');
    expect(fetchImpl.mock.calls[0][1].body).not.toContain('<C:calendar-data/>');
    expect(fetchImpl.mock.calls[1][1].body).toContain('<C:calendar-multiget');
    expect(fetchImpl.mock.calls[1][1].body.match(/<D:href>/g)).toHaveLength(50);
    expect(fetchImpl.mock.calls[2][1].body.match(/<D:href>/g)).toHaveLength(50);
    expect(items[0].etag).toBe('"one"');
    expect(items[0].resource.serialize()).toBe(body(0));
    expect(items[99].resource.serialize()).toBe(body(99));
  });

  it('revalidates a saved body without downloading it', async () => {
    const fetchImpl = jest.fn().mockResolvedValueOnce(multistatus(entry(url, '"one"')));
    const [item] = await listTasks(credentials, calendar, { fetchImpl }, [saved]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1].body).not.toContain('calendar-data');
    expect(item).toEqual(task);
    expect(item.resource).toBe(saved.resource);
    expect(saved.etag).toBeNull();
  });

  it('preserves CDATA, folded lines, and trailing spaces through a conditional edit', async () => {
    const body = source.replace(/\r\n/g, '\n').replace('keep  ', 'keep &#13;\n folded  ');
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(multistatus(entry(url, '"one"')))
      .mockResolvedValueOnce(
        multistatus(
          `<d:response><d:href>${url}</d:href>${propstat(
            `<d:getetag>&quot;one&quot;</d:getetag><c:calendar-data><![CDATA[${body}]]></c:calendar-data>`,
          )}</d:response>`,
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const [item] = await listTasks(credentials, calendar, { fetchImpl });
    expect(item.resource.serialize()).toBe(body);
    await updateTask(credentials, calendar, item, { summary: 'Edited' }, { fetchImpl });
    expect(fetchImpl).toHaveBeenLastCalledWith(
      url,
      expect.objectContaining({
        headers: expect.objectContaining({ 'If-Match': '"one"' }),
        body: body.replace('SUMMARY;LANGUAGE=en:Old', 'SUMMARY;LANGUAGE=en:Edited'),
      }),
    );
  });

  it.each(['W/"weak"', null])(
    'does not reuse a body with a weak or absent revision (%s)',
    async (revision) => {
      const row = (body?: string) =>
        revision === null
          ? `<d:response><d:href>${url}</d:href>${propstat('<d:getetag/>', '404 Not Found')}${
              body === undefined
                ? ''
                : propstat(
                    `<c:calendar-data>${escapeXmlText(body).replace(/\r/g, '&#13;')}</c:calendar-data>`,
                  )
            }</d:response>`
          : entry(url, revision, body);
      const changed = source.replace('Old', 'New');
      const fetchImpl = jest
        .fn()
        .mockResolvedValueOnce(multistatus(row()))
        .mockResolvedValueOnce(multistatus(row(changed)));
      const [item] = await listTasks(credentials, calendar, { fetchImpl }, [
        { ...saved, syncRevision: revision },
      ]);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(item.etag).toBe(revision);
      expect(item.resource.serialize()).toBe(changed);
    },
  );

  it('reuses unchanged bodies, downloads only new and changed ones, and applies deletions', async () => {
    const changed = `${calendar.url}changed.ics`;
    const changedBody = source.replace('UID:task', 'UID:changed');
    const nextBody = source.replace('UID:task', 'UID:second');
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        multistatus(entry(url, '"one"'), entry(changed, '"two"'), entry(second, '"new"')),
      )
      .mockResolvedValueOnce(
        multistatus(entry(second, '"new"', nextBody), entry(changed, '"two"', changedBody)),
      );
    const items = await listTasks(credentials, calendar, { fetchImpl }, [
      saved,
      { ...saved, url: changed },
      { ...saved, url: `${calendar.url}deleted.ics` },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const request = fetchImpl.mock.calls[1][1].body;
    expect(request).toContain('<C:calendar-multiget');
    expect(request).toContain('/second&amp;new.ics');
    expect(request).not.toMatch(/deleted\.ics|\/task\.ics/);
    expect(items.map(({ url: href, etag }) => [href, etag])).toEqual([
      [url, '"one"'],
      [changed, '"two"'],
      [second, '"new"'],
    ]);
    expect(items.map(({ resource }) => resource.serialize())).toEqual([
      source,
      changedBody,
      nextBody,
    ]);
  });

  it('uses bounded batches if a full query is too large', async () => {
    const hrefs = Array.from({ length: 51 }, (_, i) => `${calendar.url}${i}.ics`);
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 507 }))
      .mockResolvedValueOnce(multistatus(...hrefs.map((href) => entry(href, '"one"'))))
      .mockResolvedValueOnce(
        multistatus(...hrefs.slice(0, 50).map((href) => entry(href, '"one"', source))),
      )
      .mockResolvedValueOnce(multistatus(entry(hrefs[50], '"one"', source)));
    expect(await snapshotTasks(credentials, calendar, { fetchImpl })).toHaveLength(51);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(fetchImpl.mock.calls[2][1].body.match(/<D:href>/g)).toHaveLength(50);
    expect(fetchImpl.mock.calls[3][1].body.match(/<D:href>/g)).toHaveLength(1);
  });

  it('falls back to GET if the server explicitly does not supply calendar-data in reports', async () => {
    const unsupported = () =>
      multistatus(
        `<d:response><d:href>${url}</d:href>${propstat('<d:getetag>"one"</d:getetag>')}${propstat('<c:calendar-data/>', '404 Not Found')}</d:response>`,
      );
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(multistatus(entry(url, '"one"')))
      .mockResolvedValueOnce(unsupported())
      .mockResolvedValueOnce(new Response(source, { headers: { ETag: '"one"' } }));
    const [item] = await listTasks(credentials, calendar, { fetchImpl });
    expect(fetchImpl).toHaveBeenNthCalledWith(3, url, expect.objectContaining({ method: 'GET' }));
    expect(item.etag).toBe('"one"');
    expect(item.resource.serialize()).toBe(source);
  });

  it('fetches GET fallbacks with bounded concurrency', async () => {
    const hrefs = Array.from({ length: 7 }, (_, i) => `${calendar.url}t${i}.ics`);
    const noData = (href: string) =>
      `<d:response><d:href>${href}</d:href>${propstat('<d:getetag>"one"</d:getetag>')}${propstat('<c:calendar-data/>', '404 Not Found')}</d:response>`;
    let inFlight = 0;
    let maxInFlight = 0;
    const fetchImpl = jest.fn(async (input: unknown, init?: RequestInit) => {
      const target = String(input);
      if (init?.method === 'GET') {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        inFlight -= 1;
        const href = hrefs.find((candidate) => target.endsWith(candidate))!;
        return new Response(source.replace('UID:task', `UID:task-${hrefs.indexOf(href)}`), {
          headers: { ETag: '"one"' },
        });
      }
      return String(init?.body).includes('<C:calendar-multiget')
        ? multistatus(...hrefs.map(noData))
        : multistatus(...hrefs.map((href) => entry(href, '"one"')));
    });
    const items = await listTasks(credentials, calendar, { fetchImpl });
    expect(items).toHaveLength(7);
    expect(items.map(({ resource }) => resource.occurrences[0].uid)).toEqual(
      hrefs.map((_, i) => `task-${i}`),
    );
    // The GET pool overlaps requests but never exceeds its bounded width.
    expect(maxInFlight).toBe(5);
    expect(fetchImpl.mock.calls.filter(([, init]) => init?.method === 'GET')).toHaveLength(7);
  });

  it.each([
    ['missing response', () => multistatus()],
    [
      'duplicate response',
      () => multistatus(entry(url, '"two"', source), entry(url, '"two"', source)),
    ],
    ['unexpected href', () => multistatus(entry(second, '"two"', source))],
    [
      'item status failure',
      () =>
        multistatus(
          `<d:response><d:href>${url}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`,
        ),
    ],
    ['missing calendar-data', () => multistatus(entry(url, '"two"'))],
    ['invalid VTODO', () => multistatus(entry(url, '"two"', 'not a calendar'))],
    ['changed revision', () => multistatus(entry(url, '"three"', source))],
    ['request failed', () => new Response(null, { status: 500 })],
  ])('rejects the entire refresh on %s instead of treating it as deletion', async (_, batch) => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(multistatus(entry(url, '"two"')))
      .mockResolvedValueOnce(batch());
    await expect(listTasks(credentials, calendar, { fetchImpl }, [saved])).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([
    '<d:multistatus xmlns:d="DAV:"><d:response>',
    '<d:multistatus xmlns:d="DAV:"><d:error><d:number-of-matches-within-limits/></d:error></d:multistatus>',
    '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/calendars/user/tasks/task.ics</d:href><d:propstat><d:prop><d:getetag/></d:prop><d:status>HTTP/1.1 500 Error</d:status></d:propstat></d:response></d:multistatus>',
  ])('rejects truncated or failed inventories', async (body) => {
    const fetchImpl = jest.fn().mockResolvedValueOnce(new Response(body, { status: 207 }));
    await expect(listTasks(credentials, calendar, { fetchImpl }, [saved])).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('task CRUD', () => {
  it('creates with an if-absent precondition and calendar content type', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(new Response(null, { status: 201 }));
    expect(await createTask(credentials, calendar, 'task', 'Title', at, { fetchImpl })).toBe(url);
    expect(fetchImpl).toHaveBeenCalledWith(
      url,
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({
          'If-None-Match': '*',
          'Content-Type': 'text/calendar; charset=utf-8',
        }),
        body: expect.stringContaining('SUMMARY:Title\r\n'),
      }),
    );
  });

  it('edits only the requested fields and uses the revision read with the resource', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(new Response(null, { status: 204 }));
    await updateTask(credentials, calendar, task, { summary: 'New, summary' }, { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledWith(
      url,
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({ 'If-Match': '"one"' }),
        body: source.replace('SUMMARY;LANGUAGE=en:Old', 'SUMMARY;LANGUAGE=en:New\\, summary'),
      }),
    );
  });

  it('completes and reopens without touching unknown fields or alarms', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await updateTask(credentials, calendar, task, { completed: true, at }, { fetchImpl });
    const completed = fetchImpl.mock.calls[0][1].body as string;
    expect(completed).toContain('COMPLETED:20261125T103000Z\r\n');
    expect(completed).toContain('PERCENT-COMPLETE:100\r\n');
    expect(parseVTodoResource(completed).occurrences[0].completed).toBe(true);
    await updateTask(
      credentials,
      calendar,
      { ...task, etag: '"two"', resource: parseVTodoResource(completed) },
      { completed: false, at },
      { fetchImpl },
    );
    const reopened = fetchImpl.mock.calls[1][1].body as string;
    expect(reopened).not.toContain('COMPLETED:');
    expect(reopened).toContain('PERCENT-COMPLETE:0\r\n');
    expect(reopened).toContain('X-UNKNOWN:keep  \r\n');
    expect(reopened).toContain(alarm);
    expect(parseVTodoResource(reopened).occurrences[0].completed).toBe(false);
  });

  it('does not retry a stale delete', async () => {
    const fetchImpl = snapshot().mockResolvedValueOnce(new Response(null, { status: 412 }));
    await expect(deleteTask(credentials, calendar, task, { fetchImpl })).rejects.toMatchObject({
      code: 'conflict',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      url,
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({ 'If-Match': '"one"' }),
      }),
    );
  });

  it('does not delete a task with linked subtasks', async () => {
    const fetchImpl = snapshot(source, source.replace('UID:task', 'UID:child\r\nRELATED-TO:task'));
    await expect(deleteTask(credentials, calendar, task, { fetchImpl })).rejects.toThrow(/detach/i);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('surfaces server-side write denial', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(new Response(null, { status: 403 }));
    await expect(
      updateTask(credentials, calendar, task, { summary: 'Change' }, { fetchImpl }),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it.each(['https://elsewhere.example.test/task.ics', '../other/task.ics', 'nested%2Ftask.ics'])(
    'refuses out-of-list URL %s',
    async (href) => {
      const fetchImpl = jest.fn();
      await expect(readTask(credentials, calendar, href, { fetchImpl })).rejects.toMatchObject({
        code: 'bad_request',
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

  it('blocks read-only writes, weak or absent revisions, and recurrence mutations before making a request', async () => {
    const fetchImpl = jest.fn();
    const deps = { fetchImpl };
    await expect(
      createTask(credentials, { ...calendar, canWrite: false }, 'a', 'Title', at, deps),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      deleteTask(credentials, calendar, { ...task, etag: 'W/"weak"' }, deps),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      updateTask(credentials, calendar, { ...task, etag: null }, { summary: 'No' }, deps),
    ).rejects.toMatchObject({ code: 'conflict' });
    const recurring = {
      ...task,
      resource: parseVTodoResource(source.replace('STATUS:NEEDS-ACTION', 'RRULE:FREQ=DAILY')),
    };
    await expect(
      updateTask(credentials, calendar, recurring, { summary: 'No' }, deps),
    ).rejects.toThrow(/recurring/i);
    await expect(deleteTask(credentials, calendar, recurring, deps)).rejects.toThrow(/recurring/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
