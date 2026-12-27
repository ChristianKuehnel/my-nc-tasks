import { act, userEvent } from '@testing-library/react-native';
import { renderRouter, screen } from 'expo-router/testing-library';
import { useState } from 'react';
import { Alert } from 'react-native';

import RootScreen from '@/app/index';
import ListsRoute from '@/app/lists';
import SettingsRoute from '@/app/settings';
import SmartTasksRoute from '@/app/smart-tasks';
import TasksRoute from '@/app/tasks';
import TaskEditorRoute from '@/app/task-editor';
import RootLayout from '@/app/_layout';
import { useAuth, type UseAuthResult } from '@/features/auth/use-auth';
import { refreshTaskSnapshot } from '@/services/caldav';
import { parseVTodoResource } from '@/services/caldav/vtodo';

jest.mock('@/features/tasks/use-automatic-task-sync', () => ({
  useAutomaticTaskSync: jest.fn(),
  subscribeAutomaticTaskSync: jest.fn(),
}));
jest.mock('@/features/tasks/use-startup-task-refresh', () => ({
  useStartupTaskRefresh: jest.fn(),
}));

jest.mock('@/services/storage/task-edit-queue', () => ({
  taskEditQueue: { list: async () => [] },
}));

jest.mock('@/services/caldav', () => ({
  ...jest.requireActual('@/services/caldav'),
  refreshTaskSnapshot: jest.fn(),
}));

jest.mock('@/features/auth/use-auth', () => ({ useAuth: jest.fn() }));

const session = {
  serverUrl: 'https://cloud.example.com',
  loginName: 'alice',
  appPassword: 'unused-test-value',
};

const routes = {
  _layout: RootLayout,
  index: RootScreen,
  lists: ListsRoute,
  tasks: TasksRoute,
  settings: SettingsRoute,
  'smart-tasks': SmartTasksRoute,
  'task-editor': TaskEditorRoute,
};

function useTestAuth(initial: UseAuthResult['session']): UseAuthResult {
  const [account, setAccount] = useState(initial);
  return {
    status: account ? 'authenticated' : 'unauthenticated',
    session: account,
    error: null,
    login: async () => setAccount(session),
    logout: async () => setAccount(null),
    cancel: jest.fn(),
  };
}

beforeEach(() => {
  jest.mocked(useAuth).mockImplementation(function useSignedIn() {
    return useTestAuth(session);
  });
});
afterEach(() => jest.restoreAllMocks());

jest.mock('@/features/lists/use-lists', () => ({
  useLists: () => ({
    status: 'ready',
    owned: [
      {
        url: 'https://cloud.example.com/tasks/',
        displayName: 'Groceries',
        canRead: true,
        canWrite: true,
      },
    ],
    shared: [],
    isCreating: false,
    getShares: () => [],
  }),
}));

it('opens Task lists directly and presents Settings from the gear', async () => {
  await renderRouter(routes);
  const user = userEvent.setup();
  expect(screen).toHavePathname('/');
  expect(screen.getByRole('header', { name: 'Task lists' })).toBeOnTheScreen();
  await user.press(screen.getByRole('button', { name: 'Settings' }));
  expect(screen).toHavePathname('/settings');
  expect(screen.getByRole('header', { name: 'Settings' })).toBeOnTheScreen();
  await user.press(screen.getByRole('button', { name: 'Back to lists' }));
  expect(screen).toHavePathname('/');
  expect(screen.getByRole('header', { name: 'Task lists' })).toBeOnTheScreen();
});

it('uses Settings for setup and returns to setup on sign-out', async () => {
  jest.mocked(useAuth).mockImplementation(function useSignedOut() {
    return useTestAuth(null);
  });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  await renderRouter(routes);
  const user = userEvent.setup();
  expect(screen.getByRole('header', { name: 'Settings' })).toBeOnTheScreen();
  await user.type(screen.getByLabelText('Server URL'), 'cloud.example.com');
  await user.press(screen.getByRole('button', { name: 'Continue to login' }));
  expect(screen.getByRole('header', { name: 'Task lists' })).toBeOnTheScreen();
  await user.press(screen.getByRole('button', { name: 'Settings' }));
  await user.press(screen.getByRole('button', { name: 'Sign Out' }));
  await act(async () =>
    alert.mock.calls[0][2]?.find(({ style }) => style === 'destructive')?.onPress?.(),
  );
  expect(screen).toHavePathname('/');
  expect(screen.getByLabelText('Server URL')).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Back to lists' })).toBeNull();
});

it('puts each task view on the stack so Back reveals the correct previous screen', async () => {
  jest.mocked(refreshTaskSnapshot).mockResolvedValue({
    syncToken: null,
    tasks: [
      {
        url: 'https://cloud.example.com/tasks/milk.ics',
        etag: '"1"',
        resource: parseVTodoResource(
          'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:milk\r\nSUMMARY:Milk\r\nEND:VTODO\r\nEND:VCALENDAR\r\n',
        ),
      },
    ],
  });
  await renderRouter(routes);
  const user = userEvent.setup();
  await user.press(screen.getByRole('button', { name: 'Open list Groceries' }));
  expect(screen).toHavePathname('/tasks');
  await user.press(await screen.findByRole('button', { name: 'Open Milk' }));
  expect(screen.getByRole('header', { name: 'Edit task' })).toBeOnTheScreen();
  expect(screen).toHavePathname('/task-editor');

  await user.press(screen.getByRole('button', { name: 'Back to tasks' }));
  expect(screen).toHavePathname('/tasks');
  expect(screen.getByRole('button', { name: 'Open Milk' })).toBeOnTheScreen();
  await user.press(screen.getByRole('button', { name: 'Back to lists' }));
  expect(screen).toHavePathname('/');
  expect(screen.getByRole('header', { name: 'Task lists' })).toBeOnTheScreen();
});
