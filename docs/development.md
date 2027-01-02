# Development guide

How to set up, run, test, and ship `my-nc-tasks` from a Linux machine.
The workflow works for human developers and coding agents alike.

## Requirements

- **Linux or macOS** (Linux is the primary development platform).
- **Node.js 22.23.5** (pinned in `.node-version`). Expo SDK 58 accepts
  > = 22.13 on the 22.x line, >= 24.3 on the 24.x line, or >= 26; the pin is
  > the latest 22.x LTS and is also required by some tooling (lint-staged 17
  > needs >= 22.22.1). CI always installs the pinned version; a local
  > mismatch produces a non-fatal warning. Install via your distribution,
  > [nvm](https://github.com/nvm-sh/nvm), or [mise](https://mise.jdx.dev).
- **No global npm packages required.** pnpm is pinned in `package.json`
  (`packageManager: pnpm@12.21.0`) and activated through **Corepack**
  (shipped with Node) or **mise** (see `.mise.toml`).

> **Corepack version note:** pnpm 12 uses a native-binary layout that requires
> **Corepack >= 0.36**. The Corepack bundled with Node 22.x (0.34) cannot
> start pnpm 12. If `pnpm -v` fails with a "Cannot find module
> .../pnpm.cjs" error, install a newer Corepack at user level (no root needed):
>
> ```sh
> npm install -g --prefix "$HOME/.local" corepack@0.36.0
> ```
>
> (CI does the same upgrade step explicitly.)

Enable Corepack once (pick the directory that is on your PATH and writable):

```sh
corepack enable                              # system Node install
corepack enable --install-directory ~/.local/bin   # user-level (no root)
```

## First-time setup

```sh
./scripts/setup.sh
```

What it does:

1. Validates OS/architecture and the Node.js version (warns when it differs
   from the pin; fails when unsupported).
2. Activates pnpm via Corepack when missing.
3. Installs dependencies from the committed lockfile
   (`pnpm install --frozen-lockfile`).
4. Verifies the Expo CLI and prints next steps.

Verify the environment afterwards:

```sh
./scripts/doctor.sh
```

`doctor.sh` reports Node/pnpm pins, lockfile integrity, Expo project state,
network reachability, and optional tooling (GitHub CLI, EAS). It exits
non-zero when a required check fails.

## Running the app

### On a physical iPhone (Expo Go)

1. Install **Expo Go** from the Apple App Store. It must be version **58.x**
   (the store build 58.0.5, released 2026-10-22, supports Expo SDK 58; older
   Expo Go builds will refuse to open the project).
2. Start the dev server on the Linux machine:

   ```sh
   ./scripts/dev.sh            # LAN mode: iPhone on the same network
   ```

   If the iPhone is on a different network (or behind restrictive NAT),
   use tunneling:

   ```sh
   ./scripts/dev.sh --tunnel
   ```

3. The terminal prints a QR code and URLs. Scan the QR code with the iPhone
   camera (or open the printed URL in Expo Go via "Load > Enter URL").
4. The app loads. **Fast Refresh** works by pressing `r` in the terminal or
   double-tapping `R` in the Expo Go window; live code reloading applies
   edits without a full restart.

### Phase 0.5 gate: verifying the Hello World app

**Gate passed on 2026-11-20** — the user verified the Hello World app on a
physical iPhone via Expo Go (greeting visible, counter increments, Fast
Refresh works). The steps below are kept for the record and for future
fresh-install sanity checks.

The Phase 0.5 screen is the Hello World screen (issue #4): a greeting plus
one button with a press counter. On a physical iPhone, verify that:

1. The screen shows **"Hello from my-nc-tasks"** and "Not pressed yet".
2. Tapping **"Tap to increment"** increments the counter
   ("Pressed 1 time", "Pressed 2 times", ...).
3. Fast Refresh works: while the dev server runs, edit
   `src/app/index.tsx` (e.g. change the greeting text), save, and press `r`
   in the terminal (or double-tap `R` in Expo Go) — the screen updates
   without a reinstall or a full restart.

> **Gate note (Phase 0.5):** this human verification on a physical iPhone is
> mandatory. An automated test is not a substitute.

### Settings and first launch (#133)

On a physical iPhone in Expo Go, set **Settings → Display & Brightness**
to Dark. Open the app signed out. The app should open its **Settings** screen
for Nextcloud setup. Check that the heading, server label,
placeholder, typed URL, validation error, and Continue button are readable.
Start sign-in and check the waiting text and Cancel button. Complete sign-in
and confirm the app opens **Task lists** directly, including after relaunch.
Open Settings with the gear and check the account details, feedback link,
and **Sign Out** confirmation. Back should return to Task lists; a confirmed
sign-out should return to the setup form with no way to navigate back to
signed-in screens. Switch to Light and verify that appearance updates
without restarting.

### Phase 1.3: verifying task-list navigation

In Expo Go, sign in on the dedicated test account. **Task lists** should
open even if discovery is still loading, finds no lists, or reports an
error. The Settings gear should work in each state.
Once the lists load, create a uniquely named test list and confirm it
appears without leaving the screen.
Tap an active list name to open its tasks (Phase 2.6).
In **Task lists**, use the header plus to open **New task list**. Verify
the four Smart view tiles each open their named destination, including
with larger iOS text size. Pull down to refresh the overview. Open
**Deleted lists** and go back using the chevron beside its title.
Switch iOS between Light and Dark while **Task lists** is open. Check that
the list overview, Smart views, and **Deleted lists** follow the device
appearance and that text and row actions are readable. Open **Rename**
and **Share** from a list’s ellipsis and check the dialogs and input fields
in Dark Mode.

### Phase 2.6: task screen on iPhone

In Expo Go on a dedicated test account, open a disposable task list.
The header groups the back chevron, list title, and refresh icon.

1. Type a task title in the **New task** field and tap the plus icon or
   **Done** on the keyboard. In a saved writable list, repeat in airplane
   mode and verify the task appears once after reconnecting. Open a task and
   edit the title and notes, select a priority from its sheet, and turn on
   **Due** to reveal the native picker. Tap the checkmark to save, then confirm
   the values match Nextcloud Tasks after refreshing. In a read-only task
   the editor header only offers the back chevron. Turn on Start and Due
   for an editable task and try saving with Due before Start; the schedule
   should show an error without sending the edit.
2. Tap the circle to complete the task. Verify that the circle is checked
   and the task moves below the **Completed** separator with its title
   struck through when shown. Completed tasks start hidden. Tap the
   down chevron to show them or the up chevron to hide them;
   open tasks should stay visible above it. Tap the task's circle again
   to reopen it and confirm it moves back above the separator.
   Swipe left or tap **⋯** to reveal Delete, then confirm deletion.
3. Give a different task a start date, reopen it, and add or remove a
   simple repeat rule. Check that a task with an advanced rule is readable
   but not editable.
4. Open a read-only share and check that mutation controls are absent.
   Check that the task screen stays readable in Light and Dark mode.
5. In a task editor, swipe right from the iPhone's left edge. Confirm the
   gesture returns to the current list's tasks. Swipe again to return to
   the list overview. The overview is the root screen.
6. With large Dynamic Type and VoiceOver, check that the toolbar buttons,
   date toggles, settings links, and selected options in sheets are labeled
   and usable. Check that long task and list names wrap without hiding controls.

### Subtasks on iPhone (#97)

In a disposable writable list, create two tasks, open one, and choose
the other under **Parent task**. Verify that the list indents the child,
the chevron toggles its visibility, and completing the parent leaves
the child open. Verify the parent has no Delete action with a child
attached. In the child editor choose **No parent** and confirm the task
returns to the top level. Compare the relationship in Nextcloud Tasks.
Hierarchy changes are online only.

To create a subtask directly (#100), open a writable non-recurring
parent, choose **Add subtask**, enter a title, and tap **Save subtask**.
Verify that it appears under the parent in the app and in Nextcloud
Tasks without using the parent picker.

For row shortcuts (#102), swipe right on a top-level task that has a
task above it in the same section. Verify nothing moves until you tap
**Indent**, then use **Outdent** to move it back. Try the same actions
via **⋯**, check that swiping left reveals **Delete** where allowed,
and verify the iPhone's left-edge back gesture still works.
With two subtasks under one parent (#104), swipe right on the second
subtask. Both **Indent** and **Outdent** should appear. Tap **Indent**:
it should become a child of the first subtask.

For cross-list moves (#159), open a disposable non-recurring task with no
links in an owned writable list while online. In its editor tap
**Move to another list**, choose a different writable list, and confirm.
The source should refresh without the task; the destination should
contain it once with its original fields. Try the same with a pending
iPhone reminder (#163). Reopen the task in its destination and check
that the same scheduled time is shown. Let it fire to verify that the
original title appears once.
For a repeating task (#164), move the entire series the same way. In the
destination, check that its repeat rule still matches the source; if the
series has an exception, verify the exception still belongs to it.
For offline moves (#166), load the list overview and two writable test
lists online, then enable airplane mode and refresh the source. Open its
test task and confirm a move. The source row should disappear immediately,
and the task should appear in the destination preview. Reconnect and verify
Nextcloud has the task only in the destination. If the task is changed in
Nextcloud before reconnecting, the app should show a conflict without
moving it.

For group moves (#165), create a disposable parent, child, and grandchild
in the same list. From the parent's editor, choose **Move to another list**.
Confirm the prompt that includes the subtasks, then verify the tree is
preserved in the destination. The SQLite/replay tests simulate a process
restart after a successful MOVE response goes missing, and a collision
that pauses a partly completed group before retry. Manual interruption is
not necessary to reproduce those failure cases.

For a task with no start date (#168), open **Repeat** while online and select
a frequency. Check that **Repeat start** shows today's date and can be changed.
Save, then reopen the task and check both the saved start and
the repeat rule. Closing the options without saving should leave the task
undated.

### Phase 2.7: smart views on iPhone

From **Task lists**, open Today, Scheduled, All, and Important. Using two
disposable lists, check that an overdue task appears in Today, a future
dated task appears in Scheduled, a task with priority 1 appears in
Important, and completed tasks appear last in All. Open **Sort tasks** and try each option,
and open a task to confirm its original list and permissions are retained.

### Phase 1.4: verifying rename, delete, and unsubscribe

In Expo Go, sign in on the dedicated test account. Tap the ellipsis on a
list row to open its actions. Swiping left exposes a removal shortcut where
one is available; verify the swipe alone makes no change.

**Rename (owned list):**

1. Tap **Rename** on an owned list — a dialog opens prefilled with the
   current name.
2. Change the name and tap **Rename** — the list disappears briefly
   (re-discovery) and reappears with the new name.
3. Clear the name to whitespace — the **Rename** button is disabled.

**Delete (owned list):**

1. Tap **Delete** on an owned list — a confirmation dialog opens
   warning that the list and all its tasks will be permanently deleted.
2. Tap **Cancel** — no delete occurs; the list is still present.
3. Tap **Delete** again, then **Delete** in the dialog — the list
   disappears from the screen (re-discovery confirms removal).
4. Verify on the test account (Web UI) that the list is gone.

**Unsubscribe (shared list):**

1. Have a list shared with the test account from another account.
2. Tap **Unsubscribe** — a confirmation dialog opens explaining that
   only the share is removed, not the owner’s data.
3. Tap **Unsubscribe** — the shared list disappears from the
   “Shared with me” section.
4. Verify on the owner’s account that the list and its tasks are
   untouched.

**Permission awareness:**

- Owned lists offer **Rename** and **Move to Trash** (or **Delete** when
  Trash is unavailable); **Unsubscribe** is not offered.
- Shared lists offer only **Unsubscribe**; **Rename** and **Delete** are
  not offered (the app never attempts to delete a shared owner’s data).

**Error surfacing:**

- With the network disconnected, attempt any mutation — the dialog
  stays open and shows a network error message; the list state is
  unchanged.

### Phase 1.5: verifying list sharing

List sharing is **capability-gated**: the **Share** action only appears when
the server advertises the `oc-resource-sharing` CalDAV extension in the
`DAV:` response header. Verify the gate first:

- **Capability detection:** sign in against a server that _does not_ support
  the sharing extension — the **Share** button must be absent on owned lists.
  Against a server that does (e.g. the NC 35 test server), the **Share**
  button appears on owned lists only.

In Expo Go, with a sharing-capable server:

**View + share:**

1. Tap **Share** on an owned list — the dialog opens and loads the current
   share list from the server.
2. Search for a user or group — matching sharees appear with a type label
   (e.g. “(group)”). Tap **Add** on one — the share is created and the
   share list refreshes to show the new sharee.
3. A “Shared with N people” line appears under the list row.

**Change access + remove:**

1. In the dialog, tap a sharee’s **Read-only** / **Read-write** button — the
   access level toggles and the list refreshes.
2. Tap **Remove** on a sharee — the share is revoked and the list refreshes.

**Real-server note (single-account limitation):** sharing a calendar with the
_own_ account is a silent server no-op, so a single-account test cannot show
a visible share created by the app itself. To verify end-to-end, create the
share from the Web UI (or a second account) and confirm it appears in the
app; then toggle/remove it from the app and confirm the server-side change.

**Error surfacing:**

- A `403` (refused) or `501` (unsupported) from the sharing endpoint keeps
  the dialog open, shows a share error message, and leaves the previous share
  list unchanged.

### On the simulator (macOS only)

Not part of the standard workflow (Linux-only development is the goal), but
`pnpm ios` / `pnpm android` work where the platform toolchain exists.

## Quality gate

Run before pushing (CI enforces the same):

```sh
pnpm format          # auto-format (Prettier)
pnpm format:check    # fail on unformatted changes (CI)
pnpm lint            # ESLint (Expo recommended config)
pnpm typecheck       # TypeScript strict
pnpm test            # unit/component tests (Jest + jest-expo)
pnpm test:coverage   # tests + coverage report
pnpm check           # the whole gate in one command
./scripts/test.sh    # same gate via script
```

A noninteractive equivalent of the pre-commit hook (for agents and CI):
run `pnpm format && pnpm check` before committing/pushing.

### Phase 1.7: verifying list trash and restore

On a dedicated Nextcloud account with calendar trash enabled, create a
disposable task list and add a task using Nextcloud Tasks. In Expo Go, choose
**Move to Trash** from the list’s ellipsis and confirm the list
disappears from the active view.
At the bottom of the list overview, open **Deleted lists** (trash-can icon),
restore the list, and confirm that both the list and its
task return. Shared lists should still offer only **Unsubscribe** in
their action menu. Tap it and verify the confirmation appears before
the shared list is removed.

On a server without positive calendar trash retention, **Deleted lists** and
**Move to Trash** are not offered. **Delete** is a separate action with
an irreversible confirmation. Failed trash and restore requests are not
retried as permanent deletes.

## Live CalDAV checks

Use a dedicated HTTPS Nextcloud test account. Keep `NC_TEST_URL`,
`NC_TEST_USER`, and `NC_TEST_PASSWORD` (an app password) in a local,
gitignored `.env.nc-test`. Do not print or commit the values.

```sh
(
  set -a
  . ./.env.nc-test
  set +a
  NC_TEST_CREATE=0 pnpm exec jest tests/integration --runInBand
)
```

This checks discovery without writing data; the suite skips without
credentials. Set `NC_TEST_TASK_DOWNLOADS=1` and keep `NC_TEST_CREATE=0` to
also check batched task downloads. The dedicated account needs a readable
task list containing at least one task. The check compares a REPORT body
to GET without printing task contents and reports only aggregate counts.
For incremental refresh (#176), tests cover unchanged tokens, updates,
deletions, invalid-token recovery, a truncated response and an ETag race.
The Nextcloud 35 test verifies one REPORT for an unchanged task-only
list, a changed-resource multiget after an edit, inventory confirmation
of a removal, and a rebuild that matches the full list after rejecting
a token. A task moved out and back must remain in the result even when
Nextcloud reports a deletion.
If an iPhone refresh rejects a task URL, copy only the bracketed
`DAV-…` code shown in the error. It identifies the request phase and the
failed URL check without disclosing the actual DAV href. Do not share raw
request URLs, credentials, or task contents.
Only on a dedicated test account, change `NC_TEST_CREATE`
to `1` to also run a full mutation round-trip: create a list named
`CalDAV check Ü & …`, rename it, and delete it with the
`X-NC-CalDAV-No-Trashbin: 1` header (a real permanent delete, not a
trashbin move). On success the list is gone; verify on the test account
that no leftover list remains.

To also check the trash discovery regression without writing any data, set
`NC_TEST_READ_ONLY_SHARE_SLUG` and `NC_TEST_TRASHED_LIST_SLUG` in
`.env.nc-test`. Use the last path segment (decoded, no surrounding slashes)
of each collection in the test account's calendar home. The first must be an
active VTODO collection shared to that account with read-only access; the
second must be a disposable owned task list already moved to the server's
trash, not permanently deleted. The test checks the deletion marker directly
before verifying that discovery excludes the trashed list and keeps the share.
Set only `NC_TEST_TRASHED_LIST_SLUG` to verify that an owned list is
discoverable in Trash but not in active lists, without needing a share fixture.

### Phase 1 compatibility and verification

| Server / client               | Verified                                                                                                                                                                                                                                                             | Not confirmed by this check                                                                  |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Nextcloud 35.0.3 / CalDAV     | Principal and home discovery; active read-only share; trashed list exclusion; unsubscribe preserved the owned list and removed recipient access; unsharing removed the incoming list                                                                                 | Other server versions, group sharing, and independent server read-back of permission toggles |
| Physical iPhone / my-nc-tasks | User confirmed MFA sign-in and session persistence; owned-list create, rename, and delete; adding a user share and toggling read-only → read-write → read-only. The trashed list disappeared with [PR #30](https://github.com/ChristianKuehnel/my-nc-tasks/pull/30). | Group sharing and behavior on servers without the sharing extension                          |
| Nextcloud web                 | User confirmed the fresh read-only share appeared both in the Nextcloud web UI and in my-nc-tasks. The trashed test collection was not visible as an active list.                                                                                                    | Which web view showed the share (Tasks or Calendar)                                          |
| iOS Reminders                 | The trashed test collection was not visible as an active list.                                                                                                                                                                                                       | Visibility of an active share                                                                |

### Phase 3.2: cached reads on iPhone

In Expo Go, load the list overview and open a disposable list containing a
task while online. Return to the list overview, enable airplane mode, and
open the same list without closing Expo Go. The saved lists and tasks
should remain readable, with write actions disabled. Reconnect, retry the
list overview, and reopen the list to verify that current server results
and write actions return. A fully offline cold start requires a standalone
build with its bundle included.
Lists without a successful download do not have cached tasks. Smart views
and offline edits are not included in this check.

### Phase 3.3: compare first load and refresh on iPhone

On the #67 branch, open a large list without a local snapshot (if available)
and compare the time to first rows with the previous build. Then reopen or
refresh a previously loaded list, such as Personal or Einkaufsliste, and
check that rows stay visible throughout. On a disposable list, change one
task from Nextcloud web, refresh on iPhone, and verify that the change
appears and editing is available once the refresh finishes.

### Foreground startup refresh on iPhone (#60)

1. Create a disposable task list with one task in Nextcloud web. Do not
   open the new list on the phone yet.
2. Relaunch the app online in Expo Go. Open **Task lists** right away and
   check that it shows without waiting for other lists to download. Open an
   existing list right away, then return to the overview.
3. Leave the overview open online briefly. Enable airplane mode without
   closing Expo Go and open the previously unopened disposable list. Its
   task should be visible and read-only.

### Queued edits (Phase 3.4, #77)

`pnpm exec jest tests/services/storage/task-edit-queue.test.ts --runInBand`
exercises queue persistence across reopening a real SQLite database and
conditional replay against mocked DAV responses. To verify on iPhone,
load a writable disposable task while online, then enable airplane mode
without closing Expo Go. Reopen the list, edit the cached task title, and
tap **Save task**. Check that the normal list row and reopened task show
the local title without a pending label or a sync button.
The list should show a non-blocking warning that Nextcloud could not
be reached, not a raw network error. Pending edits should remain visible.
Reconnect with the app open and wait for pending edits to sync automatically.
Reconnect also refreshes the open task list when the local queue is empty
(#178). To observe this, change a task in Nextcloud while the iPhone is
offline without editing it on the phone. Leave the list open and re-enable
the connection; the changed task should appear without a manual refresh.
To verify a conflict, repeat but first change the same task in Nextcloud web
while the iPhone is still offline. Confirm
that the local edit remains visible and the server version is unchanged.
For field-level resolution (#155), give a disposable task different titles
on the offline iPhone and in Nextcloud, and also edit its notes in
Nextcloud. After reconnecting, tap **Compare with Nextcloud**, select only
the local title, and tap **Apply selected fields**. Verify automatic sync
uses the local title and keeps the Nextcloud notes. To test a second
conflict, change the Nextcloud task again after opening the comparison
but before applying; the newer server change should stay intact.
Repeat the comparison in a list shared with write access (#157). The
comparison should show the same current title as a list refresh. If
opened while offline, it should explain that Nextcloud is unreachable
and allow a retry after reconnecting.
Queue tests also simulate a lost PUT response: a later HTTP 412 is
acknowledged only after an exact read-back of the queued VTODO. A change
to any property remains a conflict; read-back failures keep the write saved.
For offline creation, enter a title in the saved writable list and tap
**Add task**. Confirm that it immediately appears as a normal task row,
then reconnect. Verify that
the new task appears once in the list and in Nextcloud.

For offline completion (#130), open a writable list online, then enable
airplane mode and reopen or refresh the list. Check off an open task and
reopen a completed one. Verify their changed status in the list.
Reconnect and verify that the list refreshes and both
statuses in Nextcloud. If the task has a local reminder, the pending
offline completion should leave it scheduled until confirmed by Nextcloud.

For offline deletion (#151), open a writable list online, then enable
airplane mode and refresh. Delete a disposable task without subtasks
from its row menu and confirm. It should disappear from the list on the
iPhone. Reconnect and verify it is deleted in Nextcloud. In a separate
test, edit that task in the browser while the iPhone is still offline;
reconnecting should show a sync conflict and leave the server task intact.

### Offline and resilience matrix (Phase 3.6, #223)

The resilience guarantees are proven by deterministic tests that run without
a live Nextcloud server. Use this matrix to find the covering test for a
scenario and the matching device procedure; the procedures above (queued
edits, cached reads, reminders) remain the source of truth for on-device
verification on a physical iPhone.

| Scenario                                               | Deterministic coverage                                                                                                                                                                                                                                                                                                                    | Device check                                                                                                |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Reconnect after a remote change (field-level conflict) | `task-edit-queue.test.ts` (replay stops at a conflict, keeps the edit, re-queues selected fields); `task-sync-conflicts.test.tsx` (comparison offers only differing fields, applies only the selected ones, never mutates the server resource, UID mismatch guard, readable failure messages)                                             | Queued-edits section: offline title + Nextcloud notes, then **Compare with Nextcloud**                      |
| Interrupted replay (abort mid-sync)                    | `task-edit-queue.test.ts`: an abort before any write leaves the queue byte-identical for create/edit/delete/move and resumes each resource exactly once; an abort between two edits acknowledges only the confirmed one and resumes at the next                                                                                           | Force-quit Expo Go during a reconnect sync, reopen the app, and confirm each queued edit lands exactly once |
| Transient failures (network error, HTTP 5xx)           | `task-edit-queue.test.ts`: the edit stays retryable and intact, nothing is acknowledged, and a retry completes with the original conditional revision                                                                                                                                                                                     | Reconnect through a brief Wi-Fi drop; the pending edit syncs without duplicates                             |
| Lost write response (HTTP 412) and invalid sync token  | `tasks.test.ts` (412 read-back paths, sync-token rejection triggers a full rebuild); `task-edit-queue.test.ts` (read-back failures keep the write saved)                                                                                                                                                                                  | Not separately reproducible on demand; covered by the conflict procedure above                              |
| Process restart (cold start)                           | `task-edit-queue.test.ts` (pending payloads and conflicts persist across reopening the SQLite database; a move resumes after restart and a lost middle MOVE response); `read-cache.test.ts` (the sync token survives cache writes and reopens); `task-reminders.test.ts` (bindings survive a simulated restart; a move never reschedules) | Queue an edit offline, force-quit, reopen, and reconnect                                                    |
| Airplane mode and reconnect                            | `read-cache.test.ts` (cached reads stay available offline); `use-automatic-task-sync.test.tsx` (reconnect sync, backoff after transient failures, stop on conflict, abort on pause)                                                                                                                                                       | Queued-edits and cached-reads sections                                                                      |

The shared invariant behind all of these: a queued edit is acknowledged only
after a confirmed server write or an exact read-back, replays reuse the
original conditional revision, and an interrupted replay resumes idempotently
— no duplicate writes, no lost edits, no silent data loss.

### Local reminders on iPhone (#106)

In Expo Go open a task, tap **Remind me**, and use the native iOS date
and time picker to choose a time a few minutes ahead. Tap **Save reminder**
and allow notifications when prompted. Close
and reopen the editor to verify the scheduled time, then change it.
Switch to airplane mode and lock the phone. Expect one notification at
the new time, not the original time. Check that the notification heading
matches the task title in Notification Center; iOS notification settings
control what is shown while the phone is locked. To update an existing
reminder with generic text or an older title, open **Remind me** and tap
**Save reminder** again. Schedule another reminder, remove it, and check
that it does not fire.

For lock screen delivery settings (#172), open the reminder panel with
iOS **Lock Screen** alerts disabled for Expo Go. The panel should show
the restriction without changing the saved time. Tap **Open iPhone
Settings**, turn on **Lock Screen** alerts, and return. The warning
should clear. A scheduled time confirms a pending request, not that iOS
displayed the reminder; check Notification Center if no lock screen
alert appeared.

If a reminder does not arrive at its scheduled time (#171), check iOS
Focus and Notification Center before treating it as lost: a locked
iPhone receives reminders there silently, and an active Focus mode can
deliver several reminders together when it ends. Compare the arrival
time with the scheduled time shown in the editor, and rerun the check
with one moved and one unchanged task on the same phone. Each reminder
is one absolute native trigger set when it is saved; the app never
reschedules a moved reminder, so different scheduled times must arrive
at different moments.

For foreground delivery (#114), save a reminder a few minutes ahead.
Reload Expo Go, return to the list overview, and leave the app visible
until the reminder fires. Expect one iOS banner with the task title and
an entry in Notification Center if iOS settings allow them. No task has
to be open. Existing pending reminders also work for this check (#116);
the foreground fix does not require re-saving them. Check that delivery
still works while the phone is locked with a second reminder.
Expo Go may show the SDK's general notification-support warning on
startup; this app uses local notifications, not push registration.

For completion and deletion (#118), schedule reminders a few minutes
ahead on two disposable tasks in a writable list. Complete one and
delete the other from its row menu. Neither should ring. Leave a third
task untouched as a control; it should still ring. Reopen the completed
task and check that its reminder was not restored.

For sign-out (#120), schedule two task reminders a few minutes ahead.
Open the app’s **Settings** with the gear, switch to airplane mode, and confirm **Sign Out**.
The login screen should appear without a cleanup warning, and neither
reminder should fire. After reconnecting and signing in, check that the
tasks still exist and their reminders have not been restored.

For list removal (#122), schedule a reminder in a disposable owned
list and one in a list you intend to keep. Move the disposable list
to Trash. Only the reminder in the kept list should fire. Restore
the trashed list and verify the reminder was not recreated. If you have
a disposable shared list, repeat the check using **Unsubscribe**.

For reminder reconciliation (#124), schedule reminders on three tasks
in Expo Go. In Nextcloud Tasks on another device or in a browser,
complete one task and delete another. Refresh their list on the iPhone
before the reminders are due. Only the unchanged task should ring.
To test the startup path, repeat with fresh tasks but reload Expo Go and
leave the overview visible instead of opening the list.

For Start and Due (#110), open a writable non-recurring task. Set both
with the native pickers, choose Due after Start, and save. Try both
all-day and timed values, then clear one field and verify the other is
unchanged. If testing a task with an existing TZID, verify that editing
its time preserves the TZID in Nextcloud.

## Continuous integration

GitHub Actions (`.github/workflows/ci.yml`) runs on every push to `main`
and on every pull request targeting `main`. The three required checks
(enforced by the `main` branch protection ruleset):

| Check          | What it validates                                                                         |
| -------------- | ----------------------------------------------------------------------------------------- |
| `quality-gate` | Prettier check, ESLint, TypeScript strict, Jest + coverage, dependency audit              |
| `expo-doctor`  | Dependency compatibility with the locked Expo SDK, plus Expo Doctor project/config checks |
| `ios-bundle`   | `expo export --platform ios` — the Metro/Hermes bundle actually builds                    |

CodeQL runs via GitHub's code scanning default setup (JavaScript/TypeScript,
default query suite) — no custom scanner workflow, no duplication.

The required Expo job runs `EXPO_OFFLINE=1 pnpm exec expo install --check`
against the compatibility table shipped with the installed SDK. It then runs
the other checks in pinned Expo Doctor (`1.21.8`). A separate advisory step
runs the full online Doctor, so new upstream recommendations are visible
without breaking an unchanged lockfile. Frozen installation, pnpm's minimum
release age, and the dependency audit still apply.

Dependabot does not propose routine standalone React, React DOM,
React Native, or Jest Expo updates. Review these as part of an Expo SDK
update and use `pnpm exec expo install --fix` to align the versions.
Regular Node type updates stay on the runtime major in `.node-version`.
Security updates and the audit remain enabled. When a bot PR predates
a fix on `main`, ask for `@dependabot rebase` rather than rerunning the
old commit's checks.

For a transitive advisory, prefer a targeted lockfile update within the
existing dependency ranges. For example, `pnpm update cross-spawn --depth
20 --lockfile-only` addressed
[GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)
without changing the Expo SDK. Verify the result with
`pnpm install --frozen-lockfile` and `pnpm audit --audit-level=high`.

> **Scope note:** all CI checks run on Linux. They are **not** an iOS
> native compile — they validate the JavaScript bundle, the Expo
> configuration, and code quality. Native iOS builds are produced by EAS
> (see below / Phase 0.6).

Environment handling in CI mirrors the local setup: Node from
`.node-version`, Corepack >= 0.36 installed explicitly (the Corepack
bundled with Node 22.x cannot start pnpm 12), pnpm pinned via the
`packageManager` field, `pnpm install --frozen-lockfile`.

## Scripts overview

| Script                          | Purpose                                   |
| ------------------------------- | ----------------------------------------- |
| `./scripts/setup.sh`            | Idempotent environment + dependency setup |
| `./scripts/doctor.sh`           | Actionable environment diagnostics        |
| `./scripts/dev.sh [--tunnel]`   | Start the Expo dev server                 |
| `./scripts/test.sh`             | Full local quality gate                   |
| `./scripts/format.sh [--check]` | Prettier format / check                   |

## Project layout

- `src/app/` — Expo Router routes (screens/navigation).
- `src/features/` — feature modules (added as phases land).
- `src/services/` — protocol, persistence, and Nextcloud services.
- `src/components/`, `src/hooks/`, `src/constants/` — shared UI building
  blocks (added as features land).
- `tests/` — unit, integration, and fixtures (Jest + jest-expo, React
  Native Testing Library).
- `scripts/` — the environment scripts above.
- `docs/` — architecture, this guide, roadmap, and phase verification.

## Upgrading dependencies

1. Read the Expo changelog for the target SDK and the upgrade guide
   (`npx expo install expo@<sdk> --fix` aligns all supported packages).
2. Update the pins in `package.json` (via `expo install`), `.node-version`
   / `.mise.toml` when the Node requirement changes.
3. Run `EXPO_OFFLINE=1 pnpm exec expo install --check` to validate the locked
   SDK, and `pnpm dlx expo-doctor@1.21.8` to review current recommendations.
4. Update `docs/architecture.md` with the new versions and reasoning.
5. Commit `pnpm-lock.yaml`. Keep the change in its own branch/PR.

## EAS builds and distribution

The Settings screen's **Send feedback on GitHub** link opens the project's
public issue form in the browser. The app does not attach server or account
information, task content, or logs. Review any details before posting them.

`eas.json` defines three build profiles (Phase 0.6):

| Profile       | Purpose                                                           | Key options                                                                        |
| ------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `development` | Native development client (iterating on code with native modules) | `developmentClient: true`, `distribution: internal`                                |
| `internal`    | Standalone iPhone preview for registered devices                  | `distribution: internal`; the smoke workflow defaults to this profile              |
| `production`  | TestFlight and App Store builds                                   | `distribution: store` (`submit.production` uploads the build to App Store Connect) |

Set the user-facing version in `app.json` and keep `package.json` in sync.
The production iOS profile increments the remote EAS build number for
each new build; it does not change the user-facing version.
Every released version is tagged in git as `v<version>` and published as a
GitHub release; the tags are the reference for tracing a TestFlight build
back to its source (see the release checklist in `AGENTS.md`).

EAS Build is used to compile and sign the app. The installed app does not use
Expo Update; deliver changes in a new TestFlight or App Store build. See the
[Privacy Policy](../PRIVACY.md).

The [app artwork](../assets/branding/) includes the original light and dark
PNG and SVG icons from [#187](https://github.com/ChristianKuehnel/my-nc-tasks/issues/187).
The transparent marks use the same SVG outlines without the background; the
extra padding keeps the art inside the Android adaptive icon mask. `app.json`
selects the iOS appearance variants, Android launcher artwork, and matching
light and dark launch screens. Verify launcher and launch-screen appearance
on a device with a new signed build.

**Expo Go vs. dev client:** day-to-day development uses Expo Go (no
build required, see above). The `development` profile needs
`expo-dev-client`, which this project does not currently include. Use
`internal` to install a signed preview without starting Metro.

### Accounts and credentials (never committed)

- **Expo account** (free tier supports EAS Build) and an access token
  exposed as the repository secret `EXPO_TOKEN`.
- Link the app to the authorized Expo project before running CI. The
  project ID is stored as `expo.extra.eas.projectId` in `app.json`; it is
  an identifier, not the access token.
- **Apple Developer Program** account ($99/year) for signing,
  TestFlight, and App Store submission. EAS can use Apple credentials
  stored in the Expo dashboard (remote signing) or your local
  `~/Library/Keychains`/CI credentials (local signing) — nothing is
  stored in this repository.
- An **ad hoc preview** with the `internal` profile requires the test
  iPhone to be registered and included in the provisioning profile.
- **TestFlight** uses a `production` store build uploaded to App Store
  Connect. TestFlight testers do not register an iPhone UDID.

For Apple's account-based review, see the
[isolated Nextcloud demo server](../infra/apple-review/README.md) for deployment,
handoff, and verification.

### Triggering builds from Linux

- **Manually:** `pnpm dlx eas-cli@28.5.0 build --platform ios --profile
internal` (requires authorized Expo access and Apple signing).
- **Via CI:** the `EAS smoke build` workflow
  (`.github/workflows/eas-smoke-build.yml`, manual dispatch, profile
  choice). It checks the token, project link, and profile before invoking
  a pinned EAS CLI. The CI build is non-interactive: the Apple signing
  assets must already be configured for the selected profile. After a
  successful dispatch, the build continues in EAS and is tracked in the
  Expo dashboard.

Build costs are controlled by the account holder. The native
build/install step of the Phase 0 gate was **explicitly waived by the
user (2026-11-19)** because no Expo/Apple credentials are available in
this environment; see the 0.6 note in `docs/roadmap.md` for the
documented limitations. Expo Go remains the working development path.

## Working as an agent

- Read `AGENTS.md` first; it is the standing contract.
- Use the scripts instead of ad-hoc commands: `setup.sh`, `doctor.sh`,
  `test.sh`, `format.sh`.
- Respect the pinned toolchain and the frozen lockfile.
- One issue, one branch, one PR — see `CONTRIBUTING.md`.
- Never commit secrets; never claim device verification that was not
  performed.
