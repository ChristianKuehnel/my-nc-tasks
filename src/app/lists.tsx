import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';

import { ListsScreen } from '@/features/lists/lists-screen';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import { useAuth } from '@/features/auth/use-auth';
import { useTaskNavigation } from '@/features/tasks/task-navigation';

/**
 * Task list route (Phase 1.3). Only reachable while authenticated; the
 * session is restored from SecureStore by the same `useAuth` hook the app
 * root uses, so the lists screen works independently of navigation state.
 */
export default function ListsRoute() {
  const auth = useAuth();
  const colors = useAuthColors();
  const session = auth.session;
  const navigation = useTaskNavigation(session);

  if (auth.status !== 'authenticated' || session === null) {
    return (
      <View
        style={[styles.loading, { backgroundColor: colors.background }]}
        accessibilityLiveRegion="polite"
      >
        <ActivityIndicator size="large" color={colors.action} />
        <Text style={[styles.loadingText, { color: colors.muted }]}>Loading…</Text>
      </View>
    );
  }

  return (
    <ListsScreen
      key={JSON.stringify([session.serverUrl, session.loginName])}
      session={session}
      onOpenSmartView={(view) => router.push({ pathname: '/smart-tasks', params: { view } })}
      onOpenList={
        navigation
          ? (calendar) => {
              navigation.selectCalendar(calendar, session);
              router.push('/tasks');
            }
          : undefined
      }
    />
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  loadingText: {
    fontSize: 16,
  },
});
