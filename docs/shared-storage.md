# Shared Storage releases

Prescription Tracker and TravelMapper use the same bucket, `ine-things.firebasestorage.app`. Firebase replaces its entire policy on each release. Use [storage.rules](../storage.rules) in this repository as the reviewed source for both apps. The release guard permits changes only inside the prescription match. Keep TravelMapper photos, shares, passports, shared helpers and the final denial byte for byte.

Both Firebase configs block direct Storage deploys. `npm run deploy` excludes Storage. Use scoped commands for other services. A hook here cannot stop another checkout or the Firebase console from publishing. Coordinate with [TravelMapper #2](https://github.com/ThisIsNoahEvans/TravelMapper/issues/2) and exclude Storage from TravelMapper deploys. A change to TravelMapper rules needs a coordinated review of the combined source and guard.

## Prepare a change

Use Node 24, the Firebase CLI, Java 21 and Google Cloud CLI application default credentials with access to the project. For an existing credential file, set `GOOGLE_APPLICATION_CREDENTIALS` in the shell. Keep credentials and access tokens out of logs and the repository.

1. Run `node scripts/storage-release.mjs check`. It reads the named bucket release and its immutable source. Record the current ruleset ID and timestamp. Compare the full live source in Firebase with the branch, including any changes since the last release.
2. For a policy change, pin the reviewed live ruleset ID in `base` in [the release script](../scripts/storage-release.mjs) in the same PR. If the live rules differ unexpectedly, reconcile the changes with both apps first. Never advance the pin just to silence a failure.
3. Run the rules job in [Checks](../.github/workflows/checks.yml) against the combined source. It covers both apps, the 5 MiB boundary, non-images, owner deletion, public reads and unmatched paths. Rerun `check` and include the scope of the difference in the PR.

## Release from merged main

Hold the deployment slot through verification. Coordinate a single writer for the bucket across both repositories and the console. The [Firebase Rules API](https://firebaserules.googleapis.com/$discovery/rest?version=v1) has no conditional release update. A second writer could still intervene between the last read and the update.

```sh
node scripts/storage-release.mjs check
node scripts/storage-release.mjs deploy
node scripts/storage-release.mjs check
```

If the sources match, the command makes no writes. Otherwise it validates the base and shared sections, creates and checks a draft, rereads the live version and timestamp immediately before publishing, then verifies the published ID and source. Record both IDs and the main commit. The final check must report a match. If a command fails after a write, inspect the current release before retrying.

Probe synthetic paths without a token. Expect HTTP 403 for prescription photos, private travel photos and unknown paths. A missing public share or passport should return 404. Keep authenticated writes and deletions in the emulators.

## Roll back a changed policy

Keep the slot and use the same merged revision that made the release. Pass the **new** ruleset ID printed at deployment, without the project prefix.

```sh
node scripts/storage-release.mjs rollback <new-ruleset-id>
```

Rollback checks that the live ID and source still match that deployment and the pinned previous policy preserves all shared sections. It restores the previous ruleset pointer and verifies the published source. Repeat the probes and reconcile main with a revert PR. If either app has published since, stop and prepare a reviewed correction based on the latest combined policy. Never restore a standalone rules file.
