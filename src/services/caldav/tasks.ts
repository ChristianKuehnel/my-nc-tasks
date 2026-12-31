import { CalDAVError, webdavRequest } from './http';
import type { MutationDeps } from './mutations';
import type { CalDAVCalendar, CalDAVCredentials } from './types';
import {
  assertSingleTask,
  createVTodoResource,
  editBasicTask,
  editTaskRecurrence,
  editTaskParent,
  parseVTodoResource,
  taskRecurrenceOf,
  type BasicTaskChange,
  type SimpleTaskRecurrence,
  type TaskTime,
  type VTodoResource,
} from './vtodo';
import { parseTaskReport, parseTaskSyncReport } from './task-report';
import { escapeXmlText } from './xml';

export interface DavTask {
  url: string;
  etag: string | null;
  resource: VTodoResource;
}

/** A saved body with a comparison-only revision, never a write precondition. */
export type SavedTask = DavTask & { etag: null; syncRevision?: string | null };
export type TaskReadDeps = MutationDeps & { signal?: AbortSignal };
export interface TaskSnapshot<T extends DavTask = DavTask> {
  tasks: T[];
  syncToken: string | null;
  fullSyncAt?: number;
}

const NS = 'xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"';
const PROPERTIES = '<D:prop><D:getetag/><C:calendar-data/></D:prop>';
const BATCH_SIZE = 50;
const GET_CONCURRENCY = 5;
const MAX_SYNC_BASELINE_AGE_MS = 24 * 60 * 60 * 1000;
const STRONG_ETAG = /^"[\x21\x23-\x7e\x80-\xff]*"$/;
const SABRE_SYNC_TOKEN = /^http:\/\/sabre\.io\/ns\/sync\/(\d+)$/;

const taskQuery = (withData: boolean) => `<C:calendar-query ${NS}>
  ${withData ? PROPERTIES : '<D:prop><D:getetag/></D:prop>'}
  <C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VTODO"/></C:comp-filter></C:filter>
</C:calendar-query>`;

