import type { ReactNode } from 'react';
import {
  Modal,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import { AppIcon, type AppIconName } from './app-icon';

export function Group({ children, title }: { children: ReactNode; title?: string }) {
  const colors = useAuthColors();
  return (
    <View style={styles.group}>
      {title && (
        <Text accessibilityRole="header" style={[styles.sectionTitle, { color: colors.muted }]}>
          {title}
        </Text>
      )}
      <View style={[styles.surface, { backgroundColor: colors.groupSurface }]}>{children}</View>
    </View>
  );
}

export function GroupDivider() {
  const colors = useAuthColors();
  return <View style={[styles.divider, { backgroundColor: colors.separator }]} />;
}

export function GroupRow({
  label,
  accessibilityLabel,
  icon,
  value,
  subtitle,
  trailing,
  disclosure,
  selected,
  expanded,
  disabled,
  tone,
  onPress,
  style,
}: {
  label: string;
  accessibilityLabel?: string;
  icon?: AppIconName;
  value?: string;
  subtitle?: string | null;
  trailing?: ReactNode;
  disclosure?: boolean;
  selected?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  tone?: 'action' | 'destructive';
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useAuthColors();
  const accent = disabled ? colors.muted : colors.tint;
  const textColor = disabled
    ? colors.muted
    : tone === 'destructive'
      ? colors.error
      : tone === 'action'
        ? accent
        : colors.text;
  const content = (
    <>
      {icon && <AppIcon name={icon} size={21} color={accent} />}
      <View style={styles.label}>
        <Text style={{ color: textColor, fontSize: 17 }}>{label}</Text>
        {!!subtitle && <Text style={{ color: colors.muted, fontSize: 13 }}>{subtitle}</Text>}
      </View>
      {value !== undefined && <Text style={[styles.value, { color: colors.muted }]}>{value}</Text>}
      {trailing}
      {selected && <AppIcon name="checkmark" size={20} color={accent} />}
      {disclosure && (
        <AppIcon
          name={
            expanded === undefined ? 'chevron-forward' : expanded ? 'chevron-up' : 'chevron-down'
          }
          size={16}
          color={colors.muted}
        />
      )}
    </>
  );
  return onPress ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityValue={value === undefined ? undefined : { text: value }}
      accessibilityHint={subtitle || undefined}
      accessibilityState={{ disabled, selected, expanded }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.row, style, pressed && { backgroundColor: colors.separator }]}
    >
      {content}
    </Pressable>
  ) : (
    <View style={[styles.row, style]}>{content}</View>
  );
}

export function GroupSheet({
  title,
  children,
  onClose,
  closeLabel = 'Done',
  closeDisabled = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  closeLabel?: string;
  closeDisabled?: boolean;
}) {
  const colors = useAuthColors();
  return (
    <Modal
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => {
        if (!closeDisabled) onClose();
      }}
    >
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.groupBackground }}>
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={styles.sheetHeader}>
            <Text accessibilityRole="header" style={[styles.sheetTitle, { color: colors.text }]}>
              {title}
            </Text>
            <Pressable
              accessibilityRole="button"
              disabled={closeDisabled}
              onPress={onClose}
              style={styles.sheetDone}
            >
              <Text
                style={{
                  color: closeDisabled ? colors.muted : colors.tint,
                  fontSize: 17,
                  fontWeight: '600',
                }}
              >
                {closeLabel}
              </Text>
            </Pressable>
          </View>
          <ScrollView
            contentContainerStyle={styles.sheetContent}
            keyboardShouldPersistTaps="handled"
          >
            {children}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  group: { gap: 6 },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '600',
    textTransform: 'uppercase',
    paddingHorizontal: 14,
  },
  surface: { borderRadius: 12, overflow: 'hidden' },
  divider: { height: StyleSheet.hairlineWidth, marginStart: 14 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    gap: 10,
    paddingVertical: 9,
    paddingHorizontal: 14,
  },
  label: { flex: 1, gap: 2 },
  value: { flexShrink: 1, maxWidth: '50%', textAlign: 'right', fontSize: 16 },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 4,
    gap: 12,
  },
  sheetTitle: { flex: 1, fontSize: 20, fontWeight: '600' },
  sheetDone: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center' },
  sheetContent: { padding: 16, gap: 16 },
});
