# Prescription Tracker

Track deliveries and estimate when to reorder your prescriptions on the web or on an iPhone.

The [native iPhone app](ios/README.md) runs on iOS 18 and later. It can use an existing Firebase account or keep a separate library on one phone. The web app uses React, TypeScript and Firebase.

## About the estimates

This project is in active development. **Do not rely on it for medical needs.** Counts and dates depend on the quantities and daily use you enter. Check the actual pack before you order. Data accuracy and permanence cannot be guaranteed.

The web app, the reminder emails and the iPhone app work out stock the same way:

- Start dates and delivery dates are calendar dates, so daylight saving changes and time zones do not shift them.
- A delivery counts from its date, before that day's dose. A delivery dated after today does not count yet.
- A corrected delivery counts with its new date and quantity. A removed delivery does not count.
- Optional scheduled dose changes (for example, 2 a day for a week, then 1 a day) take effect on their calendar dates and drive stock, run-out dates, and reminders.
- Nothing is used before the start date. Days with no stock left do not use up a later delivery.
- Counts are after today's dose. The reorder date is the last covered day minus the prescription's delivery time (10 days unless set).

"Today" is your device's date in the web app. Reminder emails are sent at 09:00 UTC and use that day's UTC date. That is the same as your local date anywhere from UTC−9 to UTC+14. The web app and the reminder job share the same code for this arithmetic (`src/utils/supplyMath.ts`, `src/utils/civilDay.ts` and `src/utils/deliveryCorrections.ts`, copied into `functions/src/utils/`).

The default reminder falls 10 working days before the last covered day. A reminder value of 10 skips weekends and bank holidays in England and Wales, including substitute days. All other values and delivery times count calendar days. For example, if the last covered day is 5 January 2027, the reminder falls on 17 December 2026.

