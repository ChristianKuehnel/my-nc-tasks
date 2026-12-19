import Ionicons from '@expo/vector-icons/Ionicons';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { Pressable, StyleSheet } from 'react-native';
import { useAuthColors } from '@/features/auth/use-auth-colors';

const actionIcons = {
  rename: 'pencil-outline',
  share: 'share-variant-outline',
  trash: 'trash-can-outline',
  unsubscribe: 'link-off',
} as const;
const navigationIcons = { back: 'chevron-back', confirm: 'checkmark' } as const;

export function TaskIconButton({
  icon,
  label,
  onPress,
  disabled = false,
}: {
  icon: keyof typeof actionIcons | keyof typeof navigationIcons;
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const colors = useAuthColors();
  const isNavigation = icon === 'back' || icon === 'confirm';
  const color = disabled ? colors.muted : isNavigation ? colors.action : colors.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
    >
      {isNavigation ? (
        <Ionicons name={navigationIcons[icon]} size={26} color={color} accessible={false} />
      ) : (
        <MaterialCommunityIcons
          name={actionIcons[icon]}
          size={22}
          color={color}
          accessible={false}
        />
      )}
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
