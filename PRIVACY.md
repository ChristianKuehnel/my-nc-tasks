# my-nc-tasks Privacy Policy

## Nextcloud and data on your iPhone

my-nc-tasks connects directly to the Nextcloud server you choose. It opens that
server's sign-in page in your browser and uses the app password issued by
Nextcloud to read and synchronize lists, tasks, and changes you make. If you
manage list sharing, the app sends the search and sharing requests to that
same server. The project does not run a separate server for this data. Your
Nextcloud provider's privacy and retention policies apply to data it receives.

The app stores the server address, login name, and app password in the iOS
Keychain. It caches lists and tasks and saves pending offline changes in a
local SQLite database. Local reminders are scheduled on the iPhone and may
show the task title according to your iOS notification settings. The app does
not use a remote push service for these reminders.

Signing out removes saved sign-in credentials and attempts to cancel pending
task reminders. It does not erase the offline database or remove data from
Nextcloud. To remove the app's local database, delete the app from your iPhone
rather than offloading it. You can revoke the app password and manage
server-side data in Nextcloud.

## Distribution, diagnostics, and feedback

The app has no advertising, advertising tracking, or separate analytics SDK.
Expo EAS is used to build the app. Builds made with Expo Update disabled
receive new versions through TestFlight or the App Store, without contacting
Expo for updates at runtime. Apple operates those services and may provide
crash reports, diagnostics, or feedback according to your settings and
[Apple's privacy policy](https://www.apple.com/legal/privacy/).

The **Send feedback on GitHub** link opens the project's public issue form.
The app does not attach credentials, task contents, or logs. If you submit
feedback on GitHub, the information you choose to post is governed by
[GitHub's privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

### Earlier TestFlight build: 0.1.0 (build 1)

The initial TestFlight build uses Expo Update. When it checks for updates,
Expo receives the IP address, a random installation identifier, and technical
information about the build and update. After a launch failure, a short error
message and failed update identifiers may also be sent. Expo uses this data
for update delivery, usage measurement, and diagnostics. Expo says it retains
the launch error text in raw request logs for three days and does not use
this data for advertising or tracking. See
[Expo Update's privacy disclosures](https://docs.expo.dev/eas-update/store-privacy-declarations/).

## Contact

For general questions about this policy, contact the project maintainers
through [GitHub Issues](https://github.com/ChristianKuehnel/my-nc-tasks/issues).
Issues are public; do not include credentials, task contents, or personal
information.
