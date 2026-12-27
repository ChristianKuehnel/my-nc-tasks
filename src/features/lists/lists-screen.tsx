import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  PanResponder,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppIcon, type AppIconName } from '@/components/app-icon';
import { Group, GroupDivider, GroupRow, GroupSheet } from '@/components/grouped-controls';

import type { CreateCalendarDeps } from '@/services/caldav/collections';
import type { CalendarShare, SharePrincipal } from '@/services/caldav/sharing';
import type { CalDAVCalendar } from '@/services/caldav/types';
import type { AuthSession } from '@/services/nextcloud/types';
import { useAuthColors } from '@/features/auth/use-auth-colors';
import { smartViews, type SmartView } from '@/features/tasks/smart-views';
import { TaskIconButton } from '@/features/tasks/task-icon-button';
import { useLists, type UseListsResult } from './use-lists';

const smartViewIcons = {
  Today: 'calendar-clear-outline',
  Scheduled: 'time-outline',
  All: 'list-outline',
  Important: 'flag-outline',
} as const satisfies Record<SmartView, AppIconName>;
const smartViewColors: Record<SmartView, string> = {
  Today: '#0064d2',
  Scheduled: '#c52736',
  All: '#535963',
  Important: '#a45200',
};

interface ListsScreenProps {
  session: AuthSession;
  /** Optional dependency overrides (used by tests). */
  options?: CreateCalendarDeps;
  onOpenList?: (calendar: CalDAVCalendar) => void;
  onOpenSmartView?: (view: SmartView) => void;
  onOpenSettings?: () => void;
}

/** Which dialog is open (at most one at a time), or `null`. */
type Dialog =
  | { kind: 'create' }
  | { kind: 'rename'; calendar: CalDAVCalendar }
  | { kind: 'delete'; calendar: CalDAVCalendar }
  | { kind: 'trash' | 'restore'; calendar: CalDAVCalendar }
  | { kind: 'unsubscribe'; calendar: CalDAVCalendar }
  | { kind: 'share'; calendar: CalDAVCalendar }
  | null;

function toCredentials(session: AuthSession) {
  return {
    serverUrl: session.serverUrl,
    loginName: session.loginName,
    appPassword: session.appPassword,
  };
}

/**
 * A short share-state line for an owned list, or `null` when the list has no
 * shares (the share list is loaded lazily when the share dialog opens, so an
 * empty array means "nothing to show yet").
 */
function shareSubtitle(shares: CalendarShare[]): string | null {
  if (shares.length === 0) {
    return null;
  }
  const n = shares.length;
  return `Shared with ${n} ${n === 1 ? 'person' : 'people'}`;
}

/**
 * Task list overview (Phases 1.3 + 1.4): owned and shared VTODO calendars
 * with empty/loading/error states, a create flow (MKCALENDAR), and safe
 * mutations. Owned lists can be renamed and moved to Trash on supported
 * servers, or explicitly deleted where Trash is unavailable. Shared lists
 * can only be unsubscribed, without changing the owner's data.
 */
