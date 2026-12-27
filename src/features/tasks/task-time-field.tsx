import DateTimePicker from '@react-native-community/datetimepicker';
import { useState } from 'react';
import { Platform, Switch, Text, View } from 'react-native';
import { GroupDivider, GroupRow } from '@/components/grouped-controls';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import type { TaskTime } from '@/services/caldav';
import { TaskField } from './task-controls';

function pickerDate(time: TaskTime): Date {
  if (time.kind === 'date') return new Date(`${time.value}T12:00:00Z`);
  return new Date(time.kind === 'utc' ? time.value : `${time.value}Z`);
}

function fromPicker(date: Date, template: TaskTime): TaskTime {
  const iso = date.toISOString();
  if (template.kind === 'date') return { kind: 'date', value: iso.slice(0, 10) };
  if (template.kind === 'utc') return { kind: 'utc', value: `${iso.slice(0, 19)}Z` };
  return { ...template, value: iso.slice(0, 19) };
}

export function localDay() {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function TextTimeField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: TaskTime | null;
  onChange: (value: TaskTime | null) => void;
}) {
  const [text, setText] = useState(value?.value ?? '');
  const [originalZone] = useState(() => (value?.kind === 'zoned' ? value.tzid : null));
  return (
    <TaskField
      label={label}
      value={text}
      onChangeText={(input) => {
        setText(input);
        const time = input.trim();
        if (!time) onChange(null);
        else if (/^\d{4}-\d{2}-\d{2}$/.test(time)) onChange({ kind: 'date', value: time });
        else if (time.endsWith('Z')) onChange({ kind: 'utc', value: time });
        else
          onChange(
            originalZone
              ? { kind: 'zoned', tzid: originalZone, value: time }
              : { kind: 'floating', value: time },
          );
      }}
    />
  );
}

export function TaskTimeField({
  label,
  value,
  other,
  busy,
  onChange,
}: {
  label: 'Start' | 'Due' | 'Repeat start';
  value: TaskTime | null;
  other: TaskTime | null;
  busy: boolean;
  onChange: (value: TaskTime | null) => void;
}) {
  const colors = useAuthColors();
  // Retain a timed field's own kind and zone if switched to all-day and back.
  const [timed, setTimed] = useState(() => (value?.kind !== 'date' ? value : null));
  if (Platform.OS !== 'ios')
    return (
      <View style={{ padding: 14 }}>
        <TextTimeField label={label} value={value} onChange={onChange} />
      </View>
    );
  const date = value ? pickerDate(value) : null;
  const valid = date !== null && Number.isFinite(date.getTime());
  return (
    <View>
      <GroupRow
        label={label}
        icon="calendar-outline"
        trailing={
          <Switch
            accessibilityRole="switch"
            accessibilityLabel={label}
            accessibilityState={{ checked: !!value, disabled: busy }}
            disabled={busy}
            hitSlop={7}
            value={!!value}
            onValueChange={(enabled) =>
              onChange(enabled ? (other ?? { kind: 'date', value: localDay() }) : null)
            }
          />
        }
      />
      {value && (
        <>
          <View style={{ paddingHorizontal: 14, gap: 6 }}>
            {valid ? (
              <DateTimePicker
                accessibilityLabel={
                  value.kind === 'date' ? `${label} date` : `${label} date and time`
                }
                mode={value.kind === 'date' ? 'date' : 'datetime'}
                display="compact"
                value={date}
                // Floating and TZID values are wall-clock components, not device-zone instants.
                timeZoneName={value.kind === 'utc' ? undefined : 'UTC'}
                disabled={busy}
                onValueChange={(_, selected) => onChange(fromPicker(selected, value))}
              />
            ) : (
              <Text style={{ color: colors.muted }}>Unsupported saved date: {value.value}</Text>
            )}
            {value.kind === 'zoned' && <Text style={{ color: colors.muted }}>{value.tzid}</Text>}
          </View>
          {valid && (
            <GroupRow
              label={value.kind === 'date' ? `Add time to ${label}` : `Make ${label} all-day`}
              tone="action"
              disabled={busy}
              onPress={() => {
                if (value.kind !== 'date') {
                  setTimed(value);
                  const day =
                    value.kind === 'utc'
                      ? new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
                          .toISOString()
                          .slice(0, 10)
                      : value.value.slice(0, 10);
                  onChange({ kind: 'date', value: day });
                } else {
                  const template = timed ?? (other?.kind !== 'date' ? other : null);
                  if (template?.kind === 'utc') {
                    onChange(fromPicker(new Date(`${value.value}T09:00:00`), template));
                  } else {
                    onChange({
                      ...(template ?? { kind: 'floating' }),
                      value: `${value.value}T09:00:00`,
                    });
                  }
                }
              }}
            />
          )}
          {label === 'Repeat start' && <GroupDivider />}
        </>
      )}
    </View>
  );
}
