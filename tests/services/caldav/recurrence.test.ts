import { updateTaskRecurrence } from '@/services/caldav/tasks';
import type { CalDAVCalendar } from '@/services/caldav/types';
import {
  editTaskRecurrence,
  parseVTodoResource,
  readTaskRecurrence,
  taskRecurrenceOf,
} from '@/services/caldav/vtodo';

function task(...lines: string[]): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VTODO',
    'UID:task',
    'DTSTART;VALUE=DATE:20261126',
    ...lines,
    'X-EXTENSION;X-FLAG=YES: keep this',
    'END:VTODO',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

describe('task recurrence', () => {
  it('adds, updates, and clears only the recurrence rule', () => {
    const original = task();
    expect(readTaskRecurrence(original)).toEqual({ kind: 'none' });
    const weekly = editTaskRecurrence(original, { frequency: 'WEEKLY', interval: 2 });
    expect(readTaskRecurrence(weekly)).toEqual({
      kind: 'simple',
      rule: { frequency: 'WEEKLY', interval: 2 },
    });
    const daily = editTaskRecurrence(weekly, { frequency: 'DAILY', interval: 1 });
    expect(daily).toBe(weekly.replace('FREQ=WEEKLY;INTERVAL=2', 'FREQ=DAILY;INTERVAL=1'));
    expect(editTaskRecurrence(daily, null)).toBe(original);
  });

  it('reads a folded rule and defaults its interval to one', () => {
    expect(readTaskRecurrence(task('RRULE:FREQ=YEAR\r\n LY'))).toEqual({
      kind: 'simple',
      rule: { frequency: 'YEARLY', interval: 1 },
    });
  });

  it.each([
    ['RRULE:FREQ=WEEKLY;BYDAY=MO,FR'],
    ['RRULE:FREQ=DAILY;COUNT=4'],
    ['RRULE:FREQ=DAILY;INTERVAL=0'],
    ['RRULE:FREQ=DAILY', 'RRULE:FREQ=WEEKLY'],
    ['RRULE:FREQ=DAILY', 'EXDATE;VALUE=DATE:20261127'],
    ['RECURRENCE-ID;VALUE=DATE:20261126'],
  ])('preserves an unsupported rule or exception: %s', (...lines) => {
    const source = task(...lines);
    expect(readTaskRecurrence(source)).toEqual({ kind: 'unsupported' });
    expect(() => editTaskRecurrence(source, null)).toThrow(/recurrence/i);
    expect(parseVTodoResource(source).serialize()).toBe(source);
  });

  it('rejects an invalid interval and recurrence without a start', () => {
    expect(() => editTaskRecurrence(task(), { frequency: 'MONTHLY', interval: 0 })).toThrow(
      /invalid/i,
    );
    const source = task().replace('DTSTART;VALUE=DATE:20261126\r\n', '');
    expect(readTaskRecurrence(source)).toEqual({ kind: 'none', needsStart: true });
    expect(() => editTaskRecurrence(source, { frequency: 'MONTHLY', interval: 1 })).toThrow(
      /start/i,
    );
  });

  it('only adds the supplied start on creation and preserves the existing due date', () => {
    const source = task('DUE;VALUE=DATE:20261128').replace('DTSTART;VALUE=DATE:20261126\r\n', '');
    const rule = { frequency: 'WEEKLY', interval: 1 } as const;
    const start = { kind: 'date', value: '2026-11-25' } as const;
    expect(editTaskRecurrence(source, null, start)).toBe(source);

    const updated = editTaskRecurrence(source, rule, start);
    expect(updated).toContain('DUE;VALUE=DATE:20261128\r\nX-EXTENSION;X-FLAG=YES: keep this');
    expect(parseVTodoResource(updated).occurrences[0].start).toEqual(start);
    expect(readTaskRecurrence(updated)).toEqual({ kind: 'simple', rule });
    expect(editTaskRecurrence(updated, rule, { ...start, value: '2026-11-26' })).toBe(updated);
    expect(() => editTaskRecurrence(source, rule, { ...start, value: '2026-11-28' })).toThrow(
      'Due must be after start',
    );
  });

  it('caches the derived recurrence per resource instead of re-parsing per read', () => {
    const resource = parseVTodoResource(task('RRULE:FREQ=DAILY;INTERVAL=2'));
    const first = taskRecurrenceOf(resource);
    expect(first).toEqual({ kind: 'simple', rule: { frequency: 'DAILY', interval: 2 } });
    // The same resource object returns the identical cached value: render
    // passes must never re-parse a task body (#210).
    expect(taskRecurrenceOf(resource)).toBe(first);
  });

  it('matches readTaskRecurrence and caches independently per resource', () => {
    const sources = [
      task(),
      task('RRULE:FREQ=YEAR\r\n LY'),
      task('RRULE:FREQ=DAILY;COUNT=4'),
      task().replace('DTSTART;VALUE=DATE:20261126\r\n', ''),
    ];
    for (const source of sources) {
      const expected = readTaskRecurrence(source);
      // Two parses of one source are distinct resources, each cached once.
      expect(taskRecurrenceOf(parseVTodoResource(source))).toEqual(expected);
      expect(taskRecurrenceOf(parseVTodoResource(source))).toEqual(expected);
    }
  });

  it('uses the captured revision and never retries a conflict', async () => {
    const credentials = {
      serverUrl: 'https://cloud.example.test',
      loginName: 'test',
      appPassword: 'mock',
    };
    const calendar: CalDAVCalendar = {
      url: `${credentials.serverUrl}/calendars/test/list/`,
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
    const item = {
      url: `${calendar.url}task.ics`,
      etag: '"one"',
      resource: parseVTodoResource(task().replace('DTSTART;VALUE=DATE:20261126\r\n', '')),
    };
    const fetchImpl = jest.fn().mockResolvedValue(new Response(null, { status: 412 }));
    const rule = { frequency: 'MONTHLY', interval: 1 } as const;
    await expect(
      updateTaskRecurrence(
        credentials,
        calendar,
        item,
        rule,
        { fetchImpl },
        {
          kind: 'date',
          value: '2026-11-26',
        },
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      item.url,
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({ 'If-Match': '"one"' }),
        body: expect.stringContaining('RRULE:FREQ=MONTHLY;INTERVAL=1'),
      }),
    );
    expect(fetchImpl.mock.calls[0][1].body).toContain('DTSTART;VALUE=DATE:20261126');
    const advanced = { ...item, resource: parseVTodoResource(task('RRULE:FREQ=DAILY;COUNT=4')) };
    await expect(
      updateTaskRecurrence(credentials, calendar, advanced, rule, { fetchImpl }),
    ).rejects.toThrow(/advanced/i);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