The email job and iPhone alerts refresh the public [GOV.UK bank holiday calendar](https://www.gov.uk/bank-holidays.json) without sending prescription or account data. The phone keeps the last downloaded dates. If the feed is unavailable and there is no cached calendar, both use bundled dates for 2025 through 2029. Outside the available dates only weekends are excluded.

Each reorder reminder is sent once, on the day its threshold falls on. If that day's run was missed, or you add a prescription that is already inside its threshold, the next run sends it. Only the most urgent reminder due is sent. A delivery that moves the run-out date starts the reminders again.

A separate email is sent once on the run-out day if no delivery is logged that day. If that day's run was missed, the next run within seven days sends it, unless a delivery has been logged since.

## Expiry dates

Set an optional expiry date when adding a prescription, or change or clear it from the web card or iPhone editor. It appears in the tracker calendar even for as-needed prescriptions. Logging a delivery leaves this date unchanged. Update it when the expiry changes.

The daily email job sends one warning per expiry date, starting seven days before expiry and catching up through the date itself. With local iPhone alerts enabled, the phone schedules reminders a week before and on the expiry date. The date has no effect on stock estimates or reorder reminders.

## Logging a pharmacy delivery

On the web, **Log pharmacy delivery** (shown once you have two or more prescriptions) records one collection for several of them. Pick the date, tick what you collected, change any quantities, then check the list before saving. Each prescription gets its own delivery.

If some do not save, the window lists them and **Retry** sends only those, without logging anything twice. They are kept while the page stays open, even if you close the window.

## Pausing a prescription

Choose **Pause tracking** on a daily prescription’s card or in its iPhone details. The count already includes today’s dose. Pausing holds that count and stops reminders, including expiry alerts. The recorded expiry date stays on the calendar. Deliveries and corrections still update stock, and your notes, photos, orders and history stay with the prescription.

**Resume tracking** restores reminders with your saved settings. Daily deductions restart the next day using the dose scheduled for that date. Pausing and resuming on the same date leaves the estimate unchanged.

Each change appends a date at UTC midnight to `pauseLog`. An odd number of dates means tracking is paused. Older apps ignore this field. Account changes take effect on other devices when they sync, so open the updated iPhone app to refresh local notifications.

## Placed orders

**Mark as ordered** on a prescription records the day you ordered it. Until the delivery arrives, the card shows the order in place of the reorder prompt, and reorder reminders stop. The run-out reminder is still sent. You can change the order date or cancel the order.

A delivery logged after you mark the order, and dated on or after the order date, completes it. If none is logged within the prescription's delivery time, the order shows as not logged yet and reorder reminders start again.

Each prescription keeps its latest order as `order`: the `date` and `logCount`, the length of `supplyLog` when it was marked. Older versions of either app ignore it. The rules are in `src/utils/purchaseOrder.ts` (copied into `functions/src/utils/`) and `ios/Core/Supply.swift`.

## Finding a prescription

Both apps can search names, categories and notes, show one category or only what is due to order, and sort by order date, name or most recently added. On the web the controls sit above the list. On the iPhone, search is under the title and the rest is in the **Filter and Sort** menu.

## Correcting a delivery

After you log a delivery, **Undo** stays on screen for ten seconds. To fix an older one, open **View Logs** on the web, or tap the delivery under **Delivery history** on the iPhone. You can change its date and quantity or remove it.

The log keeps what was first entered. Each prescription has two lists that only grow: `supplyLog` holds the deliveries as logged, and `supplyCorrections` holds later fixes. A correction names the delivery (`deliveryId`), its new `date` and `quantity` (0 if removed) and when it was made (`correctedAt`). The last correction for a delivery wins. `deliveryId` is the delivery's `eventId`, or `legacy-<position in supplyLog>` for older entries without one.

If another device changed the same delivery first, the correction is not saved and you are asked to check the log. Older versions of either app ignore `supplyCorrections` and show the original values.

## Development

The web app is in the repository root and the Cloud Functions are in `functions/`. Each has its own `package.json`.

You can install with npm or Bun. Each directory commits a lockfile for both, and they resolve to the same versions. Install without changing the lockfile:

```sh
npm ci                                  # or: bun install --frozen-lockfile
npm run build                           # or: bun run build

cd functions
npm ci                                  # or: bun install --frozen-lockfile
npm run build                           # or: bun run build
```

Firebase runs `npm --prefix "$RESOURCE_DIR" run build` before uploading Functions. Keep npm available even if you install with Bun. Bun can treat `--prefix` as a request to run the existing entry point and leave stale JavaScript in `functions/lib`.

Cloud Build also uses npm. The upload excludes `functions/bun.lock` because the Bun buildpack rejects the package.

When you change dependencies, update `package-lock.json` with npm first. Dependabot reads that file. Then rebuild `bun.lock` from it in the same directory:

```sh
npm install <package>
rm bun.lock && npx bun@1.2.23 install --lockfile-only
```

Bun migrates `bun.lock` from `package-lock.json` when no `bun.lock` exists, so both files keep the same versions. The committed files use lockfile format 1, which Bun 1.2 writes. Bun 1.4 and later write format 2, and Bun 1.3 and older ignore that format, so a frozen install with them fails. Pin the Bun version as shown, or upgrade every machine that deploys to Bun 1.4 or later before you commit a format 2 lockfile.

## Checks on pull requests

GitHub Actions (`.github/workflows/checks.yml`) runs on every pull request and every push to `main`. It needs no secrets and deploys nothing.

- Web, on Node 24: `npm ci`, `npm run lint`, `npm run build`, `npm test`.
- Functions, on Node 22: `npm ci`, `npm run build`, `npm test` in `functions/`.
- Firestore on Linux uses Java 21 and Firebase CLI 15.32.1 to run the static rules checks, the rules emulator suite and all `tests/*.emulator.ts` integration tests against demo projects. The web tests use the Auth, Firestore and Storage emulators together. The Auth emulator supports phone MFA, so the tests check that sign-in pauses for a second factor. They cannot verify authenticator codes.
- A Linux job compares the proposed merge with its base, or the pushed commit with the previous tip of `main`. Only changes under `ios/` start a macOS runner for `swift test` and an unsigned iPhone simulator build.

The tests need an official Node build of 23.6 or later for the web app, or 22.18 or later for the Functions. Some Linux distribution packages of Node cannot run TypeScript and fail with `ERR_UNKNOWN_FILE_EXTENSION`.

## Releasing the web app

For verification changes, follow the [email verification rollout](docs/email-verification-migration.md). TravelMapper uses the same Storage bucket. Follow the [shared Storage release and rollback procedure](docs/shared-storage.md) for any change to its rules. `npm run deploy` excludes Storage.

The build writes `dist/sw.js` from the template in `service-worker/`. It lists the release's files and their hashes, so browsers pick up each new release without any manual version change. Page loads go to the network first. The stored copy is only used offline, and it always holds the files of a single release. `npm run dev` does not register a service worker.

An app that is already open looks for a new release when it returns to the foreground. If the new release has replaced the files the page runs, it shows **New version ready** with a **Refresh** button. It never reloads by itself.

Build with the `VITE_FIREBASE_*` values in `.env`, then deploy Hosting only:

```sh
npm run build
firebase deploy --only hosting --project ine-things
```

If the release writes a new field, deploy the Firestore rules first, or the web app's writes are refused:

```sh
firebase deploy --only firestore:rules --project ine-things
```

## Deploying the Functions

The `ine-things` Firebase project also hosts functions that belong to other apps. Those use the `default` codebase. This repo sets `"codebase": "prescriptions"` in `firebase.json`, so a deploy from here only compares, updates or deletes this repo's functions. Do not remove that setting: without it, a deploy offers to delete the other apps' functions, and `--force` deletes them without asking.

From the repository root:

```sh
firebase deploy --only functions:prescriptions --project ine-things
```

To deploy one function, use `functions:prescriptions:checkReorderDates`. The older form `functions:checkReorderDates` looks in the `default` codebase and no longer matches anything here.

## Naming

Suggestions for a better name are welcome in GitHub Issues.
