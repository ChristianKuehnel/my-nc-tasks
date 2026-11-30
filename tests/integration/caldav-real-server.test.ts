import { randomUUID } from 'node:crypto';

import { createCalendar } from '@/services/caldav/collections';
import { discoverCalendars } from '@/services/caldav/discovery';
import { webdavRequest, type FetchLike } from '@/services/caldav/http';
import { renameCalendar, deleteCalendar } from '@/services/caldav/mutations';
import { listTasks, readTask } from '@/services/caldav/tasks';
import { parseMultistatus } from '@/services/caldav/xml';
import { normalizeServerUrl } from '@/services/nextcloud/server-url';
import { nodeFetch } from './node-fetch';

const {
  NC_TEST_URL,
  NC_TEST_USER,
  NC_TEST_PASSWORD,
  NC_TEST_CREATE,
  NC_TEST_READ_ONLY_SHARE_SLUG,
  NC_TEST_TRASHED_LIST_SLUG,
  NC_TEST_TASK_DOWNLOADS,
} = process.env;
const credentials =
  NC_TEST_URL && NC_TEST_USER && NC_TEST_PASSWORD
    ? {
        serverUrl: normalizeServerUrl(NC_TEST_URL),
        loginName: NC_TEST_USER,
        appPassword: NC_TEST_PASSWORD,
      }
    : null;

if (credentials && !credentials.serverUrl.startsWith('https://')) {
  throw new Error('Live CalDAV tests require HTTPS.');
}

const deps = { fetchImpl: nodeFetch };

