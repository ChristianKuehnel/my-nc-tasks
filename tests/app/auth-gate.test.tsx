import { fireEvent, render, screen } from '@testing-library/react-native';
import { Alert, Linking, useColorScheme } from 'react-native';
import RootScreen from '@/app/index';
import { AuthProvider } from '@/features/auth/auth-provider';
import { SettingsScreen } from '@/features/auth/settings-screen';
import { useAuth, type UseAuthResult } from '@/features/auth/use-auth';
import { useLists } from '@/features/lists/use-lists';

jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return Object.defineProperty(Object.create(actual), 'useColorScheme', { value: jest.fn() });
});
jest.mock('@/features/auth/use-auth', () => ({ useAuth: jest.fn() }));
jest.mock('@/features/lists/use-lists', () => ({ useLists: jest.fn() }));
jest.mock('@/features/tasks/use-startup-task-refresh', () => ({
  useStartupTaskRefresh: jest.fn(),
}));
jest.mock('@/features/tasks/use-automatic-task-sync', () => ({ useAutomaticTaskSync: jest.fn() }));

function authResult(overrides: Partial<UseAuthResult> = {}): UseAuthResult {
  return {
    status: 'unauthenticated',
    session: null,
    error: null,
    login: jest.fn(),
    cancel: jest.fn(),
    logout: jest.fn(),
    ...overrides,
  };
}

const SESSION = {
  serverUrl: 'https://cloud.example.com',
  loginName: 'alice',
  appPassword: 'unused-test-value',
};

function renderRoot(auth: UseAuthResult) {
  jest.mocked(useAuth).mockReturnValue(auth);
  return render(
    <AuthProvider>
      <RootScreen />
    </AuthProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useColorScheme).mockReturnValue('light');
});
afterEach(() => jest.restoreAllMocks());

it('waits for session restore before opening lists or Settings', async () => {
  await renderRoot(authResult({ status: 'restoring' }));
  expect(screen.getByText('Loading…')).toBeOnTheScreen();
  expect(screen.queryByRole('header', { name: 'Settings' })).toBeNull();
  expect(useLists).not.toHaveBeenCalled();
});

it('opens Settings for setup and preserves connection errors', async () => {
  await renderRoot(authResult({ error: 'Could not connect to Nextcloud.' }));
  expect(screen.getByRole('header', { name: 'Settings' })).toBeOnTheScreen();
  expect(screen.getByText('Connect to Nextcloud')).toBeOnTheScreen();
  expect(screen.getByRole('alert')).toHaveTextContent('Could not connect to Nextcloud.');
  expect(useLists).not.toHaveBeenCalled();
});

it('keeps the cancel action in Settings during browser sign-in', async () => {
  const cancel = jest.fn();
  await renderRoot(authResult({ status: 'authenticating', cancel }));
  expect(screen.getByText('Waiting for the login to finish…')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel login' }));
  expect(cancel).toHaveBeenCalledTimes(1);
});

it('shows account details and signs out only after confirmation', async () => {
  const logout = jest.fn();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  await render(
    <SettingsScreen auth={authResult({ status: 'authenticated', session: SESSION, logout })} />,
  );
  expect(screen.getByText(SESSION.serverUrl)).toBeOnTheScreen();
  expect(screen.getByText(SESSION.loginName)).toBeOnTheScreen();
  expect(screen.queryByText(SESSION.appPassword)).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Sign Out' }));
  expect(logout).not.toHaveBeenCalled();
  alert.mock.calls[0][2]?.find(({ style }) => style === 'destructive')?.onPress?.();
  expect(logout).toHaveBeenCalledTimes(1);
});

it('opens the fixed public feedback link without attaching session details', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  await render(<SettingsScreen auth={authResult({ status: 'authenticated', session: SESSION })} />);
  const feedback = screen.getByRole('link', { name: 'Send feedback on GitHub' });
  expect(feedback).toHaveStyle({ minHeight: 44 });
  await fireEvent.press(feedback);
  expect(open).toHaveBeenCalledWith('https://github.com/ChristianKuehnel/my-nc-tasks/issues/new');
});
