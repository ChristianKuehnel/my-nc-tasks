import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AppState, Linking, type AppStateStatus } from 'react-native';
import { TaskReminder } from '@/features/tasks/task-reminder';
import {
  getTaskReminderDelivery,
  readTaskReminder,
  removeTaskReminder,
  saveTaskReminder,
} from '@/services/notifications/task-reminders';

jest.mock('@react-native-community/datetimepicker', () => {
  const { Pressable } = jest.requireActual('react-native') as typeof import('react-native');
  return function MockPicker({
    value,
    onValueChange,
  }: {
    value: Date;
    onValueChange: (event: object, date: Date) => void;
  }) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Mock native picker"
        accessibilityValue={{ text: value.toISOString() }}
        onPress={() => onValueChange({}, new Date(value.getTime() + 60_000))}
      />
    );
  };
});

jest.mock('@/services/notifications/task-reminders', () => ({
  getTaskReminderDelivery: jest.fn(),
  readTaskReminder: jest.fn(),
  removeTaskReminder: jest.fn(),
  saveTaskReminder: jest.fn(),
}));

const key = {
  serverUrl: 'https://example.test',
  loginName: 'user',
  taskUrl: 'https://example.test/task.ics',
};
const listUrl = 'https://example.test/tasks/';

beforeEach(() => {
  jest.mocked(getTaskReminderDelivery).mockResolvedValue(null);
});

afterEach(() => jest.restoreAllMocks());

it('preselects an existing reminder and explicitly saves the selected time and task title', async () => {
  const scheduled = new Date(Math.ceil(Date.now() / 60_000) * 60_000 + 5 * 60_000);
  jest.mocked(readTaskReminder).mockResolvedValue(scheduled);
  const taskTitle = 'Water the plants';
  await render(
    <TaskReminder
      {...key}
      listUrl={listUrl}
      taskTitle={taskTitle}
      completed={false}
      busy={false}
    />,
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Remind me' }));
  const picker = await screen.findByRole('button', { name: 'Mock native picker' });
  expect(picker).toHaveProp('accessibilityValue', { text: scheduled.toISOString() });
  await fireEvent.press(picker);
  expect(saveTaskReminder).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Save reminder' }));
  expect(saveTaskReminder).toHaveBeenCalledWith(
    { ...key, listUrl },
    new Date(scheduled.getTime() + 60_000),
    taskTitle,
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Remove reminder' }));
  expect(removeTaskReminder).toHaveBeenCalledWith(key);
});

it('allows removal, but not scheduling, for a completed task', async () => {
  jest.mocked(readTaskReminder).mockResolvedValue(new Date(Date.now() + 120_000));
  await render(
    <TaskReminder {...key} listUrl={listUrl} taskTitle="Water the plants" completed busy={false} />,
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Manage reminder' }));
  expect(screen.queryByRole('button', { name: 'Save reminder' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Mock native picker' })).toBeNull();
  await fireEvent.press(await screen.findByRole('button', { name: 'Remove reminder' }));
  expect(removeTaskReminder).toHaveBeenCalledWith(key);
});

it('explains disabled Lock Screen alerts and clears the warning after returning from Settings', async () => {
  let onStateChange: ((state: AppStateStatus) => void) | undefined;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, listener) => {
    onStateChange = listener;
    return { remove: jest.fn() };
  });
  const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
  jest.mocked(readTaskReminder).mockResolvedValue(new Date(Date.now() + 120_000));
  jest.mocked(getTaskReminderDelivery).mockResolvedValueOnce('lock-screen-off');
  await render(
    <TaskReminder
      {...key}
      listUrl={listUrl}
      taskTitle="Water the plants"
      completed={false}
      busy={false}
    />,
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Remind me' }));
  const settings = await screen.findByRole('button', { name: 'Open iPhone Settings' });
  expect(
    screen.getByText('Lock Screen alerts for this app are turned off in iPhone Settings.'),
  ).toBeOnTheScreen();
  await fireEvent.press(settings);
  expect(openSettings).toHaveBeenCalledTimes(1);
  await act(async () => onStateChange?.('active'));
  expect(screen.queryByRole('button', { name: 'Open iPhone Settings' })).toBeNull();
  expect(screen.getByText(/^Scheduled:/)).toBeOnTheScreen();
});
