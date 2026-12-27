import { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';
import { Group, GroupDivider, GroupRow } from '@/components/grouped-controls';
import { useAuthColors } from './use-auth-colors';

export function LoginForm({
  status,
  error,
  onLogin,
  onCancel,
}: {
  status: 'unauthenticated' | 'authenticating';
  error: string | null;
  onLogin: (serverUrlInput: string) => void;
  onCancel: () => void;
}) {
  const [serverInput, setServerInput] = useState('');
  const colors = useAuthColors();
  const canContinue = serverInput.trim().length > 0;
  const submit = () => {
    if (canContinue) onLogin(serverInput);
  };

  return (
    <View style={{ gap: 8 }}>
      <Group title="Connect to Nextcloud">
        {status === 'authenticating' ? (
          <>
            <View style={styles.waiting} accessibilityLiveRegion="polite">
              <ActivityIndicator color={colors.tint} />
              <Text style={{ color: colors.text, flex: 1 }}>Waiting for the login to finish…</Text>
            </View>
            <GroupDivider />
            <GroupRow
              label="Cancel"
              accessibilityLabel="Cancel login"
              tone="action"
              onPress={onCancel}
            />
          </>
        ) : (
          <>
            <View style={styles.field}>
              <Text style={{ color: colors.text, fontSize: 17 }}>Server</Text>
              <TextInput
                accessibilityLabel="Server URL"
                style={[styles.input, { color: colors.text }]}
                placeholder="https://cloud.example.com"
                placeholderTextColor={colors.muted}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                value={serverInput}
                onChangeText={setServerInput}
                returnKeyType="go"
                onSubmitEditing={submit}
              />
            </View>
            <GroupDivider />
            <GroupRow
              label="Continue"
              accessibilityLabel="Continue to login"
              tone="action"
              disabled={!canContinue}
              onPress={submit}
              disclosure
            />
          </>
        )}
      </Group>
      <Text style={[styles.footer, { color: colors.muted }]}>
        {status === 'authenticating'
          ? 'Finish signing in in your browser, then return to the app.'
          : 'Enter your Nextcloud server address. You’ll sign in and complete any two-factor authentication in your browser.'}
      </Text>
      {error && (
        <Text accessibilityRole="alert" style={[styles.footer, { color: colors.error }]}>
          {error}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { paddingHorizontal: 14, paddingTop: 10 },
  input: { minHeight: 44, fontSize: 17, paddingVertical: 8 },
  waiting: { minHeight: 44, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 10 },
  footer: { paddingHorizontal: 14, fontSize: 13 },
});