/** Pause between chunks of a long refresh so the UI keeps handling touches (#210). */
function yieldToUI(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function requireAccess(calendar: CalDAVCalendar, write = false): void {
  if (!calendar.isTaskList || !(write ? calendar.canWrite : calendar.canRead)) {
    throw new CalDAVError(
      'forbidden',
      write ? 'This list is not writable.' : 'This list is not readable.',
    );
  }
}

function taskUrl(calendar: CalDAVCalendar, href: string, stage = 'ITEM'): string {
  const invalid = (reason: string) =>
    new CalDAVError(
      'bad_request',
      `Task URL must identify an item directly in this list. [DAV-${stage}-${reason}]`,
    );
  // PROPFIND and REPORT can use different hex case for the same encoded
  // path. Normalize escapes without decoding separators or changing slug case.
  const normalize = (path: string) => path.replace(/%[0-9a-f]{2}/gi, (hex) => hex.toUpperCase());
  let parent: URL;
  let base: string;
  let url: URL;
  try {
    parent = new URL(calendar.url);
    base = normalize(parent.pathname).replace(/\/?$/, '/');
    url = new URL(href, new URL(base, parent));
  } catch {
    throw invalid('PARSE');
  }
  if (url.origin !== parent.origin) throw invalid('ORIGIN');
  if (url.search || url.hash || url.username || url.password) throw invalid('EXTRA');
  const path = normalize(url.pathname);
  if (!path.startsWith(base)) throw invalid('LIST');
  let name: string;
  try {
    name = decodeURIComponent(path.slice(base.length));
  } catch {
    throw invalid('ESCAPE');
  }
  if (name === '' || name === '.' || name === '..' || /[\\/]/.test(name)) throw invalid('CHILD');
  try {
    url.pathname = path;
    return url.href;
  } catch {
    throw invalid('NORMALIZE');
  }
}

function strongEtag(etag: string | null): string {
  if (etag && STRONG_ETAG.test(etag)) return etag;
  throw new CalDAVError('conflict', 'The server did not provide a strong task revision.');
}

function requireMutationStatus(status: number): void {
  if (![200, 201, 204].includes(status)) {
    throw new CalDAVError(
      'server_error',
      `The server did not confirm the task change (HTTP ${status}).`,
    );
  }
}

export async function readTask(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  href: string,
  deps: TaskReadDeps = {},
): Promise<DavTask> {
  requireAccess(calendar);
  const url = taskUrl(calendar, href);
  const response = await webdavRequest({ ...deps, credentials, method: 'GET', url });
  if (response.status !== 200) throw new CalDAVError('server_error', 'Expected a full task body.');
  return fromBody(url, response.headers.etag ?? null, response.body);
}

function fromBody(url: string, etag: string | null, body: string): DavTask {
  try {
    return { url, etag, resource: parseVTodoResource(body) };
  } catch {
    // A parsing error may include task contents.
    throw new CalDAVError('server_error', 'The server returned invalid task data.');
  }
}

function canFallBack(error: unknown): boolean {
  return (
    error instanceof CalDAVError &&
    error.status !== undefined &&
    [400, 405, 413, 415, 501, 507].includes(error.status)
  );
}

function changedDuringRefresh(): never {
  throw new CalDAVError('conflict', 'The task list changed during refresh. Please retry.');
}

async function taskReport(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  deps: TaskReadDeps,
  body: string,
  withData: boolean,
  depth: '0' | '1',
) {
  const response = await webdavRequest({
    ...deps,
    credentials,
    method: 'REPORT',
    url: calendar.url,
    depth,
    body,
  });
  if (response.status !== 207 || response.headers['content-range'])
    throw new CalDAVError('server_error', 'Expected a complete task multistatus.');
  const seen = new Set<string>();
  const stage = depth === '0' ? 'BATCH' : withData ? 'FULL' : 'INDEX';
  return parseTaskReport(response.body, withData).map(({ href, ...entry }) => {
    const url = taskUrl(calendar, href, stage);
    if (seen.has(url)) throw new CalDAVError('server_error', 'Duplicate task in report.');
    seen.add(url);
    return { ...entry, url };
  });
}

async function loadTaskBodies(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  deps: TaskReadDeps,
  inventory: { url: string; etag: string | null }[],
  previous: readonly SavedTask[] | null,
  /** Screen loads pre-warm the render-time recurrence cache in these batches. */
  warmRecurrence = false,
): Promise<DavTask[]> {
  const saved = new Map(previous?.map((item) => [item.url, item]));
  const fresh = new Map<string, DavTask>();
  const needed = inventory.filter(({ url, etag }) => {
    const item = saved.get(url);
    if (!item || !etag || !STRONG_ETAG.test(etag) || item.syncRevision !== etag) return true;
    fresh.set(url, { url, etag, resource: item.resource });
    return false;
  });

  let useGet = false;
  const warm = () => {
    // Derived recurrence values are read by every render pass; computing
    // them here spreads the parse work across these yield points instead
    // of the first render after the load (#210).
    for (const { resource } of fresh.values()) taskRecurrenceOf(resource);
  };
  for (let i = 0; i < needed.length; i += BATCH_SIZE) {
    // Yield between batches so parsing and downloads never monopolise the
    // JS thread while the list is on screen (#210).
    if (i > 0) await yieldToUI();
    if (warmRecurrence) warm();
    const batch = needed.slice(i, i + BATCH_SIZE);
    const expected = new Map(batch.map(({ url, etag }) => [url, etag]));
    if (!useGet) {
      const hrefs = batch.map(
        ({ url }) => `<D:href>${escapeXmlText(new URL(url).pathname)}</D:href>`,
      );
      const body = `<C:calendar-multiget ${NS}>${PROPERTIES}${hrefs.join('')}</C:calendar-multiget>`;
      try {
        const result = await taskReport(credentials, calendar, deps, body, true, '0');
        if (result.length !== expected.size) changedDuringRefresh();
        for (const { url, etag } of result) {
          if (!expected.has(url) || (expected.get(url) != null && etag !== expected.get(url)))
            changedDuringRefresh();
        }
        if (result.every(({ source }) => source !== null)) {
          for (const { url, etag, source } of result) fresh.set(url, fromBody(url, etag, source!));
          continue;
        }
        if (result.some(({ source }) => source !== null)) changedDuringRefresh();
        useGet = true;
      } catch (error) {
        if (!canFallBack(error)) {
          // The collection passed inventory. A multiget 404 does not prove
          // that access to the collection itself was lost.
          if (error instanceof CalDAVError && error.code === 'not_found') changedDuringRefresh();
          throw error;
        }
        useGet = true;
      }
    }
    // GET fallback: a few parallel requests per batch are far faster than a
    // serial loop, and each still verifies its own revision.
    for (let j = 0; j < batch.length; j += GET_CONCURRENCY) {
      const chunk = batch.slice(j, j + GET_CONCURRENCY);
      await Promise.all(
        chunk.map(async ({ url, etag }) => {
          try {
            const item = await readTask(credentials, calendar, url, deps);
            if (etag && item.etag !== etag) changedDuringRefresh();
            fresh.set(url, item);
          } catch (error) {
            if (error instanceof CalDAVError && ['not_found', 'forbidden'].includes(error.code))
              changedDuringRefresh();
            throw error;
          }
        }),
      );
    }
  }
  if (warmRecurrence) warm();
  return inventory.map(({ url }) => fresh.get(url)!);
}

/**
 * Load a complete snapshot for on-screen refreshes. Never use an inventory
 * ETag for a separately read body. Bodies arrive through bounded, yielding
 * batches: a single report carrying every body parsed in one synchronous
 * block and froze the UI on large lists (#210).
 */
export async function listTasks(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  deps: TaskReadDeps = {},
  previous: readonly SavedTask[] | null = null,
): Promise<DavTask[]> {
  requireAccess(calendar);
  const inventory = await taskReport(credentials, calendar, deps, taskQuery(false), false, '1');
  await yieldToUI();
  // Screen load: warm the recurrence cache so the first render never re-parses.
  return loadTaskBodies(credentials, calendar, deps, inventory, previous, true);
}

/**
 * Authoritative full-list read in one report, for mutation pre-flight checks
 * that need every body at once. Keeps its chunked fallback for servers that
 * reject the oversized full query.
 */
export async function snapshotTasks(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  deps: TaskReadDeps = {},
): Promise<DavTask[]> {
  requireAccess(calendar);
  try {
    const full = await taskReport(credentials, calendar, deps, taskQuery(true), true, '1');
    if (full.every(({ source }) => source !== null)) {
      return full.map(({ url, etag, source }) => fromBody(url, etag, source!));
    }
    if (full.some(({ source }) => source !== null))
      throw new CalDAVError('server_error', 'The full task report was incomplete.');
  } catch (error) {
    if (!canFallBack(error)) throw error;
  }
  const inventory = await taskReport(credentials, calendar, deps, taskQuery(false), false, '1');
  // Pre-flight reads never render; only the screen paths warm the cache.
  return loadTaskBodies(credentials, calendar, deps, inventory, null);
}

async function taskSyncChanges(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  deps: TaskReadDeps,
  token: string | null,
) {
  const body = `<D:sync-collection xmlns:D="DAV:">
    <D:sync-token>${escapeXmlText(token ?? '')}</D:sync-token>
    <D:sync-level>1</D:sync-level><D:prop><D:getetag/></D:prop>
  </D:sync-collection>`;
  let response;
  try {
    response = await webdavRequest({
      ...deps,
      credentials,
      method: 'REPORT',
      url: calendar.url,
      depth: '0',
      body,
    });
  } catch (error) {
    if (token && error instanceof CalDAVError && [403, 409].includes(error.status ?? 0)) {
      return 'invalid-token' as const;
    }
    if (canFallBack(error) || (error instanceof CalDAVError && error.status === 403)) return null;
    throw error;
  }
  if (response.status !== 207 || response.headers['content-range']) return null;
  try {
    return parseTaskSyncReport(response.body);
  } catch {
    // Drop the delta, not the saved tasks. A normal calendar-query can
    // still establish a complete state without advancing this token.
    return null;
  }
}

export async function refreshTaskSnapshot(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  deps: TaskReadDeps = {},
  previous: TaskSnapshot<SavedTask> | null = null,
): Promise<TaskSnapshot> {
  requireAccess(calendar);
  // sync-collection cannot filter by component. The existing VTODO
  // calendar-query is authoritative for mixed and unknown collections.
  if (calendar.components.length === 1 && calendar.components[0].toUpperCase() === 'VTODO') {
    const now = Date.now();
    const baseline = previous?.fullSyncAt;
    let token =
      baseline !== undefined && baseline <= now && now - baseline < MAX_SYNC_BASELINE_AGE_MS
        ? (previous?.syncToken ?? null)
        : null;
    let changes = await taskSyncChanges(credentials, calendar, deps, token);
    // Nextcloud/SabreDAV can reset its numeric cursor without rejecting
    // the old token, and report a MOVE out-and-back as a deletion. Confirm
    // removals against a complete inventory rather than trusting a tombstone.
    const rebuild =
      changes === 'invalid-token' ||
      (token &&
        changes &&
        (changes.entries.some(({ deleted }) => deleted) ||
          Number(SABRE_SYNC_TOKEN.exec(changes.token)?.[1]) <
            Number(SABRE_SYNC_TOKEN.exec(token)?.[1])));
    if (rebuild) {
      token = null;
      changes = await taskSyncChanges(credentials, calendar, deps, null);
    }

    if (changes && changes !== 'invalid-token') {
      const tasks = token
        ? new Map(
            previous?.tasks.map(({ url, resource, syncRevision }) => [
              url,
              { url, resource, etag: syncRevision ?? null },
            ]),
          )
        : new Map<string, DavTask>();
      const inventory: { url: string; etag: string }[] = [];
      const seen = new Set<string>();
      for (const entry of changes.entries) {
        const url = taskUrl(calendar, entry.href, 'SYNC');
        if (seen.has(url)) throw new CalDAVError('server_error', 'Duplicate task in sync report.');
        seen.add(url);
        if (!entry.deleted && entry.etag && STRONG_ETAG.test(entry.etag)) {
          inventory.push({ url, etag: entry.etag });
        } else {
          return {
            tasks: await listTasks(credentials, calendar, deps, previous?.tasks),
            syncToken: null,
          };
        }
      }
      const downloaded = await loadTaskBodies(
        credentials,
        calendar,
        deps,
        inventory,
        previous?.tasks ?? null,
        // Screen refresh: warm the recurrence cache for the render that follows.
        true,
      );
      if (deps.signal?.aborted) throw new CalDAVError('cancelled', 'Refresh was interrupted.');
      for (const item of downloaded) tasks.set(item.url, item);
      return {
        tasks: [...tasks.values()],
        syncToken: changes.token,
        fullSyncAt: token ? baseline : now,
      };
    }
  }
  return { tasks: await listTasks(credentials, calendar, deps, previous?.tasks), syncToken: null };
}

export async function createTask(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  uid: string,
  summary: string,
  at: Date,
  deps: MutationDeps = {},
): Promise<string> {
  const task = prepareTaskCreation(calendar, uid, summary, at);
  await putPreparedTaskCreation(credentials, calendar, task, deps);
  return task.taskUrl;
}

export function prepareTaskCreation(
  calendar: CalDAVCalendar,
  uid: string,
  summary: string,
  at: Date,
) {
  requireAccess(calendar, true);
  return {
    taskUrl: taskUrl(calendar, `./${encodeURIComponent(uid)}.ics`),
    payload: createVTodoResource(uid, summary, at).serialize(),
  };
}

export async function putPreparedTaskCreation(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  task: ReturnType<typeof prepareTaskCreation>,
  deps: MutationDeps = {},
): Promise<void> {
  requireAccess(calendar, true);
  const { status } = await webdavRequest({
    ...deps,
    credentials,
    method: 'PUT',
    url: taskUrl(calendar, task.taskUrl),
    headers: { 'If-None-Match': '*' },
    contentType: 'text/calendar; charset=utf-8',
    body: task.payload,
  });
  requireMutationStatus(status);
}

export async function updateTask(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  task: DavTask,
  change: BasicTaskChange,
  deps: MutationDeps = {},
): Promise<void> {
  await putPreparedTaskEdit(credentials, calendar, prepareTaskEdit(calendar, task, change), deps);
}

export interface PreparedTaskEdit {
  taskUrl: string;
  baseEtag: string;
  payload: string;
}

/** Capture the edited resource and its original revision as a single operation. */
export function prepareTaskEdit(
  calendar: CalDAVCalendar,
  task: DavTask,
  change: BasicTaskChange,
): PreparedTaskEdit {
  requireAccess(calendar, true);
  return {
    taskUrl: taskUrl(calendar, task.url),
    baseEtag: strongEtag(task.etag),
    payload: editBasicTask(task.resource.serialize(), change),
  };
}

/** Replay the exact payload without fetching or substituting a newer revision. */
export async function putPreparedTaskEdit(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  edit: PreparedTaskEdit,
  deps: MutationDeps = {},
): Promise<void> {
  requireAccess(calendar, true);
  const { status } = await webdavRequest({
    ...deps,
    credentials,
    method: 'PUT',
    url: taskUrl(calendar, edit.taskUrl),
    headers: { 'If-Match': strongEtag(edit.baseEtag) },
    contentType: 'text/calendar; charset=utf-8',
    body: edit.payload,
  });
  requireMutationStatus(status);
}

export async function deleteTask(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  task: DavTask,
  deps: MutationDeps = {},
): Promise<void> {
  await deletePreparedTask(credentials, calendar, prepareTaskDeletion(calendar, task), deps);
}

export function prepareTaskDeletion(calendar: CalDAVCalendar, task: DavTask): PreparedTaskEdit {
  requireAccess(calendar, true);
  const url = taskUrl(calendar, task.url);
  const baseEtag = strongEtag(task.etag);
  const payload = task.resource.serialize();
  assertSingleTask(payload);
  return { taskUrl: url, baseEtag, payload };
}

export async function replayTaskDeletion(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  deletion: PreparedTaskEdit,
  deps: TaskReadDeps = {},
): Promise<void> {
  await deletePreparedTask(credentials, calendar, deletion, deps, true);
}

async function deletePreparedTask(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  deletion: PreparedTaskEdit,
  deps: TaskReadDeps,
  replay = false,
) {
  requireAccess(calendar, true);
  const url = taskUrl(calendar, deletion.taskUrl);
  const etag = strongEtag(deletion.baseEtag);
  assertSingleTask(deletion.payload);
  const tasks = await snapshotTasks(credentials, calendar, deps);
  if (deps.signal?.aborted) throw new CalDAVError('cancelled', 'Sync was interrupted.');
  const current = tasks.find((item) => item.url === url);
  // Only an authoritative snapshot of a still-accessible list proves absence.
  if (!current && replay) return;
  if (!current || current.etag !== etag) {
    throw new CalDAVError('conflict', 'The task has changed. Refresh and try again.');
  }
  assertSingleTask(current.resource.serialize());
  const [uid] = taskUids(current);
  if (
    tasks.some(
      (item) =>
        item !== current &&
        item.resource.occurrences.some(({ relationships }) =>
          relationships.some((link) => link.type === 'PARENT' && link.uid === uid),
        ),
    )
  ) {
    throw new CalDAVError(
      replay ? 'conflict' : 'bad_request',
      'Detach or move this task’s subtasks before deleting it.',
    );
  }
  const { status } = await webdavRequest({
    fetchImpl: deps.fetchImpl,
    timeoutMs: deps.timeoutMs,
    credentials,
    method: 'DELETE',
    url: current.url,
    headers: { 'If-Match': etag },
  });
  requireMutationStatus(status);
}

/** Edit a supported series using the revision captured with its original body. */
export async function updateTaskRecurrence(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  task: DavTask,
  rule: SimpleTaskRecurrence | null,
  deps: MutationDeps = {},
  startIfMissing?: TaskTime,
): Promise<void> {
  requireAccess(calendar, true);
  const { status } = await webdavRequest({
    ...deps,
    credentials,
    method: 'PUT',
    url: taskUrl(calendar, task.url),
    headers: { 'If-Match': strongEtag(task.etag) },
    contentType: 'text/calendar; charset=utf-8',
    body: editTaskRecurrence(task.resource.serialize(), rule, startIfMissing),
  });
  requireMutationStatus(status);
}

/** Read the current list and bind the requested operation to the caller's revision. */
async function taskSnapshot(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  task: DavTask,
  deps: MutationDeps,
) {
  requireAccess(calendar, true);
  const url = taskUrl(calendar, task.url);
  const etag = strongEtag(task.etag);
  assertSingleTask(task.resource.serialize());
  const tasks = await snapshotTasks(credentials, calendar, deps);
  const current = tasks.find((item) => item.url === url);
  if (!current || current.etag !== etag) {
    throw new CalDAVError('conflict', 'The task has changed. Refresh and try again.');
  }
  assertSingleTask(current.resource.serialize());
  return { current, tasks, etag };
}

function taskUids(task: DavTask): readonly string[] {
  return task.resource.occurrences.map(({ uid }) => uid);
}

function validateParentChain(
  tasks: readonly DavTask[],
  childUid: string,
  parentUid: string | null,
) {
  const visited = new Set([childUid]);
  let ancestor = parentUid;
  while (ancestor !== null) {
    if (visited.has(ancestor))
      throw new CalDAVError('bad_request', 'Task parents cannot form a cycle.');
    visited.add(ancestor);
    const candidateUid = ancestor;
    const candidates = tasks.filter((item) => taskUids(item).includes(candidateUid));
    if (candidates.length !== 1) {
      throw new CalDAVError('bad_request', 'Each ancestor must identify one task in this list.');
    }
    const parent = candidates[0];
    assertSingleTask(parent.resource.serialize());
    const parents = parent.resource.occurrences[0].relationships.filter(
      ({ type }) => type === 'PARENT',
    );
    if (parents.length > 1) throw new CalDAVError('bad_request', 'Ancestor has ambiguous parents.');
    ancestor = parents[0]?.uid ?? null;
  }
}

/** Create the child with its parent link already present in the first PUT. */
export async function createSubtask(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  parent: DavTask,
  input: { uid: string; summary: string; at: Date },
  deps: MutationDeps = {},
): Promise<string> {
  const { current, tasks } = await taskSnapshot(credentials, calendar, parent, deps);
  const [parentUid] = taskUids(current);
  validateParentChain(tasks, input.uid, parentUid);
  if (tasks.some((task) => taskUids(task).includes(input.uid))) {
    throw new CalDAVError('conflict', 'A task with this UID already exists.');
  }
  const child = prepareTaskCreation(calendar, input.uid, input.summary, input.at);
  await putPreparedTaskCreation(
    credentials,
    calendar,
    {
      ...child,
      payload: editTaskParent(child.payload, parentUid),
    },
    deps,
  );
  return child.taskUrl;
}

/** Set or clear a same-list parent without rewriting other relationships. */
export async function setTaskParent(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  task: DavTask,
  parentUid: string | null,
  deps: MutationDeps = {},
): Promise<void> {
  const { current, tasks, etag } = await taskSnapshot(credentials, calendar, task, deps);
  const [childUid] = taskUids(current);
  validateParentChain(tasks, childUid, parentUid);
  const { status } = await webdavRequest({
    ...deps,
    credentials,
    method: 'PUT',
    url: current.url,
    headers: { 'If-Match': etag },
    contentType: 'text/calendar; charset=utf-8',
    body: editTaskParent(current.resource.serialize(), parentUid),
  });
  requireMutationStatus(status);
}

/** Move an unlinked task without rewriting its resource or overwriting another task. */
export async function moveTask(
  credentials: CalDAVCredentials,
  source: CalDAVCalendar,
  destination: CalDAVCalendar,
  task: DavTask,
  deps: MutationDeps = {},
  beforeMove?: (destinationUrl: string, current: DavTask) => Promise<void>,
): Promise<string> {
  const move = prepareTaskMove(credentials, source, destination, task);
  return applyTaskMove(credentials, source, destination, move, deps, beforeMove);
}

export interface PreparedTaskMove extends PreparedTaskEdit {
  destinationListUrl: string;
  destinationTaskUrl: string;
}

export function prepareTaskMove(
  account: Pick<CalDAVCredentials, 'serverUrl'>,
  source: CalDAVCalendar,
  destination: CalDAVCalendar,
  task: DavTask,
): PreparedTaskMove {
  if (task.resource.occurrences.some(({ relationships }) => relationships.length > 0)) {
    throw new CalDAVError(
      'bad_request',
      'This task has relationships. Unlink them before moving it.',
    );
  }
  return prepareTaskMoveTarget(account, source, destination, task);
}

/** Validate a resource's move address and original revision. The caller checks its links. */
export function prepareTaskMoveTarget(
  account: Pick<CalDAVCredentials, 'serverUrl'>,
  source: CalDAVCalendar,
  destination: CalDAVCalendar,
  task: DavTask,
): PreparedTaskMove {
  requireAccess(source, true);
  requireAccess(destination, true);
  requireAccess(destination);
  const from = new URL(source.url);
  const to = new URL(destination.url);
  if (
    from.origin !== to.origin ||
    to.origin !== new URL(account.serverUrl).origin ||
    from.pathname.replace(/\/?$/, '/') === to.pathname.replace(/\/?$/, '/') ||
    to.username ||
    to.password ||
    to.search ||
    to.hash
  ) {
    throw new CalDAVError('bad_request', 'Choose a different list on this server.');
  }
  const url = taskUrl(source, task.url);
  return {
    taskUrl: url,
    baseEtag: strongEtag(task.etag),
    payload: task.resource.serialize(),
    destinationListUrl: destination.url,
    destinationTaskUrl: taskUrl(destination, `./${new URL(url).pathname.split('/').pop()}`),
  };
}

export function replayTaskMove(
  credentials: CalDAVCredentials,
  source: CalDAVCalendar,
  destination: CalDAVCalendar,
  move: PreparedTaskMove,
  deps: TaskReadDeps,
  beforeMove?: (destinationUrl: string, current: DavTask) => Promise<void>,
) {
  const prepared = prepareTaskMove(credentials, source, destination, {
    url: move.taskUrl,
    etag: move.baseEtag,
    resource: parseVTodoResource(move.payload),
  });
  if (
    prepared.destinationTaskUrl !== move.destinationTaskUrl ||
    prepared.destinationListUrl !== move.destinationListUrl
  ) {
    throw new CalDAVError('conflict', 'The saved destination no longer matches.');
  }
  return applyTaskMove(credentials, source, destination, prepared, deps, beforeMove, true);
}

async function applyTaskMove(
  credentials: CalDAVCredentials,
  source: CalDAVCalendar,
  destination: CalDAVCalendar,
  move: PreparedTaskMove,
  deps: TaskReadDeps,
  beforeMove?: (destinationUrl: string, current: DavTask) => Promise<void>,
  replay = false,
) {
  const { taskUrl: url, baseEtag: etag, destinationTaskUrl: newUrl } = move;
  const tasks = await snapshotTasks(credentials, source, deps);
  const current = tasks.find((item) => item.url === url);
  if (!current && replay) {
    const destinationTasks = await snapshotTasks(credentials, destination, deps);
    if (deps.signal?.aborted) throw new CalDAVError('cancelled', 'Sync was interrupted.');
    const confirmed = destinationTasks.some(
      (item) => item.url === newUrl && item.resource.serialize() === move.payload,
    );
    if (confirmed) return newUrl;
  }
  if (!current || current.etag !== etag) {
    throw new CalDAVError('conflict', 'The task has changed. Refresh and try again.');
  }
  const [uid] = taskUids(current);
  if (
    current.resource.occurrences.some(({ relationships }) => relationships.length > 0) ||
    tasks.some(({ resource }) =>
      resource.occurrences.some(({ relationships }) =>
        relationships.some((relation) => relation.uid === uid),
      ),
    )
  ) {
    throw new CalDAVError(
      replay ? 'conflict' : 'bad_request',
      'This task has relationships. Unlink them before moving it.',
    );
  }
  const destinationTasks = await snapshotTasks(credentials, destination, deps);
  if (destinationTasks.some((item) => item.url === newUrl || taskUids(item).includes(uid))) {
    throw new CalDAVError('conflict', 'A task already occupies this destination.');
  }
  await sendConditionalTaskMove(credentials, move, current, deps, beforeMove);
  return newUrl;
}

/** Send a single MOVE after the caller has checked its resource and relationships. */
export async function sendConditionalTaskMove(
  credentials: CalDAVCredentials,
  move: PreparedTaskMove,
  current: DavTask,
  deps: TaskReadDeps,
  beforeMove?: (destinationUrl: string, current: DavTask) => Promise<void>,
) {
  if (deps.signal?.aborted) throw new CalDAVError('cancelled', 'Sync was interrupted.');
  await beforeMove?.(move.destinationTaskUrl, current);
  if (deps.signal?.aborted) throw new CalDAVError('cancelled', 'Sync was interrupted.');
  const { status } = await webdavRequest({
    fetchImpl: deps.fetchImpl,
    timeoutMs: deps.timeoutMs,
    credentials,
    method: 'MOVE',
    url: move.taskUrl,
    headers: { Destination: move.destinationTaskUrl, Overwrite: 'F', 'If-Match': move.baseEtag },
  });
  requireMutationStatus(status);
  return move.destinationTaskUrl;
}
