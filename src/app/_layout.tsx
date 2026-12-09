import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { Platform, useColorScheme } from 'react-native';
import { TaskNavigationProvider } from '@/features/tasks/task-navigation';
import { enableForegroundTaskReminders } from '@/services/notifications/task-reminders';

// Keep the native splash screen visible until the first render, so users
// never see a flash of unstyled content.
SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const colorScheme = useColorScheme();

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
      <TaskNavigationProvider>
        <Stack screenOptions={{ headerShown: false }} />
      </TaskNavigationProvider>
      <StatusBar style="auto" />
    </ThemeProvider>
  );
}
