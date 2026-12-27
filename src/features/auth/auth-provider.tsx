import { createContext, useContext, type ReactNode } from 'react';
import { useAuth, type UseAuthResult } from './use-auth';

const AuthContext = createContext<UseAuthResult | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  return <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>;
}

export function useSession() {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('useSession requires AuthProvider');
  return auth;
}
