import type { TaskTime } from '@/services/caldav';

export function taskDateLabel(time: TaskTime): string {
  const value = new Date(
    time.kind === 'date'
      ? `${time.value}T12:00:00Z`
      : time.kind === 'utc'
        ? time.value
        : `${time.value}Z`,
  );
  if (!Number.isFinite(value.getTime())) return time.value;

  // Only UTC is a real instant. Other types must display their saved calendar day and wall time.
  const label = value.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: time.kind === 'date' ? undefined : 'short',
    timeZone: time.kind === 'utc' ? undefined : 'UTC',
  });
  return time.kind === 'zoned' ? `${label} (${time.tzid})` : label;
}
