import Ionicons from '@expo/vector-icons/Ionicons';
import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import { Platform } from 'react-native';
import type { ComponentProps } from 'react';

const symbols = {
  add: 'plus',
  'notifications-outline': 'bell',
  'calendar-clear-outline': 'calendar',
  'calendar-outline': 'calendar',
  'chatbubble-outline': 'bubble',
  checkmark: 'checkmark',
  'checkmark-circle-outline': 'checkmark.circle',
  'chevron-back': 'chevron.backward',
  'chevron-down': 'chevron.down',
  'chevron-forward': 'chevron.forward',
  'chevron-up': 'chevron.up',
  'ellipse-outline': 'circle',
  'ellipsis-horizontal': 'ellipsis',
  'flag-outline': 'flag',
  'git-branch-outline': 'arrow.turn.down.right',
  'list-circle-outline': 'list.bullet.circle',
  'list-outline': 'list.bullet',
  'people-outline': 'person.2',
  'person-circle-outline': 'person.crop.circle',
  refresh: 'arrow.clockwise',
  'repeat-outline': 'repeat',
  'settings-outline': 'gearshape',
  'swap-vertical': 'arrow.up.arrow.down',
  'time-outline': 'calendar.badge.clock',
  'trash-outline': 'trash',
} as const satisfies Partial<
  Record<ComponentProps<typeof Ionicons>['name'], SymbolViewProps['name']>
>;

export type AppIconName = keyof typeof symbols;

export function AppIcon({ name, color, size }: { name: AppIconName; color: string; size: number }) {
  const fallback = <Ionicons name={name} color={color} size={size} accessible={false} />;
  return Platform.OS === 'ios' ? (
    <SymbolView
      name={symbols[name]}
      tintColor={color}
      size={size}
      accessible={false}
      fallback={fallback}
    />
  ) : (
    fallback
  );
}
