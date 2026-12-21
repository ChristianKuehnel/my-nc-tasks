import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { CalDAVError } from './http';

interface TaskReportEntry {
  href: string;
  etag: string | null;
  source: string | null;
}

type Node = Record<string, unknown>;

// Keep text and CDATA in order and don't trim or coerce iCalendar text.
const parser = new XMLParser({
  preserveOrder: true,
  removeNSPrefix: true,
  trimValues: false,
  parseTagValue: false,
  processEntities: false,
  cdataPropName: '#cdata',
});

function incomplete(): never {
  throw new CalDAVError('server_error', 'The server returned an incomplete task report.');
}

function children(node: Node, name: string): Node[] {
  const value = node[name];
  if (!Array.isArray(value)) return incomplete();
  return value as Node[];
}

function elements(nodes: Node[]): Node[] {
  return nodes.filter((node) => {
    if (!('#text' in node)) return !Object.keys(node)[0]?.startsWith('?');
    if (typeof node['#text'] !== 'string' || node['#text'].trim()) return incomplete();
    return false;
  });
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function text(node: Node, name: string): string {
  return children(node, name)
    .map((part) => {
      if ('#cdata' in part) {
        const [value] = children(part, '#cdata');
        if (typeof value?.['#text'] !== 'string') return incomplete();
        return value['#text'];
      }
      const value = part['#text'];
      if (typeof value !== 'string') return incomplete();
      // Decode once, so e.g. &amp;#13; stays literal. XML itself normalizes
      // raw CRLF, but a CR represented by a character reference survives.
      return value.replace(
        /&(amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);|&/g,
        (_, ref?: string) => {
          if (!ref) return incomplete();
          if (ref in entities) return entities[ref];
          const cp = ref.startsWith('#x') ? parseInt(ref.slice(2), 16) : Number(ref.slice(1));
          if (
            ![9, 10, 13].includes(cp) &&
            !(cp >= 0x20 && cp <= 0xd7ff) &&
            !(cp >= 0xe000 && cp <= 0xfffd) &&
            !(cp >= 0x10000 && cp <= 0x10ffff)
          )
            return incomplete();
          return String.fromCodePoint(cp);
        },
      );
    })
    .join('');
}

function one(nodes: Node[], name: string): Node {
  const matches = nodes.filter((node) => name in node);
  if (matches.length !== 1) return incomplete();
  return matches[0];
}

function status(nodes: Node[]): number {
  const line = text(one(nodes, 'status'), 'status').trim();
  const code = Number(/^HTTP\/\d+(?:\.\d+)?\s+(\d{3})(?:\s|$)/.exec(line)?.[1]);
  if (code !== 200 && code !== 404) return incomplete();
  return code;
}

function multistatus(xml: string): Node[] {
  let root: Node[];
  try {
    if (/<!DOCTYPE\b/i.test(xml) || XMLValidator.validate(xml) !== true) return incomplete();
    root = elements(parser.parse(xml) as Node[]);
  } catch {
    return incomplete();
  }
  if (root.length !== 1) return incomplete();
  return elements(children(root[0], 'multistatus'));
}

function responseFields(response: Node) {
  const fields = elements(children(response, 'response'));
  const href = text(one(fields, 'href'), 'href').trim();
  if (!href || fields.some((field) => 'error' in field)) return incomplete();
  return { href, fields };
}

function taskProperties(fields: Node[], withData: boolean) {
  if (fields.some((field) => 'status' in field)) return incomplete();
  const values = new Map<string, string | null>();
  for (const field of fields.filter((field) => 'propstat' in field)) {
    const parts = elements(children(field, 'propstat'));
    const code = status(parts);
    if (parts.some((part) => 'error' in part)) return incomplete();
    const props = elements(children(one(parts, 'prop'), 'prop'));
    for (const prop of props) {
      const name = Object.keys(prop)[0];
      if (name !== 'getetag' && name !== 'calendar-data') continue;
      if (values.has(name)) return incomplete();
      const value = code === 404 ? null : text(prop, name);
      if (value !== null && !value.trim()) return incomplete();
      values.set(name, value);
    }
  }

  // An explicit 404 for a requested property permits compatibility
  // fallback. A response that just omits it may be incomplete instead.
  const etag = values.get('getetag')?.trim() ?? null;
  if (
    !values.has('getetag') ||
    (etag !== null && !/^(?:W\/)?"[\x21\x23-\x7e\x80-\xff]*"$/.test(etag))
  )
    return incomplete();
  if (withData && !values.has('calendar-data')) return incomplete();
  return { etag, source: withData ? (values.get('calendar-data') ?? null) : null };
}

/** Parse a complete, non-paginated calendar-query or calendar-multiget. */
export function parseTaskReport(xml: string, withData: boolean): TaskReportEntry[] {
  return multistatus(xml).flatMap((response) => {
    if ('responsedescription' in response) return [];
    const { href, fields } = responseFields(response);
    return [{ href, ...taskProperties(fields, withData) }];
  });
}

type TaskChange =
  { href: string; deleted: true } | { href: string; deleted: false; etag: string | null };

/** Only complete reports with an unambiguous watermark can advance the cache. */
export function parseTaskSyncReport(xml: string): { token: string; entries: TaskChange[] } {
  const nodes = multistatus(xml);
  const token = text(one(nodes, 'sync-token'), 'sync-token').trim();
  if (!token || /\s/.test(token)) return incomplete();
  const entries = nodes.flatMap<TaskChange>((response) => {
    if ('responsedescription' in response || 'sync-token' in response) return [];
    const { href, fields } = responseFields(response);
    if (fields.some((field) => 'status' in field)) {
      if (status(fields) !== 404 || fields.some((field) => 'propstat' in field))
        return incomplete();
      return [{ href, deleted: true }];
    }
    return [{ href, deleted: false, etag: taskProperties(fields, false).etag }];
  });
  return { token, entries };
}
