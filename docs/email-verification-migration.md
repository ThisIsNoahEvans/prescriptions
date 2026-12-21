# Email verification: policy and rules migration

Tracks [#61](https://github.com/ThisIsNoahEvans/prescriptions/issues/61). Status: **clients and reminder job enforce verification; database and storage rules are unchanged.** The rules change below is a proposal that needs owner sign-off and a separate rollout.

## Why

Reminder emails contain medication names, supply counts and run-out dates. A password account can be registered with an address typed in error, and until this change the reminder job would email that address. Signing in proves the password, not ownership of the inbox.

## Policy

| Account | Web and iOS app | Reminder email | Data access under current rules |
| --- | --- | --- | --- |
| Password account, unverified (new or restored session) | Verification screen only: check again, resend, sign out, delete | Never sent. The job stops before it reads settings or prescriptions | Owner can still read and write (rules unchanged) |
| Password account, verified | Full app | Sent | Owner only |
| Google sign-in | Full app (Firebase marks the address verified) | Sent | Owner only |
| Disabled account | Signed out by Firebase | Never sent | None |

Where it is enforced in this repository:

- Reminder job: `reminderRecipient()` in `functions/src/reminderJob.ts` requires `emailVerified`, an address and an enabled account. Skips are logged only as aggregate counts.
- Web: `accountAccess()` in `src/utils/accountAccess.ts` and the gate in `src/App.tsx`. `EmailVerificationScreen` replaces the tracker. Nothing subscribes to prescriptions, categories or settings until the address is verified.
- iOS: `AccountAccess` in `ios/Core/Vault.swift` and `EmailVerificationView`. `FirebaseBackend` also refuses to act for an unverified owner.

### Previously unverified accounts

Accounts that registered before this change and never verified keep their data. Nothing is deleted. On their next visit they see the verification screen, and once they verify, the existing records appear unchanged. They can delete the account and its data from that screen at any time, without verifying first.

Open for owner sign-off before the rules phase:

1. The grace period between this release and the rules deploy. The proposal is 30 days.
2. Whether to email a verification link once to existing unverified accounts. The link contains no prescription data, but the address may still be wrong.
3. Whether to remove unverified accounts that have been inactive for a long period, such as 12 months, and how to give notice.

## Refreshing the session after verification

Verification happens in the browser or mail app, outside the session. The ID token a client already holds still says `email_verified: false` until it is refreshed.

- Web: `refreshAccountSession()` in `src/services/authService.ts` calls `user.reload()`, then `getIdToken(true)`. It never signs out and never recreates the Firestore client, so writes still queued in the client survive. The prescription listener is keyed on the verified UID, not on the `User` object, so the refresh does not re-subscribe. The verification screen also rechecks quietly when the tab regains focus.
- iOS: `AccountService.refresh()` reloads the user. On a `PERMISSION_DENIED` or `UNAUTHENTICATED` response, `FirebaseBackend` forces a token refresh before it treats a queued change as rejected, so a stale token does not lose a journal entry.

## Proposed rules (not deployed)

Ownership stays the base check. Reading and writing records also require a verified address. Deleting needs only ownership, so an unverified owner can still clean up through the verification screen.

```diff
 // firestore.rules
     function isOwner(userId) {
       return isAuthenticated() && request.auth.uid == userId;
     }
+
+    // Google sign-ins carry email_verified == true. Password accounts get it
+    // after the link is opened and the client refreshes its ID token.
+    function isVerifiedOwner(userId) {
+      return isOwner(userId) && request.auth.token.email_verified == true;
+    }

     match /users/{userId}/prescriptions/{prescriptionId} {
-      allow read: if isOwner(userId);
-      allow create: if isOwner(userId) && ...;
-      allow update: if isOwner(userId) && ...;
+      allow read: if isVerifiedOwner(userId);
+      allow create: if isVerifiedOwner(userId) && ...;
+      allow update: if isVerifiedOwner(userId) && ...;
       allow delete: if isOwner(userId);
     }
     // Same pattern for categories. Settings: change read and write to
     // isVerifiedOwner and add `allow delete: if isOwner(userId)`.
```

```diff
 // storage.rules
+    function isVerifiedOwner(userId) {
+      return isOwner(userId) && request.auth.token.email_verified == true;
+    }
     match /prescriptions/{userId}/{prescriptionId}/{fileName} {
-      allow read: if isOwner(userId);
-      allow write: if isOwner(userId) && <size and type checks>;
+      allow read: if isVerifiedOwner(userId);
+      allow write: if isVerifiedOwner(userId) && <size and type checks>;
       allow delete: if isOwner(userId);
     }
```

Rules are combined with OR, so the owner-only `allow delete` still lets an unverified owner delete, even though `write` (which covers delete) needs a verified address.

### Emulator test matrix

These tests must pass against the proposed rules before the deploy. They are **not yet written or run**: the Firebase emulators need Java 21, and the machine used for this change had only Java 11. Use the Auth, Firestore and Storage emulators with the `demo-prescriptions` project and synthetic accounts, as `ios/Scripts/test-cloud.sh` does.

| Case | Account | Operation | Expected |
| --- | --- | --- | --- |
| New account | Password, `email_verified: false` | Read, create or update own prescription, category, settings or photo | Denied |
| New account | Password, unverified | Delete own prescription, category, settings or photo | Allowed |
| Verified after registration | Same account after verification and a forced token refresh | Read and create own records | Allowed |
| Stale token | Verified account still holding its pre-verification token | Read own records | Denied until the token is refreshed, then allowed |
| Restored session | Verified account, new emulator client, persisted credentials | Read own records | Allowed |
| Google sign-in | `sign_in_provider: google.com`, `email_verified: true` | Read and write own records | Allowed |
| Existing records | Records created by an unverified owner under the current rules | Read after the owner verifies | Allowed, data unchanged |
| Cross-user isolation | Verified user B | Read, write or delete user A's records and photos | Denied |
| Signed out | No auth | Any operation | Denied |
| Field validation | Verified owner | Create a prescription with a missing required field | Denied (existing validation still applies) |

## Rollout

1. **This change (no rules change).** Web, iOS and the reminder job enforce verification. Watch the `skipped unverified` count in the `checkReorderDates` summary log. It holds aggregate counts only.
2. **Measure.** The owner counts unverified password accounts that hold data, using an Admin SDK script run locally. Report only the totals. Do not export addresses.
3. **Grace period.** Allow the agreed period for those accounts to verify. They already see the verification screen.
4. **Rules deploy.** Write and pass the emulator tests above. Then deploy the rules alone from `main`, with no other change: `firebase deploy --only firestore:rules,storage`. Do not deploy rules from a feature branch.
5. **Monitor.** Watch Firestore and Storage `PERMISSION_DENIED` rates and support reports for a week. To roll back, redeploy the previous `firestore.rules` and `storage.rules` from the last commit on `main`.
