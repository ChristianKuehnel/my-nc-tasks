import { router } from 'expo-router';
import { useSession } from '@/features/auth/auth-provider';
import { SettingsScreen } from '@/features/auth/settings-screen';

export default function SettingsRoute() {
  const auth = useSession();
  return (
    <SettingsScreen
      auth={auth}
      onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))}
    />
  );
}
