# Roadmap

Status legend (kept truthful — never label work "complete" from generated code alone):

- `planned` — not started
- `in progress` — a branch/PR is actively being worked on
- `implemented; automated tests passed` — code and tests exist and pass
- `awaiting manual device/server verification` — automated checks pass, real-device or real-server validation pending
- `awaiting review/merge` — PR open
- `merged and verified` — merged into `main` and verified
- `blocked` — cannot proceed; dependency described

## Phase 0 — Bootstrap, tooling, CI, iPhone Hello World (mandatory gate)

| Item | Description                                                                                                                   | Status                                |
| ---- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| 0.1  | Repository bootstrap and governance (LICENSE, NOTICE, AGENTS, docs, templates)                                                | merged and verified                   |
| 0.2  | Reproducible Linux/agent development environment (Expo SDK 58, pinned Node/pnpm, scripts)                                     | merged and verified                   |
| 0.3  | Automated code quality, static analysis and tests (Prettier, ESLint, TS strict, Jest, coverage, Dependabot, pre-commit hooks) | merged and verified                   |
| 0.4  | GitHub Actions CI and build validation (frozen installs, quality checks, expo-doctor, CodeQL)                                 | merged and verified                   |
| 0.5  | Minimal interactive Hello World app on a physical iPhone via Expo Go                                                          | merged and verified                   |
| 0.6  | EAS build/release pipeline smoke test (config + workflow; native build gated by credentials)                                  | implemented; automated tests passed\* |

\* **0.6 note:** `eas.json` (three profiles) and the manually triggered smoke-build
workflow are in place and validated against the official `@expo/eas-json` schema.
The native iOS build/install step of the Phase 0 gate was **explicitly waived by
the user on 2026-11-19** (no Expo/Apple credentials available in this
environment). Limitations at the time: no signed native binary had been
installed or launched; Expo Go remained the day-to-day development path. The
EAS configuration and workflow are ready for use as soon as credentials exist
(set `EXPO_TOKEN` repo secret → run the "EAS smoke build" workflow). Signed
native builds arrived later; see the Phase 4 notes.

**Phase 0 hard gate:** no Phase 1 work until items 1–6 of the plan's gate are met
(public repo + PR workflow, green Linux setup/doctor/CI, human-verified Hello World
on a physical iPhone via Expo Go, and EAS smoke test installed on-device **or
explicitly waived by the user**).

**Gate state: SATISFIED (2026-11-20).** Public repo + PR workflow done;
Linux setup/doctor/CI green; the user confirmed the Hello World app on a
physical iPhone via Expo Go (greeting visible, counter increments, Fast
Refresh works); EAS native build **waived by the user** (see 0.6 note).
Phase 1 may proceed.

## Phase 1 — Nextcloud authentication, discovery, lists, sharing

| Item | Description                                                                 | Status              |
| ---- | --------------------------------------------------------------------------- | ------------------- |
| 1.1  | Nextcloud Login Flow v2 (browser login, polling, SecureStore sessions, MFA) | merged and verified |
| 1.2  | CalDAV discovery (principals, calendar home, VTODO calendars, permissions)  | merged and verified |
| 1.3  | List browsing and create (owned + shared, empty/loading/error states)       | merged and verified |
| 1.4  | Rename / delete / unsubscribe (safe, permission-aware)                      | merged and verified |
| 1.5  | List sharing (Nextcloud DAV sharing extensions, capability detection)       | merged and verified |
| 1.6  | Phase 1 integration hardening (e2e paths, compatibility matrix)             | merged and verified |
| 1.7  | Task-list trash and restore (server trash, deleted-lists view)              | merged and verified |

