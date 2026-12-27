import { createContext, useContext, useState, type ReactNode } from 'react';
import type { CalDAVCalendar, DavTask } from '@/services/caldav';
import type { AuthSession } from '@/services/nextcloud/types';

type Account = Pick<AuthSession, 'serverUrl' | 'loginName'>;

interface TaskNavigation {
  calendar: CalDAVCalendar | null;
  task: DavTask | null;
  revision: number;
  selectCalendar: (calendar: CalDAVCalendar, account: Account) => void;
  selectTask: (task: DavTask) => void;
  invalidateTasks: () => void;
}

const Context = createContext<(TaskNavigation & { account: Account | null }) | null>(null);

const emptySelection = { calendar: null, account: null, task: null, revision: 0 };

/** Keep DAV data out of route params and deep links. */
export function TaskNavigationProvider({
  children,
  signedIn = true,
}: {
  children: ReactNode;
  signedIn?: boolean;
}) {
  const [selection, setSelection] = useState<
    Pick<TaskNavigation, 'calendar' | 'task' | 'revision'> & {
      account: Account | null;
      signedIn: boolean;
    }
  >({ ...emptySelection, signedIn });
  if (selection.signedIn !== signedIn) {
    setSelection({ ...emptySelection, signedIn });
  }
  return (
    <Context.Provider
      value={{
        ...selection,
        selectCalendar: (value, { serverUrl, loginName }) => {
          setSelection((previous) => ({
            ...previous,
            account: { serverUrl, loginName },
            task: null,
            calendar: value,
          }));
        },
        selectTask: (task) => setSelection((previous) => ({ ...previous, task })),
        invalidateTasks: () =>
          setSelection((previous) => ({ ...previous, revision: previous.revision + 1 })),
      }}
    >
      {children}
    </Context.Provider>
  );
}

export function useTaskNavigation(account: Account | null) {
  const navigation = useContext(Context);
  if (!navigation || !account) return null;
  const matches =
    navigation.account?.serverUrl === account.serverUrl &&
    navigation.account.loginName === account.loginName;
  return matches ? navigation : { ...navigation, calendar: null, task: null };
}
