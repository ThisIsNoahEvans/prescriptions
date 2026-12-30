# Email verification and existing accounts

[Issue #61](https://github.com/ThisIsNoahEvans/prescriptions/issues/61) covers reminder delivery, client access and the rules rollout.

## Policy

Existing accounts keep their UID, records and photos. There is no bulk mail, automatic deletion, data rewrite or exemption for older accounts. A password account can sign in, resend a verification link, check again or sign out. Until the address is verified the tracker stays closed. Google accounts follow the same verified claim check. An old open tab may need to load the new version to see the verification screen.

- The scheduler queries document paths, then checks the current Auth record before fetching settings or prescription fields. Missing, disabled and unverified recipients receive no reminder. Lookup errors skip that account. The next scheduled run uses the usual due and catch-up logic.
- Firestore and Storage require the owner's UID and a boolean `email_verified` claim for all tracker operations. Existing photo download links remain bearer links. This rollout does not rotate download tokens.
- On the web, check again or return to the tab after following the link. The client reloads the profile and refreshes the ID token in place. It keeps the Firebase app, Firestore client and UID. The iPhone client refreshes the token before starting sync after verification. The change reaches devices with their next app build.
- An unverified password owner who entered the wrong address can delete the account from the web verification screen. This permanently removes tracker data. The user must confirm with their password. The shared deletion dialog also waits for any second factor. The callable checks recent password authentication, the UID and the live unverified account. It clears only that UID's prescription photos and four tracker collections, returning no records. The browser holds the upload lock through cleanup, clears the local recovery entry after success and deletes the Auth account last. If interrupted, retry from the same account. Verified owners use Account Settings.

## Before release

Use synthetic accounts and the demo emulators. Run the checks in `.github/workflows/checks.yml`, including the rules job with the root, Functions and rules-test dependencies installed.

- The Functions mail test checks that no prescription details are loaded or messages queued until verification.
- The web session and emulator tests cover registration, restored credentials, stale tokens, a pending edit across refresh, legacy records, Google sign-in, and cross-user denial for records and photos.
- The cleanup tests check reauthentication, stale and mismatched claims, idempotent retries, Auth deletion order and isolation from a neighbouring UID.

## Staged release and rollback

1. From the merged main revision, record the current Hosting release, Functions revisions and both live ruleset IDs. Compare the deployed rules with the proposed files. Storage is shared with TravelMapper. Preserve all unrelated paths, including any newer changes, and stop if they differ. See [TravelMapper #2](https://github.com/ThisIsNoahEvans/TravelMapper/issues/2).
2. Deploy only the prescriptions Functions and verify both revisions are ready. Confirm the cleanup callable rejects an unauthenticated request. Never trigger the scheduled job as a smoke test.
3. Deploy Hosting separately. Verify the served bundle and service worker match the build, including the verification and retry screen.
4. Release the named database rules with `firebase deploy --only firestore:rules --project ine-things`, then the reviewed bucket rules with `firebase deploy --only storage --project ine-things`. Check the published source after each release. Keep the previous ruleset IDs for rollback. The pre-change repository Storage file lacks TravelMapper paths and is unsafe to use as a rollback.
5. Compare permission denials, cleanup failures and function errors with the pre-release window. Review aggregate skipped-account and send counts after the next scheduled run. Never log account addresses or prescription contents. If a release breaks access, restore the affected previous live ruleset or Hosting release immediately. For a reminder regression, pause the schedule before restoring an older revision that lacks verification.