export function ListsScreen({
  session,
  options,
  onOpenList,
  onOpenSmartView,
  onOpenSettings,
}: ListsScreenProps) {
  const colors = useAuthColors();
  const { fontScale } = useWindowDimensions();
  const lists = useLists(toCredentials(session), options);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [showTrash, setShowTrash] = useState(false);
  const [draftName, setDraftName] = useState('');

  const busy = lists.isCreating || lists.isMutating;
  const screenStyle = [styles.container, { backgroundColor: colors.groupBackground }];
  const mutedText = { color: colors.muted };
  const inputStyle = [styles.input, { color: colors.text, borderColor: colors.border }];
  const closeDialog = () => {
    setDialog(null);
    setDraftName('');
  };

  const openCreate = () => {
    setDraftName('');
    setDialog({ kind: 'create' });
  };
  const openRename = (calendar: CalDAVCalendar) => {
    setDraftName(calendar.displayName);
    setDialog({ kind: 'rename', calendar });
  };
  const openShare = (calendar: CalDAVCalendar) => {
    setDialog({ kind: 'share', calendar });
  };

  if (lists.status !== 'ready') {
    return (
      <SafeAreaView style={screenStyle}>
        <View style={styles.scrollContent}>
          <View style={styles.toolbar}>
            {onOpenSettings && (
              <TaskIconButton icon="settings" label="Settings" onPress={onOpenSettings} />
            )}
          </View>
          <Text style={[styles.title, { color: colors.text }]} accessibilityRole="header">
            Task lists
          </Text>
        </View>
        <View style={styles.center} accessibilityLiveRegion="polite">
          {lists.status === 'loading' ? (
            <>
              <ActivityIndicator size="large" color={colors.tint} />
              <Text style={[styles.loadingText, mutedText]}>Loading your task lists…</Text>
            </>
          ) : (
            <>
              <Text style={[styles.errorText, { color: colors.error }]}>
                {lists.error ?? 'Could not load your task lists.'}
              </Text>
              <Group>
                <GroupRow
                  label="Retry"
                  accessibilityLabel="Retry loading task lists"
                  tone="action"
                  onPress={lists.refresh}
                />
              </Group>
            </>
          )}
        </View>
      </SafeAreaView>
    );
  }

  const hasLists = lists.owned.length > 0 || lists.shared.length > 0;
  const viewingTrash = lists.trashSupported && showTrash;

  return (
    <SafeAreaView style={screenStyle}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        alwaysBounceVertical
        refreshControl={
          <RefreshControl
            refreshing={!!lists.isCached && !lists.error}
            tintColor={colors.tint}
            enabled={!busy}
            onRefresh={() => {
              if (!busy) lists.refresh();
            }}
          />
        }
      >
        <View style={viewingTrash ? styles.trashToolbar : styles.toolbar}>
          {viewingTrash && (
            <TaskIconButton
              icon="back"
              label="Back to task lists"
              disabled={busy}
              onPress={() => setShowTrash(false)}
            />
          )}
          {viewingTrash ? (
            <Text style={[styles.trashTitle, { color: colors.text }]} accessibilityRole="header">
              Deleted lists
            </Text>
          ) : (
            <>
              {onOpenSettings && (
                <TaskIconButton icon="settings" label="Settings" onPress={onOpenSettings} />
              )}
              <TaskIconButton
                icon="add"
                label="Create a new task list"
                onPress={openCreate}
                disabled={busy || lists.isCached}
              />
            </>
          )}
        </View>
        {!viewingTrash && (
          <Text style={[styles.title, { color: colors.text }]} accessibilityRole="header">
            Task lists
          </Text>
        )}

        {lists.reminderCleanupFailed && (
          <Text accessibilityLiveRegion="polite" style={[styles.emptyText, mutedText]}>
            List change saved, but some task reminders may still ring on this iPhone.
          </Text>
        )}
        {lists.isCached && lists.error && (
          <View>
            <Text style={[styles.emptyText, mutedText]}>Offline — showing saved lists.</Text>
            <RowButton
              label="Retry"
              accessibilityLabel="Retry loading task lists"
              disabled={busy}
              onPress={lists.refresh}
            />
          </View>
        )}
        {viewingTrash ? (
          <Group>
            {lists.trashed.length === 0 && (
              <Text style={[styles.emptyText, mutedText]}>No deleted lists.</Text>
            )}
            {lists.trashed.map((calendar, index) => (
              <ListRow
                key={calendar.url}
                name={calendar.displayName}
                divided={index > 0}
                busy={busy || !!lists.isCached}
                onRestore={() => setDialog({ kind: 'restore', calendar })}
              />
            ))}
          </Group>
        ) : (
          <>
            {onOpenSmartView && (
              <View style={styles.smartViews}>
                {smartViews.map((view) => (
                  <Pressable
                    key={view}
                    accessibilityRole="button"
                    accessibilityLabel={`Open ${view} smart view`}
                    accessibilityState={{ disabled: busy }}
                    disabled={busy}
                    onPress={() => onOpenSmartView(view)}
                    style={({ pressed }) => [
                      styles.smartButton,
                      {
                        backgroundColor: colors.groupSurface,
                        flexBasis: fontScale >= 1.6 ? '100%' : '47%',
                      },
                      pressed && styles.pressed,
                    ]}
                  >
                    <View
                      style={[
                        styles.smartGlyph,
                        { backgroundColor: busy ? colors.muted : smartViewColors[view] },
                      ]}
                    >
                      <AppIcon name={smartViewIcons[view]} size={18} color="#fff" />
                    </View>
                    <Text style={[styles.smartLabel, { color: busy ? colors.muted : colors.text }]}>
                      {view}
                    </Text>
                  </Pressable>
                ))}
              </View>
            )}
            {!hasLists && (
              <View style={styles.empty}>
                <Text style={[styles.emptyText, mutedText]}>
                  No task lists yet. Create your first list to get started.
                </Text>
              </View>
            )}

            {lists.owned.length > 0 && (
              <Group title="My lists">
                {lists.owned.map((calendar, index) => (
                  <ListRow
                    key={calendar.url}
                    name={calendar.displayName}
                    divided={index > 0}
                    subtitle={shareSubtitle(lists.getShares(calendar.url))}
                    busy={busy}
                    onRename={!lists.isCached ? () => openRename(calendar) : undefined}
                    onOpen={
                      calendar.canRead && onOpenList
                        ? () =>
                            onOpenList(lists.isCached ? { ...calendar, canWrite: false } : calendar)
                        : undefined
                    }
                    onShare={
                      !lists.isCached && lists.sharingSupported
                        ? () => openShare(calendar)
                        : undefined
                    }
                    onTrash={
                      !lists.isCached && lists.trashSupported && calendar.canWrite
                        ? () => setDialog({ kind: 'trash', calendar })
                        : undefined
                    }
                    onDelete={
                      lists.isCached || lists.trashSupported
                        ? undefined
                        : () => setDialog({ kind: 'delete', calendar })
                    }
                  />
                ))}
              </Group>
            )}

            {lists.shared.length > 0 && (
              <Group title="Shared with me">
                {lists.shared.map((calendar, index) => (
                  <ListRow
                    key={calendar.url}
                    name={calendar.displayName}
                    divided={index > 0}
                    shared
                    subtitle={calendar.canWrite ? 'Shared with you' : 'Shared with you · read-only'}
                    busy={busy}
                    onUnsubscribe={
                      !lists.isCached
                        ? () => setDialog({ kind: 'unsubscribe', calendar })
                        : undefined
                    }
                    onOpen={
                      calendar.canRead && onOpenList
                        ? () =>
                            onOpenList(lists.isCached ? { ...calendar, canWrite: false } : calendar)
                        : undefined
                    }
                  />
                ))}
              </Group>
            )}
            {!lists.isCached && lists.trashSupported && (
              <Group>
                <GroupRow
                  label="Deleted lists"
                  icon="trash-outline"
                  disclosure
                  disabled={busy}
                  onPress={() => {
                    lists.refresh();
                    setShowTrash(true);
                  }}
                />
              </Group>
            )}
          </>
        )}
      </ScrollView>

      {dialog?.kind === 'create' && (
        <DialogShell
          title="New task list"
          error={lists.createError}
          actions={
            <>
              <DialogButton
                label="Cancel"
                accessibilityLabel="Cancel creating a list"
                disabled={lists.isCreating}
                onPress={closeDialog}
              />
              <DialogButton
                label={lists.isCreating ? 'Creating…' : 'Create'}
                accessibilityLabel="Create list"
                disabled={draftName.trim() === '' || lists.isCreating}
                primary
                onPress={() => {
                  void lists.createList(draftName).then((ok) => {
                    if (ok) {
                      closeDialog();
                    }
                  });
                }}
              />
            </>
          }
        >
          <TextInput
            accessibilityLabel="New list name"
            style={inputStyle}
            placeholder="List name"
            placeholderTextColor={colors.muted}
            value={draftName}
            onChangeText={setDraftName}
            autoFocus
            autoCorrect={false}
          />
        </DialogShell>
      )}

      {dialog?.kind === 'rename' && (
        <DialogShell
          title="Rename list"
          error={lists.mutationError}
          actions={
            <>
              <DialogButton
                label="Cancel"
                accessibilityLabel="Cancel renaming a list"
                disabled={lists.isMutating}
                onPress={closeDialog}
              />
              <DialogButton
                label={lists.isMutating ? 'Renaming…' : 'Rename'}
                accessibilityLabel="Confirm rename list"
                disabled={draftName.trim() === '' || lists.isMutating}
                primary
                onPress={() => {
                  void lists.renameList(dialog.calendar.url, draftName).then((ok) => {
                    if (ok) {
                      closeDialog();
                    }
                  });
                }}
              />
            </>
          }
        >
          <TextInput
            accessibilityLabel="New list name"
            style={inputStyle}
            placeholder="List name"
            placeholderTextColor={colors.muted}
            value={draftName}
            onChangeText={setDraftName}
            autoFocus
            autoCorrect={false}
          />
        </DialogShell>
      )}

      {dialog?.kind === 'delete' && (
        <ConfirmDialog
          title="Permanently delete list?"
          message={`“${dialog.calendar.displayName}” and all of its tasks will be permanently deleted. This cannot be undone.`}
          confirmLabel={lists.isMutating ? 'Deleting…' : 'Delete'}
          confirmAccessibilityLabel="Confirm delete list"
          busy={lists.isMutating}
          error={lists.mutationError}
          destructive
          onCancel={closeDialog}
          onConfirm={() => {
            void lists.deleteList(dialog.calendar.url).then((ok) => {
              if (ok) {
                closeDialog();
              }
            });
          }}
        />
      )}

      {(dialog?.kind === 'trash' || dialog?.kind === 'restore') && (
        <ConfirmDialog
          title={dialog.kind === 'trash' ? 'Move list to Trash?' : 'Restore list?'}
          message={
            dialog.kind === 'trash'
              ? `“${dialog.calendar.displayName}” and its tasks will move to Nextcloud Trash. You can restore them until the server removes them.`
              : `“${dialog.calendar.displayName}” and its tasks will return to your active lists.`
          }
          confirmLabel={dialog.kind === 'trash' ? 'Move to Trash' : 'Restore'}
          confirmAccessibilityLabel={
            dialog.kind === 'trash' ? 'Confirm move to Trash' : 'Confirm restore list'
          }
          busy={lists.isMutating}
          error={lists.mutationError}
          destructive={false}
          onCancel={closeDialog}
          onConfirm={() => {
            const mutate = dialog.kind === 'trash' ? lists.trashList : lists.restoreList;
            void mutate(dialog.calendar.url).then((ok) => {
              if (ok) closeDialog();
            });
          }}
        />
      )}

      {dialog?.kind === 'unsubscribe' && (
        <ConfirmDialog
          title="Unsubscribe?"
          message={`“${dialog.calendar.displayName}” will be removed from your account. The owner’s list and its tasks are not affected.`}
          confirmLabel={lists.isMutating ? 'Unsubscribing…' : 'Unsubscribe'}
          confirmAccessibilityLabel="Confirm unsubscribe from list"
          busy={lists.isMutating}
          error={lists.mutationError}
          destructive
          onCancel={closeDialog}
          onConfirm={() => {
            void lists.unsubscribeList(dialog.calendar.url).then((ok) => {
              if (ok) {
                closeDialog();
              }
            });
          }}
        />
      )}

      {dialog?.kind === 'share' && (
        <ShareDialog lists={lists} calendar={dialog.calendar} onClose={closeDialog} />
      )}
    </SafeAreaView>
  );
}

