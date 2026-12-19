import { readTaskRecurrence, type DavTask } from '@/services/caldav';
import { taskEntry } from './smart-views';

export function supportsParentLink(task: DavTask): boolean {
  const { kind } = readTaskRecurrence(task.resource.serialize());
  return kind === 'none' || kind === 'unavailable';
}

export function taskHierarchy(
  tasks: readonly DavTask[],
  isCompleted = (task: DavTask) => taskEntry(task).completed,
) {
  const byUid = new Map<string, DavTask | null>();
  const parents = new Map<DavTask, DavTask>();
  const children = new Map<DavTask, DavTask[]>();
  for (const task of tasks) {
    const { uid } = taskEntry(task);
    byUid.set(uid, byUid.has(uid) ? null : task);
  }
  for (const task of tasks) {
    const links = taskEntry(task).relationships.filter(({ type }) => type === 'PARENT');
    const parent = links.length === 1 ? byUid.get(links[0].uid) : null;
    if (parent) parents.set(task, parent);
  }

  // Break invalid cycles for display, without modifying the server links.
  const seen = new Set<DavTask>();
  for (const task of tasks) {
    const path = new Set<DavTask>();
    let node: DavTask | undefined = task;
    while (node && !seen.has(node) && !path.has(node)) {
      path.add(node);
      node = parents.get(node);
    }
    if (node && path.has(node)) {
      let cycle = node;
      do {
        const next = parents.get(cycle)!;
        parents.delete(cycle);
        cycle = next;
      } while (cycle !== node);
    }
    for (const item of path) seen.add(item);
  }

  const roots: DavTask[] = [];
  for (const task of tasks) {
    const parent = parents.get(task);
    if (!parent) roots.push(task);
    else {
      const siblings = children.get(parent);
      if (siblings) siblings.push(task);
      else children.set(parent, [task]);
    }
  }
  const active = new Set<DavTask>();
  for (const task of tasks) {
    if (isCompleted(task)) continue;
    let node: DavTask | undefined = task;
    while (node && !active.has(node)) {
      active.add(node);
      node = parents.get(node);
    }
  }
  return { roots, children, parents, active };
}

export function rowHierarchyActions(hierarchy: ReturnType<typeof taskHierarchy>) {
  const actions = new Map<DavTask, { label: 'Indent' | 'Outdent'; parentUid: string | null }[]>();
  function add(task: DavTask, label: 'Indent' | 'Outdent', parentUid: string | null) {
    const existing = actions.get(task);
    if (existing) existing.push({ label, parentUid });
    else actions.set(task, [{ label, parentUid }]);
  }
  const uidCounts = new Map<string, number>();
  for (const task of [...hierarchy.roots, ...hierarchy.parents.keys()]) {
    const { uid } = taskEntry(task);
    uidCounts.set(uid, (uidCounts.get(uid) ?? 0) + 1);
  }
  for (const siblings of [
    hierarchy.roots.filter((task) => hierarchy.active.has(task)),
    hierarchy.roots.filter((task) => !hierarchy.active.has(task)),
    ...hierarchy.children.values(),
  ]) {
    for (let i = 1; i < siblings.length; i++) {
      const task = siblings[i];
      const previous = siblings[i - 1];
      const { uid } = taskEntry(previous);
      const parent = hierarchy.parents.get(task);
      if (
        uidCounts.get(taskEntry(task).uid) === 1 &&
        uidCounts.get(uid) === 1 &&
        supportsParentLink(previous) &&
        (parent !== undefined ||
          (!taskEntry(previous).relationships.some(({ type }) => type === 'PARENT') &&
            !taskEntry(task).relationships.some(({ type }) => type === 'PARENT')))
      ) {
        add(task, 'Indent', uid);
      }
    }
  }
  for (const [task, parent] of hierarchy.parents) {
    const grandparent = hierarchy.parents.get(parent);
    if (!grandparent && taskEntry(parent).relationships.some(({ type }) => type === 'PARENT'))
      continue;
    add(task, 'Outdent', grandparent ? taskEntry(grandparent).uid : null);
  }
  return actions;
}
