import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Group, GroupDivider, GroupRow } from '@/components/grouped-controls';
import { TaskIconButton } from '@/features/tasks/task-icon-button';
import { LoginForm } from './login-screen';
import { useAuthColors } from './use-auth-colors';
import type { UseAuthResult } from './use-auth';

const feedbackUrl = 'https://github.com/ChristianKuehnel/my-nc-tasks/issues/new';

export function SettingsScreen({ auth, onBack }: { auth: UseAuthResult; onBack?: () => void }) {
  const colors = useAuthColors();
  const [feedbackFailed, setFeedbackFailed] = useState(false);
  const signingOut = auth.status === 'signing-out';
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.groupBackground }}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {onBack && (
          <TaskIconButton
            icon="back"
            label="Back to lists"
            onPress={onBack}
            disabled={signingOut}
          />
        )}
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
            Settings
          </Text>
          {auth.session ? (
            <Group title="Account">
              <GroupRow
                icon="person-circle-outline"
                label={auth.session.loginName}
                subtitle={auth.session.serverUrl}
              />
              <GroupDivider />
              {signingOut ? (
                <View style={styles.signingOut}>
                  <ActivityIndicator color={colors.tint} />
                  <Text accessibilityLiveRegion="polite" style={{ color: colors.muted }}>
                    Signing out…
                  </Text>
                </View>
              ) : (
                <GroupRow
                  label="Sign Out"
                  tone="destructive"
                  onPress={() =>
                    Alert.alert('Sign out?', 'Task reminders on this iPhone will be removed.', [
                      { text: 'Cancel', style: 'cancel' },
                      { text: 'Sign Out', style: 'destructive', onPress: () => void auth.logout() },
                    ])
                  }
                />
              )}
            </Group>
          ) : (
            <LoginForm
              status={auth.status === 'authenticating' ? 'authenticating' : 'unauthenticated'}
              error={auth.error}
              onLogin={(url) => void auth.login(url)}
              onCancel={auth.cancel}
            />
          )}
          {auth.session && auth.error && (
            <Text accessibilityRole="alert" style={{ color: colors.error }}>
              {auth.error}
            </Text>
          )}
          <Group title="Support">
            <Pressable
              accessibilityRole="link"
              accessibilityLabel="Send feedback on GitHub"
              accessibilityHint="Opens the public issue form in your browser."
              style={({ pressed }) => [styles.feedbackLink, pressed && { opacity: 0.6 }]}
              onPress={() => {
                setFeedbackFailed(false);
                void Linking.openURL(feedbackUrl).catch(() => setFeedbackFailed(true));
              }}
            >
              <GroupRow icon="chatbubble-outline" label="Send feedback on GitHub" disclosure />
            </Pressable>
          </Group>
          {feedbackFailed && (
            <Text accessibilityRole="alert" style={{ color: colors.error }}>
              Could not open GitHub. Try again when connected.
            </Text>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 34, fontWeight: '700' },
  content: { padding: 16, gap: 20 },
  signingOut: {
    minHeight: 44,
    paddingHorizontal: 14,
    gap: 8,
    flexDirection: 'row',
    alignItems: 'center',
  },
  feedbackLink: { minHeight: 44 },
});
