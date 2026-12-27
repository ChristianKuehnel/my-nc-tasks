import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { SettingsScreen } from '@/features/auth/settings-screen';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import { useSession } from '@/features/auth/auth-provider';
import { ListsScreen } from '@/features/lists/lists-screen';
import { useTaskNavigation } from '@/features/tasks/task-navigation';
import { useStartupTaskRefresh } from '@/features/tasks/use-startup-task-refresh';
import { useAutomaticTaskSync } from '@/features/tasks/use-automatic-task-sync';

export default function RootScreen() {
  const auth = useSession();
  const colors = useAuthColors();
  const session = auth.status === 'authenticated' ? auth.session : null;
  const navigation = useTaskNavigation(session);
  useStartupTaskRefresh(session);
  useAutomaticTaskSync(session);

  if (auth.status === 'restoring' || auth.status === 'signing-out') {
    return (
      <View
        style={[styles.loading, { backgroundColor: colors.groupBackground }]}
        accessibilityLiveRegion="polite"
      >
        <ActivityIndicator size="large" color={colors.action} />
        <Text style={[styles.loadingText, { color: colors.muted }]}>
          {auth.status === 'signing-out' ? 'Logging out…' : 'Loading…'}
        </Text>
      </View>
    );
  }

  if (session) {
    return (
      <ListsScreen
        session={session}
        onOpenSettings={() => router.push('./settings')}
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

  return <SettingsScreen auth={auth} />;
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
