import { fireEvent, render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { TaskTimeField } from '@/features/tasks/task-time-field';

jest.mock('@react-native-community/datetimepicker', () => {
  const { Pressable } = jest.requireActual('react-native') as typeof import('react-native');
  return function MockPicker({
    accessibilityLabel,
    value,
    timeZoneName,
    onValueChange,
  }: {
    accessibilityLabel: string;
    value: Date;
    timeZoneName?: string;
    onValueChange: (event: object, date: Date) => void;
  }) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={timeZoneName}
        accessibilityValue={{ text: value.toISOString() }}
        onPress={() => onValueChange({}, new Date(value.getTime() + 86_400_000))}
      />
    );
  };
});

beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'ios');
});

afterEach(() => jest.restoreAllMocks());

it('edits a named-zone due time without converting its wall clock or TZID', async () => {
  const onChange = jest.fn();
  await render(
    <TaskTimeField
      label="Due"
      value={{ kind: 'zoned', value: '2027-03-27T09:30:00', tzid: 'Europe/Berlin' }}
      other={null}
      busy={false}
      onChange={onChange}
    />,
  );
  const picker = screen.getByRole('button', { name: 'Due date and time' });
  expect(picker).toHaveProp('accessibilityHint', 'UTC');
  expect(picker).toHaveProp('accessibilityValue', { text: '2027-03-27T09:30:00.000Z' });
  await fireEvent.press(picker);
  expect(onChange).toHaveBeenLastCalledWith({
    kind: 'zoned',
    value: '2027-03-28T09:30:00',
    tzid: 'Europe/Berlin',
  });
  await fireEvent(screen.getByRole('switch', { name: 'Due' }), 'valueChange', false);
  expect(onChange).toHaveBeenLastCalledWith(null);
});

it('keeps an all-day start date-only unless time is explicitly enabled', async () => {
  const onChange = jest.fn();
  await render(
    <TaskTimeField
      label="Start"
      value={{ kind: 'date', value: '2027-03-27' }}
      other={null}
      busy={false}
      onChange={onChange}
    />,
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Start date' }));
  expect(onChange).toHaveBeenLastCalledWith({ kind: 'date', value: '2027-03-28' });
  await fireEvent.press(screen.getByRole('button', { name: 'Add time to Start' }));
  expect(onChange).toHaveBeenLastCalledWith({ kind: 'floating', value: '2027-03-27T09:00:00' });
});
