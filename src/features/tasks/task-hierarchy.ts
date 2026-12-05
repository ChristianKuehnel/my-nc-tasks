import { readTaskRecurrence, type DavTask } from '@/services/caldav';
import { taskEntry } from './smart-views';

export function supportsParentLink(task: DavTask): boolean {
  const { kind } = readTaskRecurrence(task.resource.serialize());
  return kind === 'none' || kind === 'unavailable';
}

export function taskHierarchy(tasks: readonly DavTask[]) {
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
    if (taskEntry(task).completed) continue;
    let node: DavTask | undefined = task;
    while (node && !active.has(node)) {
      active.add(node);
      node = parents.get(node);
    }
  }
  return { roots, children, active };
}