Verification covered a physical iPhone and Nextcloud 35.0.3. Other server
versions, group sharing, and servers without the sharing extension are not
confirmed; see the
[compatibility matrix](development.md#phase-1-compatibility-and-verification).

## Phase 2 — Task operations and Reminders-inspired UI

| Item | Description                                                                    | Status              |
| ---- | ------------------------------------------------------------------------------ | ------------------- |
| 2.1  | VTODO parsing/serialization (safe round-trips, unknown properties, recurrence) | merged and verified |
| 2.2  | Basic task CRUD (create, edit, complete/reopen, delete, conditional writes)    | merged and verified |
| 2.3  | Task metadata (title, notes, due/start, priority, completion)                  | merged and verified |
| 2.4  | Subtasks and task moves (VTODO hierarchy, cross-list moves)                    | merged and verified |
| 2.5  | Recurrence (edit where safe; preserve unsupported rules)                       | merged and verified |
| 2.6  | Reminders-inspired list/task UI (navigation, quick add, swipe actions, themes) | merged and verified |
| 2.7  | Smart views and sorting (Today, Scheduled, All, Important — local filters)     | merged and verified |

Remaining follow-ups: drag-and-drop ordering, offline group moves, and
cross-list relationship discovery. Per-list sort options are an open
enhancement ([#186](https://github.com/ChristianKuehnel/my-nc-tasks/issues/186));
task search is
[#205](https://github.com/ChristianKuehnel/my-nc-tasks/issues/205).

## Phase 3 — Offline persistence, conflict-safe sync, notifications

| Item | Description                                                                  | Status              |
| ---- | ---------------------------------------------------------------------------- | ------------------- |
| 3.1  | SQLite schema/migrations (lists, tasks, ETags, sync cursor, pending ops)     | merged and verified |
| 3.2  | Offline-first repository/UI (local reads and immediate local edits)          | merged and verified |
| 3.3  | Synchronization engine (full/incremental, sync tokens, ETags, retry/backoff) | merged and verified |
| 3.4  | Mutation queue and conflict resolution (no silent overwrites)                | merged and verified |
| 3.5  | Local notification scheduling (reminders offline, restart reconciliation)    | merged and verified |
| 3.6  | Offline and resilience testing (airplane mode, restart, failure injection)   | planned             |

Device verification is still pending for merged changes in 3.4/3.5:
reminder cleanup on
[sign-out](https://github.com/ChristianKuehnel/my-nc-tasks/issues/120) and
[list removal](https://github.com/ChristianKuehnel/my-nc-tasks/issues/122),
[reminder reconciliation](https://github.com/ChristianKuehnel/my-nc-tasks/issues/124),
[local task previews](https://github.com/ChristianKuehnel/my-nc-tasks/issues/137),
and [offline deletion](https://github.com/ChristianKuehnel/my-nc-tasks/issues/151).
Test procedures live in the
[development guide](development.md#queued-edits-phase-34-77). The next
implementation work is the resilience suite (reconnect conflicts, interrupted
replay);
[#171](https://github.com/ChristianKuehnel/my-nc-tasks/issues/171) tracks a
missing-reminder-after-move investigation.

## Phase 4 — iOS background operation and production distribution

| Item | Description                                                                       | Status                              |
| ---- | --------------------------------------------------------------------------------- | ----------------------------------- |
| 4.1  | Background task integration (Expo BackgroundTask, non-overlap)                    | planned                             |
| 4.2  | Native iOS validation (physical-device development build, best-effort background) | awaiting manual device verification |
| 4.3  | Distribution and production builds (EAS, TestFlight, release conventions)         | in progress                         |
| 4.4  | Release quality audit (security, a11y, performance, regression, docs)             | planned                             |

\* **4.2 note:** a signed TestFlight build (version 0.2.0) was verified on a
physical iPhone. An offline cold start and best-effort background execution
remain unverified; they require a standalone development build.

\* **4.3 note:** the TestFlight build runs as an open beta. App Store
submission is tracked in
[#134](https://github.com/ChristianKuehnel/my-nc-tasks/issues/134). Native
signing and submission steps require explicit user approval.
