import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { Platform, useColorScheme } from 'react-native';
import { AuthProvider, useSession } from '@/features/auth/auth-provider';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import { TaskNavigationProvider } from '@/features/tasks/task-navigation';
import { enableForegroundTaskReminders } from '@/services/notifications/task-reminders';

// Keep the native splash screen visible until the first render, so users
// never see a flash of unstyled content.
SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const colorScheme = useColorScheme();
  const colors = useAuthColors();

  useEffect(() => {
    void SplashScreen.hideAsync();
  }, []);

  useEffect(() => {
    if (Platform.OS === 'ios') {
      // Register for the lifetime of the app, even before a task is opened.
      // Keep startup usable if the native notifications module is unavailable.
      void enableForegroundTaskReminders().catch(() => undefined);
    }
  }, []);

  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <AuthProvider>
        <TaskStack backgroundColor={colors.groupBackground} />
      </AuthProvider>
      <StatusBar style="auto" />
    </ThemeProvider>
  );
}

function TaskStack({ backgroundColor }: { backgroundColor: string }) {
  const { session } = useSession();
  return (
    <TaskNavigationProvider signedIn={session !== null}>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor } }}>
        <Stack.Screen name="index" />
        <Stack.Protected guard={session !== null}>
          <Stack.Screen name="settings" />
          <Stack.Screen name="tasks" />
          <Stack.Screen name="smart-tasks" />
          <Stack.Screen name="task-editor" />
        </Stack.Protected>
      </Stack>
    </TaskNavigationProvider>
  );
}