interface ListRowProps {
  name: string;
  subtitle?: string | null;
  shared?: boolean;
  divided: boolean;
  busy: boolean;
  onRename?: () => void;
  onShare?: () => void;
  onDelete?: () => void;
  onTrash?: () => void;
  onRestore?: () => void;
  onUnsubscribe?: () => void;
  onOpen?: () => void;
}

function ListRow({
  name,
  subtitle,
  shared,
  divided,
  busy,
  onRename,
  onShare,
  onDelete,
  onTrash,
  onRestore,
  onUnsubscribe,
  onOpen,
}: ListRowProps) {
  const [showActions, setShowActions] = useState(false);
  const [swiped, setSwiped] = useState(false);
  const actions = [
    { label: 'Rename', accessibilityLabel: `Rename ${name}`, onPress: onRename },
    { label: 'Share', accessibilityLabel: `Share ${name}`, onPress: onShare },
    { label: 'Delete', accessibilityLabel: `Delete ${name}`, onPress: onDelete, destructive: true },
    {
      label: 'Move to Trash',
      accessibilityLabel: `Move ${name} to Trash`,
      onPress: onTrash,
      destructive: true,
    },
    {
      label: 'Unsubscribe',
      accessibilityLabel: `Unsubscribe from ${name}`,
      onPress: onUnsubscribe,
      destructive: true,
    },
  ].filter(({ onPress }) => onPress !== undefined);
  const removal = actions.find(({ destructive }) => destructive);
  const swipe = PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, { dx, dy, moveX }) =>
      !busy &&
      !!removal &&
      Math.abs(dx) > 24 &&
      Math.abs(dx) > 2 * Math.abs(dy) &&
      (dx < 0 || (swiped && moveX - dx > 24)),
    onPanResponderRelease: (_, { dx }) => {
      if (dx < -44) setSwiped(true);
      if (dx > 44) setSwiped(false);
    },
  });

  return (
    <View {...swipe.panHandlers}>
      {divided && <GroupDivider />}
      <View style={styles.row}>
        <GroupRow
          label={name}
          accessibilityLabel={`Open list ${name}`}
          subtitle={subtitle}
          icon={shared ? 'people-outline' : 'list-circle-outline'}
          disclosure={!!onOpen}
          disabled={busy}
          onPress={onOpen}
          style={{ flex: 1 }}
        />
        {!!actions.length && (
          <TaskIconButton
            icon="more"
            label={`Actions for ${name}`}
            disabled={busy}
            onPress={() => {
              setSwiped(false);
              setShowActions(true);
            }}
          />
        )}
        {onRestore && (
          <GroupRow
            label="Restore"
            accessibilityLabel={`Restore ${name}`}
            tone="action"
            disabled={busy}
            onPress={onRestore}
          />
        )}
      </View>
      {swiped && removal && !busy && (
        <GroupRow
          label={removal.label}
          accessibilityLabel={removal.accessibilityLabel}
          tone="destructive"
          icon="trash-outline"
          onPress={() => {
            setSwiped(false);
            removal.onPress?.();
          }}
        />
      )}
      {showActions && !busy && !!actions.length && (
        <GroupSheet title={name} onClose={() => setShowActions(false)}>
          <Group>
            {actions.map((action, index) => (
              <View key={action.label}>
                {index > 0 && <GroupDivider />}
                <GroupRow
                  label={action.label}
                  accessibilityLabel={action.accessibilityLabel}
                  tone={action.destructive ? 'destructive' : undefined}
                  onPress={() => {
                    setShowActions(false);
                    action.onPress?.();
                  }}
                />
              </View>
            ))}
          </Group>
        </GroupSheet>
      )}
    </View>
  );
}

