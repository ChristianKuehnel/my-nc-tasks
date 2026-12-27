import { Pressable, StyleSheet } from 'react-native';
import { AppIcon } from '@/components/app-icon';
import { useAuthColors } from '@/features/auth/use-auth-colors';

const icons = {
  back: 'chevron-back',
  confirm: 'checkmark',
  add: 'add',
  refresh: 'refresh',
  settings: 'settings-outline',
  more: 'ellipsis-horizontal',
  sort: 'swap-vertical',
} as const;

export function TaskIconButton({
  icon,
  label,
  onPress,
  disabled = false,
}: {
  icon: keyof typeof icons;
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const colors = useAuthColors();
  const color = disabled ? colors.muted : colors.tint;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
    >
      <AppIcon name={icons[icon]} size={icon === 'add' ? 24 : 21} color={color} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    alignSelf: 'flex-start',
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
  },
  pressed: { opacity: 0.6 },
});
