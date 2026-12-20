# Native migration · #50

## Compatibility

Keep the existing site available. Add an iPhone Xcode project with SwiftUI and a Foundation core tested on the host. Use the Firebase Apple SDK with Google Sign-In when a private GoogleService-Info.plist is provided. Connect to the named prescriptions database only. Do not change production rules or migrate accounts. A fresh build with no configuration should support a complete independent on-device library. Never merge that library into a signed-in account automatically.

- Map the web fields in src/types.ts, including optional legacy fields, UTC date-only timestamps, fractional daily amounts, integer pack and initial quantities, distinct reorder buffer and reminder thresholds. Use the document ID as identity. Surface malformed data and read errors.
- Keep a protected, atomically saved local library and downsampled photos. Cloud snapshots use the SDK’s offline cache, separate listeners scoped to the active user and visible cached, pending and failed states. Only modify allowed fields in existing documents. Use atomic delivery appends with a unique event ID to avoid lost updates and preserve matching deliveries. Never replace a cloud log from a stale snapshot.
- Keep at most five photos under the existing per-user and per-prescription Storage paths, below 5 MiB each. Validate ownership when reading and removing. Show photo upload failure separately from a saved record. Clean up linked objects on deletion. Request recent sign-in before any irreversible account cleanup, include email settings, handle partial failures and preserve retry.
- Support creation, verification, reset, Google and email sign-in, linking and unlinking with a last-provider guard, authenticator enrollment and removal, MFA during sign-in and reauthentication, confirmed sign-out and deletion. Keep device reminders private, reschedule on changes and day boundaries, cancel on account change and surface permission or scheduling failures.

## Estimates

Treat web input dates as calendar days. Count today’s assumed use once and show full days left after today. Sum same-day arrivals before use, carry overlapping supply, ignore future deliveries until received and never deduct a shortfall from a new pack. Handle no stock, future starts, daylight saving, invalid data and fractional amounts explicitly. Label last covered day and overdue orders. Keep the existing 10-day fallback. The separate web email job can differ on edge cases. Do not make clinical recommendations.

## Native journeys and verification

Prescriptions sorted by urgency with search, category filters, quick delivery and detail history. Month calendar with delivery, reorder and run-out agenda. Settings for accounts, defaults, categories, local alerts and explicit sharing. Use system navigation, Dynamic Type and accessible status text. Exercise calculations, persistence, mappings, cloud errors and notification planning with synthetic records. Build and test the iOS app, inspect available simulator journeys and document external prerequisites. Council checks the plan, data and reliability layer, and complete native experience before handoff.