(credentials ? describe : describe.skip)('live Nextcloud CalDAV', () => {
  jest.setTimeout(90_000);

  it('discovers the principal, home set and calendars', async () => {
    if (!credentials) return;
    const result = await discoverCalendars(credentials, deps);
    const origin = new URL(credentials.serverUrl).origin;
    expect(new URL(result.principalUrl).origin).toBe(origin);
    expect(new URL(result.homeSetUrl).origin).toBe(origin);
    expect(result.principalUrl).toMatch(/\/$/);
    expect(result.homeSetUrl).toMatch(/\/$/);
    expect(result.calendars.some((calendar) => calendar.isOwned && calendar.canRead)).toBe(true);
  });

  (NC_TEST_TASK_DOWNLOADS === '1' ? it : it.skip)(
    'batches task downloads and reuses revisions (read-only)',
    async () => {
      if (!credentials) return;
      const { calendars } = await discoverCalendars(credentials, deps);
      const requests: string[] = [];
      const fetchImpl: FetchLike = (url, init) => {
        const body = typeof init?.body === 'string' ? init.body : '';
        requests.push(
          init?.method !== 'REPORT'
            ? (init?.method ?? 'GET')
            : body.includes('calendar-multiget')
              ? 'multiget'
              : body.includes('calendar-data')
                ? 'full query'
                : 'inventory',
        );
        return nodeFetch(url, init);
      };
      for (const calendar of calendars.filter((list) => list.isTaskList && list.canRead)) {
        requests.length = 0;
        const cold = await listTasks(credentials, calendar, { fetchImpl });
        if (cold.length === 0) continue;
        expect(requests).toEqual(['full query']);
        expect(cold.every(({ etag }) => etag?.startsWith('"'))).toBe(true);
        const original = await readTask(credentials, calendar, cold[0].url, deps);
        expect(original.etag === cold[0].etag).toBe(true);
        const normalize = (body: string) => body.replace(/\r\n/g, '\n');
        expect(
          normalize(original.resource.serialize()) === normalize(cold[0].resource.serialize()),
        ).toBe(true);
        const saved = cold.map((task) => ({ ...task, etag: null, syncRevision: task.etag }));
        requests.length = 0;
        const warm = await listTasks(credentials, calendar, { fetchImpl }, saved);
        expect(warm.length).toBe(cold.length);
        expect(requests).toEqual(['inventory']);
        expect(warm.every((task) => saved.some((item) => item.resource === task.resource))).toBe(
          true,
        );
        requests.length = 0;
        saved[0].syncRevision = null;
        const missing = await listTasks(credentials, calendar, { fetchImpl }, saved);
        expect(missing.length).toBe(cold.length);
        expect(requests).toEqual(['inventory', 'multiget']);
        const downloaded = missing.find(({ url }) => url === cold[0].url);
        expect(downloaded?.resource.serialize() === cold[0].resource.serialize()).toBe(true);
        console.info(
          `Live task reads (${cold.length} tasks): cold 1 REPORT; unchanged 1 inventory, 0 bodies; one uncached body 2 REPORTs.`,
        );
        return;
      }
      throw new Error('The dedicated test account needs a populated readable task list.');
    },
  );

  function checkDiscoveryFixtures(shareSlug: string, trashSlug: string) {
    it('discovers an active read-only share without including a trashed task list', async () => {
      if (!credentials) return;
      const { homeSetUrl, calendars } = await discoverCalendars(credentials, deps);
      const fixtureUrl = (slug: string) => new URL(`${encodeURIComponent(slug)}/`, homeSetUrl).href;
      const trashUrl = fixtureUrl(trashSlug);
      const { body } = await webdavRequest({
        credentials,
        ...deps,
        method: 'PROPFIND',
        url: homeSetUrl,
        depth: '1',
        body: `<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
          <D:prop><D:resourcetype/><C:supported-calendar-component-set/></D:prop>
        </D:propfind>`,
      });
      // Confirm the fixture still exists in the trash, rather than passing
      // because the server already purged it.
      const trash = parseMultistatus(body).find(
        ({ href }) =>
          new URL(href, homeSetUrl).pathname.replace(/\/?$/, '/') === new URL(trashUrl).pathname,
      );
      expect(trash?.properties.resourcetype).toHaveProperty('deleted-calendar');
      const components = trash?.properties['supported-calendar-component-set'] as
        { comp?: { '@_name': string } | { '@_name': string }[] } | undefined;
      expect([components?.comp].flat()).toContainEqual({ '@_name': 'VTODO' });
      const share = calendars.find(({ url }) => url === fixtureUrl(shareSlug));
      expect(share).toMatchObject({
        isTaskList: true,
        isOwned: false,
        isSharedWithMe: true,
        canRead: true,
        canWrite: false,
      });
      expect(calendars.some(({ url }) => url === trashUrl)).toBe(false);
    });
  }

  if (NC_TEST_TRASHED_LIST_SLUG) {
    const slug = NC_TEST_TRASHED_LIST_SLUG;
    it('reports an owned VTODO fixture in enabled calendar Trash, not in active discovery', async () => {
      if (!credentials) return;
      const { homeSetUrl, calendars, trash } = await discoverCalendars(credentials, deps);
      const url = new URL(`${encodeURIComponent(slug)}/`, homeSetUrl).href;
      expect(trash?.lists.find((list) => list.url === url)).toMatchObject({
        isOwned: true,
        isTaskList: true,
      });
      expect(calendars.some((list) => list.url === url)).toBe(false);
    });
  }

  if (NC_TEST_READ_ONLY_SHARE_SLUG && NC_TEST_TRASHED_LIST_SLUG) {
    checkDiscoveryFixtures(NC_TEST_READ_ONLY_SHARE_SLUG, NC_TEST_TRASHED_LIST_SLUG);
  }

  // Explicit opt-in: this creates, renames, and deletes a list on the
  // dedicated test account. The delete uses the no-trashbin header, so the
  // list is actually removed (not just moved to the calendar trashbin).
  (NC_TEST_CREATE === '1' ? it : it.skip)(
    'creates, renames, and deletes a VTODO list (full mutation round-trip)',
    async () => {
      if (!credentials) return;
      const { homeSetUrl } = await discoverCalendars(credentials, deps);
      const name = `CalDAV check Ü & ${randomUUID()}`;

      // Create
      const { url } = await createCalendar(credentials, homeSetUrl, name, deps);

      // Verify it appears in discovery
      let { calendars } = await discoverCalendars(credentials, deps);
      expect(calendars.find((calendar) => calendar.url === url)).toMatchObject({
        displayName: name,
        components: ['VTODO'],
        isTaskList: true,
        isOwned: true,
        canRead: true,
        canWrite: true,
      });

      // Rename
      const newName = `Renamed ${randomUUID()}`;
      await renameCalendar(credentials, url, newName, deps);
      ({ calendars } = await discoverCalendars(credentials, deps));
      const renamed = calendars.find((calendar) => calendar.url === url);
      expect(renamed?.displayName).toBe(newName);

      // Delete (no-trashbin header → real permanent delete)
      await deleteCalendar(credentials, url, deps);
      ({ calendars } = await discoverCalendars(credentials, deps));
      expect(calendars.find((calendar) => calendar.url === url)).toBeUndefined();
    },
  );
});
