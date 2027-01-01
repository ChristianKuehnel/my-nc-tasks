# Architecture

This document records the technical decisions for `my-nc-tasks`, including the
pinned versions and the reasoning behind them. Keep it current whenever
versions or layering decisions change.

## Target platform

- **iOS on a physical iPhone** as the primary target (Expo Go for development,
  EAS builds for distribution).
- Development happens on **Linux**; no local macOS/Xcode is required.
- Android is not an MVP target but is not architecturally precluded
  (Expo/React Native is cross-platform by default).

## Technology stack (pinned)

| Component    | Version                | Pin location                                    | Notes                                                                                                                           |
| ------------ | ---------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Expo SDK     | ~58.1.1                | `package.json`                                  | RN 0.88, React 19.3                                                                                                             |
| React Native | 0.88.1                 | `package.json`                                  |                                                                                                                                 |
| React        | 19.3.0                 | `package.json`                                  |                                                                                                                                 |
| Node.js      | 22.23.5                | `.node-version`, `.mise.toml`                   | Latest 22.x (LTS); Expo requires >=22.13 on the 22 line; some tooling (lint-staged 17) requires >=22.22.1                       |
| pnpm         | 12.21.0                | `package.json` (`packageManager`), `.mise.toml` | via Corepack or mise                                                                                                            |
| TypeScript   | ~6.0.3                 | `package.json`                                  | strict mode                                                                                                                     |
| Router       | expo-router ~58.0.34   | `package.json`                                  | file-based routing under `src/app`                                                                                              |
| XML parser   | fast-xml-parser 5.12.1 | `package.json`, `pnpm-lock.yaml`                | Parses CalDAV XML. The v5 upgrade passed the iOS bundle check and a physical iPhone user-search smoke test in Expo Go (PR #49). |

### Why Expo SDK 58

- Expo SDK 58 is the current stable SDK (released 2026-09-29, React Native
  0.88) and requires Node.js >= 22.13 (22.x), >= 24.3 (24.x) or >= 26.
- The **App Store build of Expo Go (58.0.5, released 2026-10-22) supports
  only SDK 58**; earlier SDKs (e.g. 57) are no longer opened by the store
  Expo Go. Using SDK 58 is therefore the only choice that keeps the required
  "Expo Go on a physical iPhone" workflow working.
- SDK 58 minimum iOS version is 16.4+; the app targets the device installed
  by the user, verified during Phase 0.5.
- Compatibility was checked against the official Expo SDK reference and
  changelog before pinning (see `docs/development.md` for the upgrade path).

### Why Node 22.23.5

- Latest 22.x (LTS) as of the pin; satisfies the Expo SDK 58 requirement
  (>= 22.13 on the 22 line).
- Chosen >= 22.22.1 so current tooling (e.g. lint-staged 17, which declares
  `engines.node >= 22.22.1`) works without warnings.
- CI installs exactly this version via `actions/setup-node` reading
  `.node-version`; local machines using a different 22.x patch get a
  non-fatal warning from `scripts/doctor.sh`.

### Why pnpm 12.21.0 (Corepack)

- The `packageManager` field in `package.json` pins the exact pnpm version;
  Corepack (shipped with Node) or mise activates it without any prerequisite
  global npm packages.
- The committed `pnpm-lock.yaml` plus `--frozen-lockfile` in CI guarantees
  reproducible installs.

## Layering (target architecture)

The codebase is organized so that protocol, domain, persistence,
synchronization, and UI stay separate. This prevents the app from becoming an
untestable tangle and keeps the Expo Go path working for compatible features.

```text
UI (React Native / Expo Router)
  └── features/        auth, lists, tasks, sharing, sync, reminders
        └── domain     models + use cases (pure TypeScript, framework-free)
              ├── services/caldav      WebDAV/CalDAV protocol client
              ├── services/nextcloud   Login Flow v2, principal discovery
              ├── services/storage     SQLite persistence (expo-sqlite)
              └── sync                 synchronization engine + mutation queue
```

Rules:

- **Protocol layer** (`services/caldav`, `services/nextcloud`) speaks WebDAV
  XML and Nextcloud endpoints only. It does not know about React or SQLite.
- **Domain layer** contains task/list models and business rules (round-trip
  safety, permission handling) as pure TypeScript with unit tests.
- **Persistence** is isolated behind a storage service; SQLite is an
  implementation detail of the offline-first strategy.
- **Sync engine** is independent of the UI: full/incremental sync, ETags,
  sync tokens, retry/backoff, concurrency protection.
- **UI** renders state and emits intents; it never performs protocol calls
  directly.
- Native-only APIs (background tasks, notifications) are isolated behind
  abstractions so features can degrade gracefully when unavailable
  (e.g. under Expo Go limitations).

## Nextcloud Login Flow v2 (authentication)

Login Flow v2 is the sole authentication mechanism (Phase 1.1, issue #14).
Reference implementation: Nextcloud server core,
`core/Controller/ClientFlowLoginV2Controller.php`.

Protocol (as implemented by Nextcloud 28+):

1. `POST {server}/login/v2` → `200 { "poll": { "token", "endpoint" }, "login": "<absolute login URL>" }`
2. The user completes the login in the opened in-app browser (SFSafariViewController
   via `expo-web-browser` `openAuthSessionAsync`). **MFA / 2FA is handled
   entirely by the server-rendered login page** — the app never sees or
   transmits the user password.
3. The app polls `POST {poll.endpoint}` with the form field `token`:
   `404` (empty body) while the flow is pending,
   `200 { "server", "loginName", "appPassword" }` when done.

Implementation notes:

- The protocol layer is `src/services/nextcloud` (pure TypeScript,
  injectable `fetch`/clock/delay — deterministic unit tests, no timers).
- The state machine lives in `src/features/auth/use-auth.ts`:
  `restoring → unauthenticated → authenticating → authenticated`.
- The root layout owns one auth state for the navigation stack. On launch,
  the root shows Settings for Nextcloud setup or Task lists when a session
  already exists. The Settings gear opens the same account and support
  interface. On sign-out the stack removes authenticated screens and clears
  selected task/list state.
- Polling runs with a 2 s interval, a 15 s per-request timeout, and a 5 min
  overall deadline; explicit cancellation aborts the loop without reporting
  an error. Dismissing the browser early does not cancel the flow — the poll
  endpoint is the source of truth.
- The app does **not** implement MFA itself and does not use `@nextcloud/auth`
  (that package only handles CSRF/guest tokens for web embeds).

Security notes:

- The only secret stored is the `appPassword` (an app-specific password
  issued by the server during Login Flow v2), together with `serverUrl` and
  `loginName`, in `expo-secure-store` (device keychain). Keys are namespaced
  `my.nctasks.v1.*`; nothing outside that key set is ever read or written.
- Credentials are never written to the filesystem, SQLite, or logs.
- Logout deletes exactly the owned key set; unrelated SecureStore/Keychain
  entries of other apps are untouched.

## CalDAV discovery and mutations

Discovery (Phase 1.2, issue #15) and mutations (Phase 1.4, issue #17) live
in `src/services/caldav` — pure TypeScript, no React or SQLite.

Flow (per authenticated session, RFC 6764 + RFC 4791):

1. **Locate the principal** — `PROPFIND {server}/.well-known/carddav/`
   with bounded redirect following. If the `.well-known` resource is
   unavailable, fall back to `PROPFIND {server}/remote.php/dav/` (the DAV
   collection root), which reports `DAV:current-user-principal`
   session-based. The reported `current-user-principal` is a relative DAV
   href, an absolute URL, or a Nextcloud `principal://` URI (mapped onto
   the DAV root). Before sending credentials the client checks that the
   destination is on the configured origin. Same-host redirects from
   HTTPS to HTTP are rewritten to HTTPS before that check.
2. **Calendar home set** — from `calendar-home-set` in the probing
   response, or a follow-up `PROPFIND` on the principal. Some deployments
   report no `calendar-home-set` at all; for those the Nextcloud home set
   (`calendars/{uid}/`) is derived from the principal
   (`principals/users/{uid}/`) and verified via its `DAV:owner` before use.
3. **List calendars** — `PROPFIND` on the home set with `Depth: 1`;
   each calendar yields display name, supported components
   (`VTODO` => task list), owner, `calendar-user-address-set`, and the
   current user's `DAV:current-user-privilege-set` (read / read-write).
   Discovery checks `DAV:resourcetype` and excludes entries explicitly
   marked `deleted-calendar` by Nextcloud, even if they still advertise
   `VTODO`. Active read-only shared lists remain visible.
   For the separate Trash view, discovery retains deleted owned VTODO
   calendars only when the server advertises `nc-calendar-trashbin` and
   reports a typed trash collection with positive retention. The client
   rechecks these conditions before a trash or restore request, then
   verifies the resulting state with another discovery. Trashing uses plain
   `DELETE`; restoring uses `MOVE` to `trashbin/restore/file`. Nextcloud
   controls retention, and its DAV API does not provide an atomic check
   that retention is still enabled when deletion executes.

Implementation notes:

- CalDAV properties are sent in the RFC 4791 namespace
  (`urn:ietf:params:xml:ns:caldav`). Newer SabreDAV/Nextcloud servers do
  not map the legacy Apple `http://calendarserver.org/ns/` namespace (they
  answer `404` for PROPFIND properties and `400` for MKCALENDAR), so the
  RFC namespace is required.
- `http.ts` — DAV request plumbing: RFC 7617 basic auth from the Login
  Flow v2 app password, per-request timeout, and explicit bounded
  redirect following (a 3xx in non-follow mode is a `server_error`,
  since a redirected PROPFIND would change semantics).
- `xml.ts` — namespace-tolerant multistatus parsing. Prefixes are
  stripped (`removeNSPrefix`), so `D:`/`d:`/default-namespace documents
  all parse identically. SabreDAV quirks are handled: `DAV:cur/@uri`
  attribute wrappers and `privilege-uri` child elements.
- Privileges are parsed from RFC 3744 child elements (`<write/>`,
  `<read-free-busy/>`) as sent by Nextcloud. The client also accepts the
  previously supported `privilege-uri` representation.
- `discovery.ts` — the three-step flow; results are absolute URLs with
  canonical trailing slashes.
- `mutations.ts` — `renameCalendar` (RFC 3744 `PROPPATCH` on
  `DAV:displayname`), `deleteCalendar` (DAV `DELETE` with the Nextcloud
  `X-NC-CalDAV-No-Trashbin: 1` header for a permanent delete on NC 30+;
  unknown servers ignore the header and `DELETE` was already permanent),
  and `unsubscribeCalendar` (plain DAV `DELETE`; Nextcloud routes the
  delete of a shared calendar to `unshare()`, leaving the owner's data
  untouched). A 207 `PROPPATCH` response is inspected per-property: the
  overall HTTP 207 is success at the protocol level, but a `403`/`404`
  propstat for `displayname` means the rename was refused.
  `xml.ts` — `parsePropPatchPropStats` extracts the per-property statuses.
- Error surface: `CalDAVError` with stable codes — `network`, `timeout`,
  `bad_request`, `unauthorized`, `forbidden`, `not_found`, `server_error`
  — so the UI layer (later phases) can map them to user-facing messages.
- Unit tests use XML fixtures without a live server. A gated
  integration suite exercises the same service modules over HTTPS; see
  [the development guide](development.md#live-caldav-checks).

## List browsing, create, and mutations (task lists)

The lists feature (Phases 1.3 + 1.4, issues #16 + #17) is the first UI
feature built on top of the CalDAV client. It reads the calendars already
discovered in Phase 1.2, splits them into **owned** and **shared** lists,
and lets the user **create**, **rename**, **delete** (owned only), and
**unsubscribe** (shared only) task lists. Every mutation is guarded by a
confirmation dialog; the UI enforces permission awareness (owned lists
offer rename + delete, shared lists offer only unsubscribe) so a shared
owner’s data is never touched from this screen.

- `src/features/lists/use-lists.ts` — `useLists(session)`. A small
  state machine (`loading` / `ready` / `error`) that wraps
  `discoverCalendars` for the initial load and `refresh`, and
  `createCalendar` for creation, and the Phase 1.4 mutations
  (`renameCalendar`, `deleteCalendar`, `unsubscribeCalendar`). After
  every mutation it **re-discovers** rather than assuming a server-side
  name, ordering, or permission change, so the rendered state always
  matches the server. A stale guard prevents an in-flight load from
  clobbering a newer one; a single-flight guard prevents concurrent
  mutations.
- `src/features/lists/lists-screen.tsx` — presentational screen: grouped
  owned/shared sections, empty/loading/error states, pull-to-refresh, and
  a create dialog. The ellipsis opens actions for that row; a left swipe
  reveals its removal action. Removal still requires confirmation.
- `src/app/index.tsx` — the Task lists overview for signed-in accounts.
  The old `/lists` route redirects to it.
- `src/services/caldav/collections.ts` — `createCalendar` issues an
  RFC 4791 `MKCALENDAR`. Per the RFC the request targets the URL of the
  calendar to be created (`{homeSet}{slug}/`), derived from a
  lowercased, URL-safe slug of the display name — not the home set
  itself (SabreDAV answers `405` when targeted at the home set). On
  success the requested URL is authoritative; a `Location` header, when
  the server sends one, wins (Nextcloud/SabreDAV sends none).

Non-goals: list sharing (Phase 1.5).

## List sharing (Phase 1.5)

List sharing (issue #18) is built on the Nextcloud/ownCloud CalDAV sharing
extension, **not** on the W3C/Apple `calendarserver-sharing` protocol. The
server exposes two signals that the client checks before offering any sharing
UI:

- The `DAV:` response header from the calendar-home `PROPFIND` advertises the
  `oc-resource-sharing` token (and, on newer servers,
  `calendarserver-sharing`). `discoverCalendars` parses this header into a
  `CalDAVCapabilities` object; `parseDavFeatures` is the tolerant
  case/whitespace-insensitive tokenizer. When the header is absent or empty,
  `capabilities.sharing` is `false` and the **Share** action is hidden, so the
  UI never offers a feature the server cannot serve.
- `discoverCalendars` also returns `davRootUrl` (`{server}/remote.php/dav/`),
  the target for the sharee `REPORT` search.

The client speaks the `http://owncloud.org/ns` (`oc:`) dialect:

- **Read shares** — `listShares` `PROPFIND`s the calendar for
  `{oc}invite`. Nextcloud returns `200` with an empty `<oc:invite/>` when a
  calendar is unshared, so an empty/absent property maps to `[]` rather than
  an error. Each `<oc:user>` carries the sharee `DAV:href`, an optional
  `oc:common-name`, and an `oc:access` block whose presence of
  `oc:read-write` (vs. `oc:read`) determines the access level.
- **Write shares** — `updateShares` `POST`s an `oc:share` document to the
  calendar URL. `oc:set` entries add or change a share (presence of
  `oc:read-write` ⇒ read-write, absence ⇒ read-only); `oc:remove` entries
  revoke. Nextcloud self-shares (sharee == owner) are a silent no-op. Batches
  larger than ten set+remove operations are rejected client-side before any
  request is sent (the server answers `400`).
- **Search sharees** — `searchPrincipals` issues a DAV
  `principal-property-search` `REPORT` against `davRootUrl`, matching
  `D:displayname` (prefix) and `s:email-address`. Results are mapped to
  `SharePrincipal` with a `kind` (`user` / `group` / `room` / `resource` /
  `other`) derived from the principal collection path.

A key wire-format detail: the server resolves a sharee through `findByUri`,
which understands only `principal:` and `mailto:` URIs — a raw DAV path
resolves to nothing and the sharee is **silently skipped** (`continue`). The
`oc:invite` property reports sharees in the `principal:principals/...` form,
but the sharee search reports DAV paths in `principal-URL`. `toPrincipalUri`
therefore normalizes both sources to the `principal:` form (applied in
`searchPrincipals` and again as a safety net in `updateShares`), so every
`oc:set` / `oc:remove` href is resolvable.

`src/services/caldav/sharing.ts` is the pure service layer
(`listShares`, `updateShares`, `searchPrincipals`, and the pure
`buildShareRequestXml` serializer); `src/features/lists/use-lists.ts` adds
the state (`sharingSupported`, a per-calendar `shares` map, `isSharing`,
`shareError`) and the callbacks (`refreshShares`, `searchSharePrincipals`,
`shareCalendar`, `updateShareAccess`, `revokeShare`). Share mutations
re-fetch only that calendar's shares (no full re-discovery) and are guarded
so only one share operation is in flight at a time. `lists-screen.tsx` adds a
`Share` action (owned rows, capability-gated) that opens a `ShareDialog`
to view/add/toggle-access/remove shares and to search for sharees.

Non-goals: sharing task items (not lists), circle/room sharee selection
beyond display, and optimistic share state (the server is always re-read).

## VTODO codec (Phase 2.1)

`src/services/caldav/vtodo.ts` uses `ical.js` to read a single VTODO
resource, including multiple instances of the same UID. Dates, floating
times, UTC times, and times with a `TZID` stay distinct; parsing does not
resolve time zones or expand recurring series.

Serializing an existing resource returns its original text, preserving
recurrence rules and exceptions, alarms, time-zone definitions, subtask
relationships, and extension properties. Creating a new task generates
a minimal `VCALENDAR` from a caller-supplied UID, UTC timestamp, and
escaped summary.

## Basic task CRUD (Phase 2.2)

`src/services/caldav/tasks.ts` keeps each VTODO body paired with its own
ETag, whether returned in one REPORT or by the compatibility GET path.
Only direct children of the selected collection are accepted. DAV task
URLs normalize the hex case of percent escapes before comparison so
accented slugs work across discovery, inventory, and multiget. Path
separators are not decoded as part of that normalization. Reads and writes
use the discovered privileges; the server is still authoritative.

Creation sends `If-None-Match: *`; updates and deletes require a strong
ETag and send `If-Match`. A `412` is a conflict and is never retried
unconditionally. Read the task again before another mutation. Summary and
completion changes replace only the relevant top-level properties,
preserving other lines, alarms, and extensions. Basic edits and deletes
refuse recurring resources. Task UI, recurrence editing,
and bulk synchronization are separate work.

## Task metadata (Phase 2.3)

The task model exposes `DESCRIPTION` as notes, RFC 5545 priority
(`0` means undefined priority; `1` is highest and `9` lowest), and the UTC
`COMPLETED` timestamp when present. The same conditional update supports
notes, priority, start and due changes. On iOS, native pickers support
optional all-day or timed Start and Due values. Existing floating times
and named time zones retain their wall-clock values; UTC times display
in the device zone and are stored as UTC. Omitted fields stay unchanged;
`null` clears optional fields. Schedule edits validate wall-clock fields,
require due to follow start when both exist, and refuse mixed time kinds or
different zones rather than guessing an ordering. The codec reuses zones
already used by the task or defined in its `VTIMEZONE`; it does not generate
time zone definitions. `DURATION`, alarms, and unrelated metadata are kept
intact. Task editor controls and recurrence editing are out of scope.

## Subtasks and task moves (Phase 2.4)

Tasks expose `RELATED-TO` links by UID; an omitted `RELTYPE` means
`PARENT`. Parent edits affect only that link. They check for missing
ancestors, ambiguous links, and cycles in the current list before a
conditional write. Ancestor checks are snapshots, not a server-side
transaction across resources.

The task list displays resolved same-list links as indented, collapsible
rows. A completed parent stays visible if a descendant is open. Invalid
links do not hide tasks. The editor offers **Parent task** and
**No parent** for supported online tasks. Completion changes only the
selected task. Deletion checks the current list for incoming parent
links before sending the conditional DELETE; this check is not atomic.
**Add subtask** checks the parent revision and ancestor links, then makes
one create-only PUT with the parent link already in the child VTODO.
The parent check and child creation are not atomic across resources.
Right swipe or the row menu exposes **Indent** when an eligible sibling
precedes the task at the same level. Top-level tasks only indent within
their section. A nested task can show both **Indent** and **Outdent**.
**Outdent** promotes a subtask one level. Both use the same conditional parent edit
as the picker and keep descendants attached to the moved task.

Cross-list moves use one same-server WebDAV `MOVE`, with `If-Match` and
`Overwrite: F`; there is no copy/delete fallback. The task editor
offers **Move to another list** when its fields are saved and the task
has no queued changes. It discovers other readable, writable task lists
and requires confirmation before moving. A pending iPhone reminder keeps
its original native notification request, title and scheduled instant.
The app records its intended destination locally before sending MOVE and
changes the task association after confirmation. If the result is
uncertain, complete list snapshots can recover the association after
checking that the source is absent and the destination has the same task
body. Until then, list refresh does not cancel the original timer. Moves accept an entire task resource,
including recurring series with exceptions, with no outgoing links on
any occurrence or incoming links visible in the source list. They never
rewrite a recurrence or move a single occurrence. Destination UID
collisions are checked before the move; the server is authoritative for
concurrent writes and permissions.

An eligible saved task can also move while offline (#166) using another
known writable task list from the cached list overview. The durable queue
reserves both URLs, keeps the original revision and payload, and shows
the task in the destination while hiding the matching source row. The
destination preview cannot be edited until synchronization confirms the
move. Replay checks both lists, current permissions, links, and collisions
before the conditional MOVE. When the source is missing, a complete
destination read must contain the exact queued payload at the intended URL
before the app acknowledges it as a previously applied move. Otherwise
the app keeps a conflict. The iPhone reminder stays associated with the
source until the move is confirmed.

### Recoverable moves of task groups (#165)

Start from the top-level task while online. The app reads the source
list, includes all descendants of the selected root, and asks for
confirmation with their count. A group must be one unambiguous,
non-recurring tree with only internal `PARENT` links. Duplicate UIDs,
cycles, and links to or from other resources in the two involved lists
block the move. The app does not search unrelated lists for links.

One durable queue entry records every source URL, destination URL,
original strong ETag and full VTODO before the first write. It reserves
both addresses for every member; other in-app changes to those tasks
stay disabled while the move is pending or paused. Each attempt checks
current permissions and reads complete snapshots of both lists. Before
sending any writes on that attempt, it classifies each member:

- **Still in source:** Original ETag and exact VTODO match; destination
  URL and UID are free. Send a conditional `MOVE` with `Overwrite: F`.
- **Already moved:** Source URL and UID are absent, and the exact VTODO
  exists at the intended destination. Skip that write, including when
  the last response was lost. Finish any pending reminder reassociation.
- **Unclear or changed:** Pause the group as a conflict. The app does not
  retry against a newer revision or discard a partial move. Once the
  problem is addressed, **Retry group move** rechecks the full manifest.

Members are processed parent first and relationships are left unchanged.
After a connection failure or process exit, the saved queue resumes on
the next foreground connection. A group is acknowledged only after all
members are confirmed. Nextcloud's WebDAV MOVE is per-resource, so another
client can temporarily see a split tree; there is no server transaction
or automatic rollback. Each iPhone reminder keeps its original native
notification while its own task moves.

## Task recurrence (Phase 2.5)

With a valid `DTSTART`, one VTODO can add, replace, or remove a simple
daily, weekly, monthly, or yearly `RRULE` with interval 1–999. Recurrence
changes use the task's captured strong ETag. If an otherwise eligible task
has no start, **Repeat** prefills an editable start with today on
the device and sends the new `DTSTART` and rule in the same conditional
write. With an existing start, only the rule changes.
Rules with extra fields (including `COUNT`, `UNTIL`, and `BYDAY`),
parameterized or duplicate rules, recurrence dates, and exception
instances stay read-only and are preserved verbatim. The service does not
expand occurrences or complete recurring tasks.

## Task screen (Phase 2.6)

Opening a readable active list uses the discovered collection and the
authenticated session in memory. The list overview, tasks, and task
editor have separate native stack entries so iOS back gestures reveal
the correct previous screen. Task screens and the Trash view use an
iOS-style back chevron. The overview toolbar has a gear for Settings and a plus to create a list;
the Deleted lists header groups its back chevron with its title. Today,
Scheduled, All and Important have distinct labeled tiles that switch to
one column at larger text sizes. Task lists, smart views, the editor, and
Settings use grouped light/dark surfaces, accessible 44-point toolbar
targets, and SF Symbols via the Expo SDK's `expo-symbols` module on iOS
(Ionicons on other platforms).

The task screen offers quick add, completion, reopening, and confirmed
deletion for supported tasks. Each task has a completion circle and a
tappable title. Completed tasks are collapsed below a count; their titles
are struck through in regular lists. A swipe or the row's menu reveals
Delete. The editor groups title and notes, scheduling, and organization.
It uses iOS date toggles and native pickers, a priority selector covering
all iCalendar levels, and sheets for repeat, parent, and list choices.
The existing permission and offline eligibility checks still govern edits.
Writes reload server state.
An error blocks further mutations until refresh, avoiding retries with
an old ETag.

## Smart views and sorting (Phase 2.7)

Smart views query readable active task lists on demand, with at most three
lists loading at once. They do not create server-side collections or persist
task data. Rows retain their source list so editing uses its permissions,
and failures from one list are reported without hiding other lists' results.

- **Today:** open tasks due today or earlier, or with a start date today.
- **Scheduled:** open tasks with a start or due date, including overdue tasks.
- **Important:** open tasks with priorities 1–4 (0 means no priority).
- **All:** open tasks first, followed by completed tasks.

The toolbar offers Date, Title, and Priority sorting in a sheet. Rows show
their source list and available dates.

Date sort uses the due day, falling back to the start day, with undated
items last. UTC timestamps use the device's local day; all-day, floating
and TZID timestamps keep their recorded calendar day. Recurring resources
appear once; these views do not expand future occurrences.

## SQLite foundation (Phase 3.1)

`src/services/storage/database.ts` opens a private SQLite connection and
applies versioned migrations before returning it. Schema changes and the
`user_version` marker commit together. A failure rolls back, and an app
older than the database refuses to open it rather than resetting it.

Lists, tasks, share metadata, sync cursors, and pending operations are
scoped to a server/login pair. The schema stores raw VTODO text and ETags
without rewriting either. Foreign keys enforce account and list boundaries;
removing a list snapshot does not delete pending edits. App passwords remain
in SecureStore.

### Cached reads (Phase 3.2)

An account-scoped snapshot table holds the last successful readable list
overview and task resources from lists opened online. List discovery races
the cache read; task loading reads the cache first to pick the appropriate
REPORT. Saved task rows have no write ETag, and cached list permissions
cannot authorize direct server writes. Explicit authorization failures
hide saved server data. Storage failure falls back to network loading.
Smart views do not persist their own snapshots.

### Batched and incremental task refresh (Phase 3.3, #67, #176, #210, and #219)

Screen loads always start with an ETag-only `calendar-query` inventory. A
saved snapshot revalidates bodies with matching strong ETags, and new,
changed, or unversioned resources are downloaded in `calendar-multiget`
batches of up to 50. The client yields to the UI between batches so parsing
and downloads never monopolise the JS thread (#210). Screen batches also
precompute the recurrence capability each row derives from its body, once
per parsed resource; list re-renders read the cached value instead of
re-parsing task bodies, which previously froze the UI for seconds on large
lists (#210). The task screen also reveals rows in batches of 100 across
animation frames, with a “Showing more tasks” progress indicator, so taps
on large lists (or an expanded completed section) paint immediately while
the remaining rows mount between yields; each row reuses its swipe gesture
responder across renders (#210). When a server
explicitly rejects or limits a bulk operation, the client falls back to
per-resource GETs in a small parallel pool, or smaller batches, as
appropriate. Mutation pre-flight checks (deletion, parent links, moves)
still request calendar data and ETags in one complete `calendar-query`
REPORT, with the same inventory fallback for oversized queries.

Completing or reopening a task is optimistic (#219): the tap shows its
target state immediately through a local overlay and the conditional write
runs in the background, so rapid taps on consecutive tasks all register
instead of landing in the dead window of a blocking write-plus-refresh.
Writes for distinct tasks run in parallel; taps on the same task chain
after the previous write and re-read its current revision first. A
debounced single refresh (~1 s after the last write) reconciles with the
server: overlays persist until the fresh snapshot confirms them, a rejected
write rolls its overlay back and reports the error, and an unreachable
server falls back to the local edit queue whose preview takes over. Caching
a snapshot serializes task bodies in small slices with yields between them,
so the cache write never freezes the tap frame on large lists.

Only a complete successful refresh can replace the snapshot and apply
removals. Malformed XML, failed report entries, missing batch responses,
and revisions that change between requests fail the refresh. Saved rows
stay visible while refreshing or after a transient failure, and a
read-only refresh keeps the list interactive: rows, quick add, and
navigation stay available, sync progress shows as a header spinner without
shifting the layout, and a user action takes over an in-flight background
refresh and re-reads the list after the action completes, so writes and
refreshes always reconcile (#210). Rows turn read-only against the server
only while offline staleness persists with no refresh running; writes in
that state queue locally. Stored revisions are used only for comparison;
only a server-verified revision becomes a write precondition. REPORT text
keeps the full iCalendar content without trimming or reserializing it,
although XML normalizes literal line endings. Smart views benefit from bulk
reads but do not yet persist their own snapshots.

For calendars advertising only `VTODO`, the task screen and foreground
startup pass can use a `sync-collection` REPORT. With a saved token it
requests only changes; changed resources with strong ETags are loaded by
the same multiget path. An unchanged list needs one REPORT and reuses the
saved bodies. Removals are verified with a complete inventory because
Nextcloud can report a task moved out and back as deleted. A missing or
rejected token, a backward SabreDAV counter, or a baseline older than a
day also triggers a complete inventory. Strong ETags still let these
reads reuse unchanged bodies. Mixed-component and unsupported lists use
`calendar-query`. Incomplete sync results are never used as a delta.
SQLite stores the complete snapshot, token and baseline time in one
write and rejects late writes from older refreshes. Snapshots from older
versions remain readable.

### Foreground startup refresh (#60)

After session restore or sign-in, a best-effort queue discovers readable task
lists and refreshes their SQLite snapshots one at a time, yielding between
lists. The overview loads independently and never waits for the queue.
Only a complete refresh replaces a snapshot. A list-specific failure leaves
that list's cache intact and does not block other lists; a connection or
credential failure stops the pass.

The queue pauses when a task screen is opened or the app leaves the foreground,
cancels the active DAV read, and discards late responses. It resumes unfinished
work on return to the overview, and stops on sign-out. Open lists keep their
existing cache-first foreground refresh, which does not wait for the startup
pass. Reconnect and return to the foreground also refresh the open list
after queue replay, including when there were no pending edits.
This is not iOS background execution or periodic sync.

### Durable task edit queue (Phase 3.4, #77)

The queue stores task changes by server/account in SQLite, independent
of the read cache. Edits contain the exact edited VTODO and the
strong ETag of the original body. Only one change per task can be pending.
Replay verifies the list is still writable, then sends the original
`If-Match` in insertion order. Only a confirmed write or an exact
read-back removes its entry.
A conflict or unconfirmed write stops replay and leaves the pending
payload intact; replay never substitutes a newer ETag or retries
unconditionally. If replay gets HTTP 412, it reads the same resource once.
An exact full payload match confirms the intended state without another
write. A changed payload, including unknown properties or a server rewrite,
remains a conflict. A transient read-back failure keeps the entry retryable.

Basic editor fields can be saved to the queue when a cached task has a
strong original revision and the last known list permission allowed
editing. A network/timeout failure during an online edit can also queue
the edit. In a regular task list, queued creations and changes appear in
normal task rows and editor previews, without routine sync status.
Server snapshots and write revisions remain separate from those previews.
While the app is active, it syncs automatically on connection, on return to the foreground,
and after new changes enter the queue. Automatic and manual callers share
one in-flight replay per account. Transient connection and server failures
retry with bounded backoff; the open list refreshes after applied changes.
Conflicts are durable, block FIFO replay, and preserve local values in
an account-wide conflict section. A manual retry is available after a
sync failure that needs attention.
Discarding a conflict requires confirmation and never changes Nextcloud.
For a conflicting basic edit, **Compare with Nextcloud** locates the
current task by URL in a fresh list read, using the same body and revision
source as list refresh for owned or shared lists. It displays differences
in title, notes, priority, start, due and completion status. Applying selected local fields updates the conflicted
queue entry in place, using the reviewed server body and strong ETag.
Unselected fields and unknown properties come from that server body.
Replay remains conditional: a newer server change can trigger a new
conflict. Creation and deletion conflicts still use the discard flow.
Offline creation in a previously loaded writable list adds the exact
VTODO to the same queue with a stable task URL and no base ETag. Replay
checks current permissions and uses `If-None-Match: *`, never replacing
an existing resource. An ambiguous online create queues the same UID;
if the original PUT succeeded, the same exact read-back check can confirm it
without creating a duplicate. Completion and reopening of supported cached
tasks use the same revision-safe edit queue. The list shows queued
completion until sync or a conflict without replacing the cached server
body; a newer server revision takes precedence in the list. Pending
reminders stay scheduled until completion is confirmed by Nextcloud.
Confirmed offline deletion queues the original VTODO and strong ETag
for supported saved tasks in writable cached lists. The matching row is
hidden without altering the server snapshot. Replay checks a complete
server list for the original revision and linked subtasks before a
conditional `DELETE`; an already absent item is acknowledged only after
a successful list read. Conflicts preserve the deletion request for
review and show the task if it is still known. Reminder cleanup follows
server confirmation or a complete refresh, not queue insertion.
Offline recurrence changes and background replay are not included.

### Device-local reminders (#106)

The iOS task editor schedules an explicit, one-time local notification
independently of the task's due date or CalDAV alarms. iOS stores the
pending notification and replaces it when the same account/task reminder
is rescheduled. The editor reads pending requests from iOS when opened.
The identifier originally hashes the account and task URL. When a task
moves, a local SQLite binding tracks the new hashed task and list without
replacing or duplicating the notification. The notification heading
uses the task title at the time the reminder is saved, or **Untitled task**
if it is missing or blank. No credentials are included. iOS notification
settings control lock-screen visibility. The reminder panel explains
known iOS restrictions (disabled notifications, quiet delivery or
disabled Lock Screen alerts) and links to Settings. It cannot infer
whether iOS showed a particular reminder. Pending notifications keep their
original text after app updates or task renames until the reminder is
saved again. The native iOS picker selects a time in the device's current
time zone and schedules a fixed instant.

After Nextcloud confirms an in-app completion or deletion, iOS cancels
that task's pending reminder. Failed writes leave reminders alone; a
failed cancellation shows a separate warning. Reopening does not restore
the schedule. Completed tasks can remove an existing reminder but cannot
set one. Signing out clears pending task reminders on this iPhone for
the app's single-session install, including reminders saved by older
versions. Cleanup waits for in-flight reminder saves and does not
require Nextcloud connectivity. If cancellation fails, sign-out still
proceeds and the login screen warns that reminders may still ring.
After Nextcloud confirms trashing, deleting, or unsubscribing from a
list, the app cancels pending reminders with the matching hashed account
and list key. Older reminders lack this key and can only be matched to
tasks still known in the saved list snapshot. Restoring a list does not
recreate its reminders. On iOS, a complete server snapshot from the
startup pass or the task-list screen also reconciles reminders for tasks
completed or removed elsewhere. Untagged reminders can only be matched
to known tasks in the current or prior snapshot. Cached reads and failed
refreshes do not trigger reconciliation, and reminders saved since the
refresh started are kept. This does not poll in the background or
dismiss delivered notifications. The iOS app registers a foreground notification handler
at startup, before a task is opened. For scheduled task reminders it
requests a banner, Notification Center entry, and sound (subject to
iOS settings), without changing the app badge. The handler recognizes
both standalone IDs and the scoped IDs Expo Go passes at delivery time;
scheduled IDs and background presentation are unchanged. Recurring
reminders and remote push are not included.

## Data safety principles

- iCalendar `VTODO` data round-trips must preserve UIDs, unknown properties,
  and recurrence rules. Loss of user data is a defect, not a limitation.
- Credentials live in `expo-secure-store` (device keychain) only.
- No telemetry by default; HTTPS for all production traffic.
- Real-server integration tests are read-only by default. The optional
  create check is for a dedicated test account and never deletes data.

## Known constraints

- Background synchronization on iOS is best-effort; the OS controls when
  background tasks may run.
- Expo Go supports the subset of native modules shipped with the SDK;
  features needing extra native code require a development build (EAS).
- Native iOS builds require macOS (local or EAS Cloud); Linux-based CI can
  validate everything except actual iOS compilation.
