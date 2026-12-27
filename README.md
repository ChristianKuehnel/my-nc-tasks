# my-nc-tasks

[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)
[![CI](https://github.com/ChristianKuehnel/my-nc-tasks/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ChristianKuehnel/my-nc-tasks/actions/workflows/ci.yml)

An open-source, **offline-first iOS task app for Nextcloud**, with an interaction
model inspired by Apple Reminders. Tasks and lists are stored on your Nextcloud
server using **CalDAV / iCalendar `VTODO`** — no custom backend, no data silo.

This app is designed, implemented, and tested by AI coding agents, with human
direction and manual verification on a physical iPhone and a Nextcloud server.

> **Development status:** The app runs on a physical iPhone through Expo Go.
> Core list and task features are implemented. Offline work and foreground sync
> are usable today. A signed build is available as an open beta through
> TestFlight. Further resilience testing is planned; there is no public App
> Store release yet.

## Open beta test (TestFlight)

The app is in an open beta on TestFlight. Install the free **TestFlight** app
from the App Store, then join the beta with this link:

<https://testflight.apple.com/join/SGczGQAV>

TestFlight builds require a valid Apple ID and are subject to Apple's beta
distribution rules. Feedback and bug reports are welcome via
[GitHub issues](https://github.com/ChristianKuehnel/my-nc-tasks/issues).

## What works today

- **Nextcloud lists:** Browser-based sign-in with MFA support, owned and shared
  lists, list management and sharing, and Trash/Restore where the server
  supports it.
- **Tasks:** Create, edit, complete, reopen, and delete tasks; manage subtasks
  within a list; set notes, priority, and start and due dates; edit supported
  repeat rules. Today, Scheduled, All, and Important views group tasks across
  lists.
- **Offline work:** Open previously loaded lists. In writable lists, create
  tasks, edit supported fields, and complete, reopen, or delete supported cached tasks. Changes
  appear in the list and sync automatically when the app is active and
  reconnects. Conflicts preserve the local edit for review.
- **Local reminders:** Pick a date and time for a one-time reminder. iOS delivers
  it even offline and shows the task title according to your notification
  settings.

Automatic sync on reconnect and reminders have been confirmed on a physical
iPhone. See the [development guide](docs/development.md) for test procedures and
the [implementation plan](my-nc-tasks-implementation-plan.md) for remaining work.

## Development (Linux, no macOS required)

Use the Node.js version pinned in [`.node-version`](.node-version) and the pnpm
version pinned in [`package.json`](package.json). Use Corepack 0.36 or newer, or
mise; see the [setup instructions](docs/development.md#requirements).

```sh
./scripts/setup.sh    # provision tooling, install frozen dependencies, verify
./scripts/doctor.sh   # full environment diagnostics
./scripts/dev.sh      # start the Expo dev server
```

Quality gate (run before pushing; CI enforces it):

```sh
pnpm format          # auto-format the repository
pnpm check           # formatting, lint, type checking, and tests
```

See [docs/development.md](docs/development.md) for onboarding details.

## Running on a physical iPhone (Expo Go)

1. Install an **Expo Go** version that supports Expo SDK 58 on your iPhone.
2. With the iPhone on the same network as your computer, run `./scripts/dev.sh`.
   If you cannot use the same network, run `./scripts/dev.sh --tunnel` instead.
3. Scan the printed QR code with the iPhone camera and open the project in Expo Go.
4. Enter the base URL of your Nextcloud instance (for example
   `https://cloud.example.com`) and complete sign-in in the browser.

Code edits use Fast Refresh; press `r` in the Expo terminal to reload manually.

See [docs/development.md](docs/development.md#on-a-physical-iphone-expo-go)
for the full workflow.

## EAS Build and distribution

[`eas.json`](eas.json) defines a development-client profile, an internal
distribution profile, and a store distribution profile. A signed TestFlight
build runs on a physical iPhone. Native distribution requires Expo and Apple
Developer accounts; credentials stay outside this repository. See the
[EAS build guide](docs/development.md#eas-builds-and-distribution) for provisioning,
signing, and cost details.

See the [Privacy Policy](PRIVACY.md) for what the app stores and sends.

## Nextcloud

Authentication uses **Nextcloud Login Flow v2**, with the app credentials
stored in the iOS Keychain. List and task access respects Nextcloud permissions.
Sharing and Trash depend on server support. The
[compatibility notes](docs/development.md#phase-1-compatibility-and-verification)
record the checks performed against Nextcloud 35.0.3 and what remains unverified.

## Limitations

- Synchronization runs in the foreground. iOS background sync is planned.
  An offline cold start has not been verified in a standalone build.
- Offline changes to repeat rules are not supported. An unresolved sync
  conflict pauses the queue until it is addressed.
- Reminders are device-local and separate from due dates and CalDAV alarms.
  Changes on another device can affect a reminder only after a successful
  refresh on this iPhone.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md). All changes
go through pull requests against `main`; Conventional Commits and semantic
versioning are used, with squash merges for a clean history.

- Code of conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- Security policy: [SECURITY.md](SECURITY.md)

## License

[Apache License 2.0](LICENSE) — see [NOTICE](NOTICE).
