import { act, renderHook } from '@testing-library/react-native';
import { usePathname } from 'expo-router';
import { AppState, type AppStateStatus } from 'react-native';
import { createStartupTaskRefresh } from '@/features/tasks/startup-task-refresh';
import { useStartupTaskRefresh } from '@/features/tasks/use-startup-task-refresh';

jest.mock('expo-router', () => ({ usePathname: jest.fn() }));
jest.mock('@/features/tasks/startup-task-refresh', () => ({ createStartupTaskRefresh: jest.fn() }));

it('only runs for the active session on overview routes while the app is in the foreground', async () => {
  const session = { serverUrl: 'https://example.test', loginName: 'one', appPassword: 'mock' };
  const setEnabled = jest.fn();
  const remove = jest.fn();
  jest.mocked(createStartupTaskRefresh).mockReturnValue({ setEnabled });
  jest.mocked(usePathname).mockReturnValue('/');
  const previousState = AppState.currentState;
  AppState.currentState = 'active';
  let onChange!: (state: AppStateStatus) => void;
  const listener = jest.spyOn(AppState, 'addEventListener').mockImplementation((_, callback) => {
    onChange = callback;
    return { remove };
  });

  try {
    const { rerender } = await renderHook(
      ({ signedIn }: { signedIn: boolean }) => useStartupTaskRefresh(signedIn ? session : null),
      {
        initialProps: { signedIn: false },
      },
    );
    expect(createStartupTaskRefresh).not.toHaveBeenCalled();
    await rerender({ signedIn: true });
    expect(setEnabled.mock.calls).toEqual([[true]]);
    await act(() => onChange('background'));
    expect(setEnabled).toHaveBeenLastCalledWith(false);
    await act(() => onChange('active'));
    expect(setEnabled).toHaveBeenLastCalledWith(true);
    jest.mocked(usePathname).mockReturnValue('/tasks');
    await rerender({ signedIn: true });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(setEnabled).toHaveBeenLastCalledWith(false);
    jest.mocked(usePathname).mockReturnValue('/lists');
    await rerender({ signedIn: true });
    expect(setEnabled).toHaveBeenLastCalledWith(true);
    expect(createStartupTaskRefresh).toHaveBeenCalledTimes(1);
    await rerender({ signedIn: false });
    expect(setEnabled).toHaveBeenLastCalledWith(false);
  } finally {
    listener.mockRestore();
    AppState.currentState = previousState;
  }
});
