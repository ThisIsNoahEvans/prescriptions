# Native migration · #50

## Compatibility

Keep the existing site available. Add an iPhone Xcode project with SwiftUI and a Foundation core tested on the host. Use the Firebase Apple SDK with Google Sign-In when a private GoogleService-Info.plist is provided. Connect to the named prescriptions database only. Do not change production rules or migrate accounts. A fresh build with no configuration should support a complete independent on-device library. Never merge that library into a signed-in account automatically.

- Map the web fields in src/types.ts, including optional legacy fields, UTC date-only timestamps, fractional daily amounts, integer pack and initial quantities, distinct reorder buffer and reminder thresholds. Use the document ID as identity. Surface malformed data and read errors.
- Keep a protected, atomically saved local library and downsampled photos. Cloud snapshots use the app’s protected offline store, separate listeners scoped to the active user and visible cached, pending and failed states. Only modify allowed fields in existing documents. Use atomic delivery appends with a unique event ID to avoid lost updates and preserve matching deliveries. Never replace a cloud log from a stale snapshot.
- Keep at most five photos under the existing per-user and per-prescription Storage paths, below 5 MiB each. Validate ownership when reading and removing. Show photo upload failure separately from a saved record. Clean up linked objects on deletion. Request recent sign-in before any irreversible account cleanup, include email settings, handle partial failures and preserve retry.
- Support creation, verification, reset, Google and email sign-in, linking and unlinking with a last-provider guard, authenticator enrollment and removal, MFA during sign-in and reauthentication, confirmed sign-out and deletion. Keep device reminders private, reschedule on changes and day boundaries, cancel on account change and surface permission or scheduling failures.

## Estimates

Treat web input dates as calendar days. Count today’s assumed use once and show full days left after today. Sum same-day arrivals before use, carry overlapping supply, ignore future deliveries until received and never deduct a shortfall from a new pack. Handle no stock, future starts, daylight saving, invalid data and fractional amounts explicitly. Label last covered day and overdue orders. Keep the existing 10-day fallback. The separate web email job can differ on edge cases. Do not make clinical recommendations.

## Native journeys and verification

Prescriptions sorted by urgency with search, category filters, quick delivery and detail history. Month calendar with delivery, reorder and run-out agenda. Settings for accounts, defaults, categories, local alerts and explicit sharing. Use system navigation, Dynamic Type and accessible status text. Exercise calculations, persistence, mappings, cloud errors and notification planning with synthetic records. Build and test the iOS app, inspect available simulator journeys and document external prerequisites. Council checks the plan, data and reliability layer, and complete native experience before handoff.

## Decisions after the first review

Use Firestore's memory cache only. Keep the last confirmed records and the pending operations together in an atomic, file-protected store per Firebase project and UID, excluded from backup. Use a separate on-device store. Apply the pending operations to the confirmed version for display. An error or cached empty result must never replace good data. Persist an operation before submitting it, keep its identity across retries and verify server results on reconnect. Never treat local snapshot echoes as server success. Failed operations have retry and discard controls. Detach listeners, guard callbacks with session identity, remove notifications and clear the account cache on voluntary sign-out. Block voluntary sign-out while there is unsent work. If a session expires or is revoked, detach listeners and hide the account immediately. Preserve its protected store and resume pending operations only when the same project and UID sign in again. Offer explicit discard. Remove the protected store on confirmed account deletion. No persistent Firestore or downloaded image cache needs clearing.

Create a document with integer packSize and startSupply, a fixed createdAt and the required supplyLog and photoUrls arrays, even when empty. Omit empty email thresholds. On retry, use a transaction to create only if absent. Never replace an existing document or its delivery history. Use separate single-field edits for notes, categoryId, emailThresholds and reorderBufferDays. Name, pack size, daily use and initial amounts and date remain fixed in the cloud. Use the allowed categories fields and handle missing IDs as uncategorised. Avoid the overly broad combined-key rule tracked in #54. Use an atomic append with a stable event ID. Test identical deliveries and retries. A stale open website can still overwrite a simultaneous delivery until #51 lands.

Write a deterministic object path and protected JPEG payload to durable storage before starting an upload. Set image/jpeg, strip metadata, limit to five images strictly below 5 MiB each and write only the SDK download URL to the web field. Recover in-progress uploads on restart. Validate bucket, owner and prescription before any download or cleanup. Retry cleanup without relying on listing Storage. Keep private URLs, credentials and images out of logs and exports. The native OAuth client, reversed URL scheme and matching bundle ID come from the local Firebase configuration.

### Calendar examples

Use Gregorian UTC components for stored web dates and the phone's local date for today. Subtract calendar day numbers with sign, including across both DST changes. Label the web email estimate separately in the app until #53 is addressed. All examples use synthetic records.

| Situation | iPhone | Existing web or email behaviour |
| --- | --- | --- |
| Start 1 May, 10 tablets, one daily, checked 3 May | 7 after today, last day 10 May | Same |
| Same pack starts 5 May, checked 3 May | 10 before start, last day 14 May | 7 left from counting backwards |
| Start 1 May, 2 tablets, 10 due 8 May, checked 2 May | 0 left, last day 2 May | 10 left before arrival |
| Same pack arrives 8 May, checked 8 May | 9 left, last day 17 May | 4 left from charging the gap |
| Start 1 May, 3 tablets, use 0.1 per day | 30 full days, last day 30 May | Binary division can lose a day |
| Start on a spring clock-change Sunday, checked Monday, one daily | Two days charged through Monday | Web can count one day |
| UTC midnight 1 May viewed in Los Angeles | Entered day stays 1 May | Browser can show 30 April |

Resolve reminders using a prescription override, then account defaults, then [10]. Accept 1–10 distinct positive offsets for an override. Deduplicate legacy lists and drop invalid offsets before applying the fallback. Email processing is independent and can omit simultaneous records until #52 is resolved. Schedule generic local notifications ahead of time at the selected wall-clock time for reminder offsets, reorder and last covered days. Coalesce collisions, prioritise imminent dates and show scheduling limits. Refresh on foreground, local day or timezone change and edits. Do not rely on being awake at midnight. Test multiple prescriptions on the same day.
