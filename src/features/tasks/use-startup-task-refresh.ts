import { usePathname } from 'expo-router';
import { useLayoutEffect, useMemo } from 'react';
import { AppState } from 'react-native';
import type { AuthSession } from '@/services/nextcloud/types';
import { createStartupTaskRefresh } from './startup-task-refresh';

export function useStartupTaskRefresh(session: AuthSession | null) {
  const pathname = usePathname();
  const { serverUrl, loginName, appPassword } = session ?? {};
  const refresh = useMemo(
    () =>
      serverUrl && loginName && appPassword
        ? createStartupTaskRefresh({ serverUrl, loginName, appPassword })
        : null,
    [serverUrl, loginName, appPassword],
  );
  const overview = pathname === '/' || pathname === '/lists';

  useLayoutEffect(() => {
    if (!refresh || !overview) return;
    const subscription = AppState.addEventListener('change', (state) => {
      refresh.setEnabled(state === 'active');
    });
    refresh.setEnabled(AppState.currentState === 'active');
    return () => {
      subscription.remove();
      refresh.setEnabled(false);
    };
  }, [refresh, overview]);
}
