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
  type BasicTaskChange,
  type SimpleTaskRecurrence,
  type TaskTime,
  type VTodoResource,
} from './vtodo';
import { parseTaskReport } from './task-report';
import { escapeXmlText } from './xml';

export interface DavTask {
  url: string;
  etag: string | null;
  resource: VTodoResource;
}

/** A saved body with a comparison-only revision, never a write precondition. */
export type SavedTask = DavTask & { etag: null; syncRevision?: string | null };
export type TaskReadDeps = MutationDeps & { signal?: AbortSignal };

const NS = 'xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"';
const PROPERTIES = '<D:prop><D:getetag/><C:calendar-data/></D:prop>';
const BATCH_SIZE = 50;
const STRONG_ETAG = /^"[\x21\x23-\x7e\x80-\xff]*"$/;

const taskQuery = (withData: boolean) => `<C:calendar-query ${NS}>
  ${withData ? PROPERTIES : '<D:prop><D:getetag/></D:prop>'}
  <C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VTODO"/></C:comp-filter></C:filter>
</C:calendar-query>`;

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

/** Load a complete snapshot. Never use an inventory ETag for a separately read body. */
export async function listTasks(
  credentials: CalDAVCredentials,
  calendar: CalDAVCalendar,
  deps: TaskReadDeps = {},
  previous: readonly SavedTask[] | null = null,
): Promise<DavTask[]> {
  requireAccess(calendar);

  async function report(body: string, withData: boolean, depth: '0' | '1') {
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

  if (previous === null) {
    try {
      const full = await report(taskQuery(true), true, '1');
      if (full.every(({ source }) => source !== null)) {
        return full.map(({ url, etag, source }) => fromBody(url, etag, source!));
      }
      if (full.some(({ source }) => source !== null))
        throw new CalDAVError('server_error', 'The full task report was incomplete.');
    } catch (error) {
      if (!canFallBack(error)) throw error;
    }
  }

  const inventory = await report(taskQuery(false), false, '1');
  const saved = new Map(previous?.map((item) => [item.url, item]));
  const fresh = new Map<string, DavTask>();
  const needed = inventory.filter(({ url, etag }) => {
    const item = saved.get(url);
    if (!item || !etag || !STRONG_ETAG.test(etag) || item.syncRevision !== etag) return true;
    fresh.set(url, { url, etag, resource: item.resource });
    return false;
  });

  let useGet = false;
  for (let i = 0; i < needed.length; i += BATCH_SIZE) {
    const batch = needed.slice(i, i + BATCH_SIZE);
    const expected = new Map(batch.map(({ url, etag }) => [url, etag]));
    if (!useGet) {
      const hrefs = batch.map(
        ({ url }) => `<D:href>${escapeXmlText(new URL(url).pathname)}</D:href>`,
      );
      const body = `<C:calendar-multiget ${NS}>${PROPERTIES}${hrefs.join('')}</C:calendar-multiget>`;
      try {
        const result = await report(body, true, '0');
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
    for (const { url, etag } of batch) {
      try {
        const item = await readTask(credentials, calendar, url, deps);
        if (etag && item.etag !== etag) changedDuringRefresh();
        fresh.set(url, item);
      } catch (error) {
        if (error instanceof CalDAVError && ['not_found', 'forbidden'].includes(error.code))
          changedDuringRefresh();
        throw error;
      }
    }
  }
  return inventory.map(({ url }) => fresh.get(url)!);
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
  const tasks = await listTasks(credentials, calendar, deps);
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
  const tasks = await listTasks(credentials, calendar, deps);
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
  const tasks = await listTasks(credentials, source, deps);
  const current = tasks.find((item) => item.url === url);
  if (!current && replay) {
    const destinationTasks = await listTasks(credentials, destination, deps);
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
  const destinationTasks = await listTasks(credentials, destination, deps);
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