interface RowButtonProps {
  label: string;
  accessibilityLabel: string;
  disabled: boolean;
  destructive?: boolean;
  onPress: () => void;
}

function RowButton({ label, accessibilityLabel, disabled, destructive, onPress }: RowButtonProps) {
  const colors = useAuthColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [
        styles.rowButton,
        { borderColor: destructive && !disabled ? colors.error : colors.border },
        pressed && styles.pressed,
      ]}
      disabled={disabled}
      onPress={onPress}
    >
      <Text
        style={[
          styles.rowButtonText,
          { color: disabled ? colors.muted : destructive ? colors.error : colors.text },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

interface DialogShellProps {
  title: string;
  error?: string | null;
  children: React.ReactNode;
  actions: React.ReactNode;
}

function DialogShell({ title, error, children, actions }: DialogShellProps) {
  const colors = useAuthColors();
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={styles.overlay}
    >
      <View style={[styles.dialog, { backgroundColor: colors.surface }]} accessibilityRole="dialog">
        <Text style={[styles.dialogTitle, { color: colors.text }]} accessibilityRole="header">
          {title}
        </Text>
        {children}
        {error !== undefined && error !== null && (
          <Text style={[styles.mutationError, { color: colors.error }]}>{error}</Text>
        )}
        <View style={styles.dialogActions}>{actions}</View>
      </View>
    </KeyboardAvoidingView>
  );
}

interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel: string;
  confirmAccessibilityLabel: string;
  busy: boolean;
  error?: string | null;
  destructive?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

function ConfirmDialog({
  title,
  message,
  confirmLabel,
  confirmAccessibilityLabel,
  busy,
  error,
  destructive,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const colors = useAuthColors();
  return (
    <DialogShell
      title={title}
      error={error}
      actions={
        <>
          <DialogButton
            label="Cancel"
            accessibilityLabel="Cancel"
            disabled={busy}
            onPress={onCancel}
          />
          <DialogButton
            label={confirmLabel}
            accessibilityLabel={confirmAccessibilityLabel}
            disabled={busy}
            destructive={destructive}
            onPress={onConfirm}
          />
        </>
      }
    >
      <Text style={[styles.dialogBody, { color: colors.text }]}>{message}</Text>
    </DialogShell>
  );
}

interface DialogButtonProps {
  label: string;
  accessibilityLabel: string;
  disabled?: boolean;
  primary?: boolean;
  destructive?: boolean;
  onPress: () => void;
}

function DialogButton({
  label,
  accessibilityLabel,
  disabled,
  primary,
  destructive,
  onPress,
}: DialogButtonProps) {
  const colors = useAuthColors();
  const backgroundColor = destructive ? colors.error : primary ? colors.action : 'transparent';
  const color = destructive ? colors.background : primary ? colors.actionText : colors.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [
        styles.dialogButton,
        { backgroundColor: disabled ? colors.disabledAction : backgroundColor },
        pressed && styles.pressed,
      ]}
      disabled={disabled}
      onPress={onPress}
    >
      <Text
        style={[styles.dialogButtonText, { color: disabled ? colors.disabledActionText : color }]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

interface ShareDialogProps {
  lists: UseListsResult;
  calendar: CalDAVCalendar;
  onClose: () => void;
}

/**
 * Manage sharing for one owned list (Phase 1.5). Loads the current shares,
 * lets the user search for shareable users/groups and add them, change a
 * share's access level, or revoke it. Only rendered when the server advertises
 * the `oc-resource-sharing` capability (the parent gates the entry point).
 */
function ShareDialog({ lists, calendar, onClose }: ShareDialogProps) {
  const colors = useAuthColors();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SharePrincipal[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  const shares = lists.getShares(calendar.url);

  // Load (or reload) this calendar's shares when the dialog opens.
  useEffect(() => {
    void lists.refreshShares(calendar.url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calendar.url]);

  const runSearch = () => {
    const trimmed = query.trim();
    if (trimmed === '' || isSearching) {
      return;
    }
    setIsSearching(true);
    void lists.searchSharePrincipals(trimmed).then((found) => {
      setResults(found);
      setIsSearching(false);
    });
  };

  const addShare = (principal: SharePrincipal) => {
    void lists.shareCalendar(calendar.url, principal.principal, 'read').then((ok) => {
      if (ok) {
        setQuery('');
        setResults([]);
      }
    });
  };

  const toggleAccess = (share: CalendarShare) => {
    const next = share.access === 'read' ? 'read-write' : 'read';
    void lists.updateShareAccess(calendar.url, share.principal, next);
  };

  const removeShare = (share: CalendarShare) => {
    void lists.revokeShare(calendar.url, share.principal);
  };

  return (
    <DialogShell
      title={`Share “${calendar.displayName}”`}
      error={lists.shareError}
      actions={
        <DialogButton label="Done" accessibilityLabel="Close share dialog" onPress={onClose} />
      }
    >
      <View style={styles.shareSection}>
        <Text style={[styles.sectionTitle, { color: colors.muted }]}>
          {shares.length === 0 ? 'Not shared yet' : 'Shared with'}
        </Text>
        {shares.length === 0 ? (
          <Text style={[styles.shareEmpty, { color: colors.muted }]}>
            Add a person or group below to share this list.
          </Text>
        ) : (
          <View style={styles.shareList}>
            {shares.map((share) => (
              <ShareRow
                key={share.principal}
                name={share.displayName ?? 'Unknown'}
                access={share.access}
                busy={lists.isSharing}
                onToggle={() => toggleAccess(share)}
                onRemove={() => removeShare(share)}
              />
            ))}
          </View>
        )}
      </View>

      <View style={styles.shareSearch}>
        <View style={styles.shareSearchInputRow}>
          <TextInput
            accessibilityLabel="Search people or groups to share with"
            style={[styles.shareSearchInput, { color: colors.text, borderColor: colors.border }]}
            placeholder="Search people or groups"
            placeholderTextColor={colors.muted}
            value={query}
            onChangeText={setQuery}
            autoCorrect={false}
            returnKeyType="search"
            onSubmitEditing={runSearch}
          />
          <RowButton
            label="Search"
            accessibilityLabel="Search people or groups"
            disabled={query.trim() === '' || isSearching || lists.isSharing}
            onPress={runSearch}
          />
        </View>

        {isSearching && (
          <View style={styles.shareSearchStatus} accessibilityLiveRegion="polite">
            <ActivityIndicator size="small" color={colors.action} />
          </View>
        )}

        {!isSearching && results.length > 0 && (
          <View style={styles.shareResults}>
            {results.map((principal) => (
              <SearchResultRow
                key={principal.principal}
                name={principal.displayName}
                kind={principal.kind}
                busy={lists.isSharing}
                onAdd={() => addShare(principal)}
              />
            ))}
          </View>
        )}
      </View>
    </DialogShell>
  );
}

interface ShareRowProps {
  name: string;
  access: 'read' | 'read-write';
  busy: boolean;
  onToggle: () => void;
  onRemove: () => void;
}

function ShareRow({ name, access, busy, onToggle, onRemove }: ShareRowProps) {
  const colors = useAuthColors();
  const label = access === 'read' ? 'Read-only' : 'Read-write';
  return (
    <View style={styles.shareRow} accessibilityRole="listitem" accessibilityLabel={name}>
      <Text style={[styles.shareRowName, { color: colors.text }]}>{name}</Text>
      <View style={styles.shareRowActions}>
        <RowButton
          label={label}
          accessibilityLabel={`Toggle access for ${name}, currently ${label}`}
          disabled={busy}
          onPress={onToggle}
        />
        <RowButton
          label="Remove"
          accessibilityLabel={`Remove ${name}`}
          destructive
          disabled={busy}
          onPress={onRemove}
        />
      </View>
    </View>
  );
}

interface SearchResultRowProps {
  name: string;
  kind: 'user' | 'group' | 'room' | 'resource' | 'other';
  busy: boolean;
  onAdd: () => void;
}

function SearchResultRow({ name, kind, busy, onAdd }: SearchResultRowProps) {
  const colors = useAuthColors();
  return (
    <View style={styles.shareRow} accessibilityRole="listitem" accessibilityLabel={name}>
      <Text style={[styles.shareRowName, { color: colors.text }]}>
        {name}
        {kind !== 'other' ? ` (${kind})` : ''}
      </Text>
      <View style={styles.shareRowActions}>
        <RowButton label="Add" accessibilityLabel={`Add ${name}`} disabled={busy} onPress={onAdd} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    padding: 24,
  },
  loadingText: {
    fontSize: 15,
  },
  title: {
    fontSize: 34,
    fontWeight: '700',
  },
  errorText: {
    fontSize: 15,
    textAlign: 'center',
  },
  scrollContent: {
    padding: 20,
    gap: 16,
  },
  toolbar: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginBottom: -12,
    minHeight: 44,
  },
  trashToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  trashTitle: { flex: 1, fontSize: 26, fontWeight: '700' },
  smartViews: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  smartButton: {
    flexGrow: 1,
    minHeight: 74,
    gap: 8,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  smartGlyph: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  smartLabel: {
    flexShrink: 1,
    fontWeight: '600',
    fontSize: 17,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  empty: {
    paddingVertical: 32,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 15,
    textAlign: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  rowButton: {
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  rowButtonText: {
    fontSize: 13,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.7,
  },
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0, 0, 0, 0.4)',
    justifyContent: 'center',
    padding: 24,
  },
  dialog: {
    borderRadius: 16,
    padding: 20,
    gap: 12,
  },
  dialogTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  dialogBody: {
    fontSize: 15,
    lineHeight: 21,
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
  },
  mutationError: {
    fontSize: 14,
  },
  dialogActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
  },
  dialogButton: {
    borderRadius: 10,
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  dialogButtonText: {
    fontSize: 15,
    fontWeight: '600',
  },
  shareSection: {
    gap: 8,
  },
  shareEmpty: {
    fontSize: 14,
  },
  shareList: {
    gap: 8,
  },
  shareRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  shareRowName: {
    flex: 1,
    fontSize: 15,
    fontWeight: '600',
  },
  shareRowActions: {
    flexDirection: 'row',
    gap: 8,
  },
  shareSearch: {
    gap: 8,
  },
  shareSearchInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  shareSearchInput: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },
  shareSearchStatus: {
    alignItems: 'center',
    paddingVertical: 8,
  },
  shareResults: {
    gap: 8,
  },
});
