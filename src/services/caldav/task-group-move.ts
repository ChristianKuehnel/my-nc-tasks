import { CalDAVError } from './http';
import {
  prepareTaskMoveTarget,
  sendConditionalTaskMove,
  snapshotTasks,
  type DavTask,
  type PreparedTaskMove,
  type TaskReadDeps,
} from './tasks';
import type { CalDAVCalendar, CalDAVCredentials } from './types';
import { assertSingleTask, parseVTodoResource } from './vtodo';

type Account = Pick<CalDAVCredentials, 'serverUrl'>;

function assertNoOutsideLinks(
  tasks: readonly DavTask[],
  plannedUrls: Set<string>,
  uids: Set<string>,
) {
  if (
    tasks.some(
      (item) =>
        !plannedUrls.has(item.url) &&
        item.resource.occurrences.some(
          ({ uid, relationships }) =>
            uids.has(uid) || relationships.some((link) => uids.has(link.uid)),
        ),
    )
  ) {
    throw new CalDAVError('conflict', 'Another task uses or links to a task in this group.');
  }
}

/** Capture one complete, unambiguous in-list tree, in parent-first order. */
export function prepareTaskGroupMove(
  account: Account,
  source: CalDAVCalendar,
  destination: CalDAVCalendar,
  selected: DavTask,
  tasks: readonly DavTask[],
): PreparedTaskMove[] | null {
  const root = tasks.find(({ url }) => url === selected.url);
  if (!root || root.etag !== selected.etag) {
    throw new CalDAVError('conflict', 'The task has changed. Refresh and try again.');
  }
  const rootUid = root.resource.occurrences[0].uid;
  const childrenByParent = new Map<string, DavTask[]>();
  for (const task of tasks) {
    for (const { relationships } of task.resource.occurrences) {
      for (const link of relationships) {
        if (link.type !== 'PARENT') continue;
        const children = childrenByParent.get(link.uid) ?? [];
        children.push(task);
        childrenByParent.set(link.uid, children);
      }
    }
  }
  if (!childrenByParent.has(rootUid)) return null;

  const group: PreparedTaskMove[] = [];
  const urls = new Set<string>();
  const uids = new Set<string>();
  const remaining = [{ task: root, parentUid: null as string | null }];
  while (remaining.length) {
    const { task, parentUid } = remaining.pop()!;
    const entry = task.resource.occurrences[0];
    assertSingleTask(task.resource.serialize());
    if (
      urls.has(task.url) ||
      uids.has(entry.uid) ||
      (parentUid === null
        ? entry.relationships.length !== 0
        : entry.relationships.length !== 1 ||
          entry.relationships[0].type !== 'PARENT' ||
          entry.relationships[0].uid !== parentUid)
    ) {
      throw new CalDAVError('bad_request', 'This group has ambiguous or external task links.');
    }
    urls.add(task.url);
    uids.add(entry.uid);
    group.push(prepareTaskMoveTarget(account, source, destination, task));
    for (const child of childrenByParent.get(entry.uid) ?? []) {
      remaining.push({ task: child, parentUid: entry.uid });
    }
  }
  assertNoOutsideLinks(tasks, urls, uids);
  return group;
}

export function readTaskGroupMembers(payload: string): PreparedTaskMove[] {
  const members: unknown = JSON.parse(payload);
  if (
    !Array.isArray(members) ||
    members.length < 2 ||
    members.some(
      (member: unknown) =>
        !member ||
        typeof member !== 'object' ||
        !(
          ['taskUrl', 'destinationTaskUrl', 'destinationListUrl', 'baseEtag', 'payload'] as const
        ).every(
          (field) =>
            field in member && typeof (member as Record<string, unknown>)[field] === 'string',
        ),
    )
  ) {
    throw new CalDAVError('conflict', 'The saved group move could not be read.');
  }
  return members as PreparedTaskMove[];
}

type MoveOne = (
  member: PreparedTaskMove,
  move: (beforeMove?: Parameters<typeof sendConditionalTaskMove>[4]) => Promise<string>,
) => Promise<unknown>;

/** Infer durable progress from complete snapshots, never from a sent request. */
export async function replayTaskGroupMove(
  credentials: CalDAVCredentials,
  source: CalDAVCalendar,
  destination: CalDAVCalendar,
  members: PreparedTaskMove[],
  deps: TaskReadDeps,
  moveOne: MoveOne = (_, move) => move(),
): Promise<void> {
  const originals = members.map((member): DavTask => ({
    url: member.taskUrl,
    etag: member.baseEtag,
    resource: parseVTodoResource(member.payload),
  }));
  const prepared = prepareTaskGroupMove(credentials, source, destination, originals[0], originals);
  if (
    !prepared ||
    prepared.length !== members.length ||
    members.some(
      (member) =>
        !prepared.some(
          (task) =>
            task.taskUrl === member.taskUrl &&
            task.destinationListUrl === member.destinationListUrl &&
            task.destinationTaskUrl === member.destinationTaskUrl,
        ),
    )
  ) {
    throw new CalDAVError('conflict', 'The saved group no longer matches these lists.');
  }
  // Read the source first: a previous in-flight MOVE could still be
  // committing, so a newer destination read gives it a chance to appear.
  const sourceTasks = await snapshotTasks(credentials, source, deps);
  const destinationTasks = await snapshotTasks(credentials, destination, deps);
  const sourceByUrl = new Map(sourceTasks.map((task) => [task.url, task]));
  const destinationByUrl = new Map(destinationTasks.map((task) => [task.url, task]));
  const uids = new Set(originals.map(({ resource }) => resource.occurrences[0].uid));
  assertNoOutsideLinks(sourceTasks, new Set(members.map(({ taskUrl }) => taskUrl)), uids);
  assertNoOutsideLinks(
    destinationTasks,
    new Set(members.map(({ destinationTaskUrl }) => destinationTaskUrl)),
    uids,
  );

  // Classify the whole group before sending any writes on this attempt.
  const steps = members.map((member) => {
    const from = sourceByUrl.get(member.taskUrl);
    const to = destinationByUrl.get(member.destinationTaskUrl);
    if (!from && to?.resource.serialize() === member.payload) return { member, from };
    if (!to && from?.etag === member.baseEtag && from.resource.serialize() === member.payload) {
      return { member, from };
    }
    throw new CalDAVError('conflict', 'A task or destination changed while moving the group.');
  });
  for (const { member, from } of steps) {
    if (deps.signal?.aborted) throw new CalDAVError('cancelled', 'Sync was interrupted.');
    await moveOne(member, (beforeMove) =>
      from
        ? sendConditionalTaskMove(credentials, member, from, deps, beforeMove)
        : Promise.resolve(member.destinationTaskUrl),
    );
  }
}
