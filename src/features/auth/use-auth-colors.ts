import { useColorScheme } from 'react-native';

const light = {
  background: '#ffffff',
  surface: '#f8fafc',
  text: '#111827',
  muted: '#475569',
  border: '#64748b',
  error: '#b91c1c',
  warning: '#92400e',
  action: '#2563eb',
  actionText: '#ffffff',
  disabledAction: '#e2e8f0',
  disabledActionText: '#475569',
  groupBackground: '#f2f2f7',
  groupSurface: '#ffffff',
  separator: '#d1d1d6',
  tint: '#005ac4',
};

const dark: typeof light = {
  background: '#0f172a',
  surface: '#1e293b',
  text: '#f8fafc',
  muted: '#cbd5e1',
  border: '#94a3b8',
  error: '#fca5a5',
  warning: '#fcd34d',
  action: '#93c5fd',
  actionText: '#0f172a',
  disabledAction: '#334155',
  disabledActionText: '#cbd5e1',
  groupBackground: '#000000',
  groupSurface: '#1c1c1e',
  separator: '#38383a',
  tint: '#64aaff',
};

export function useAuthColors() {
  return useColorScheme() === 'dark' ? dark : light;
}
