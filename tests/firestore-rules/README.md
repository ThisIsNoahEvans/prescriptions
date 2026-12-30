# Firestore rules tests

These tests run `firestore.rules` from the repository root in the local Firestore emulator. They use synthetic users (`alice`, `bob`) and made-up prescriptions under the `demo-prescriptions-rules` project, so they never touch a real Firebase project.

They check that:

- each supported web and iOS update succeeds: a delivery append (with or without `eventId`), a delivery correction, photo URLs, `categoryId`, `notes`, `emailThresholds` and `reorderBufferDays`, including clearing optional fields and editing records with legacy fields;
- pause and resume append one UTC calendar date to `pauseLog` without overwriting earlier changes, including on a same-day resume;
- creates and settings writes with every supported field succeed, and fail with unknown fields, a non-empty `supplyLog` or malformed values;
- name, pack size, category, notes and reorder and email settings can change together, but cannot be bundled with history or schedule changes or given invalid values;
- other users and signed-out clients cannot read or write a user's records.

## Run

You need the Firebase CLI (`firebase`), Node.js 22 or newer and a JDK the CLI accepts. Firebase CLI 16 and its Firestore emulator 1.23 require JDK 25 or newer, as used by the [iOS cloud tests](../../ios/README.md#checks). CI pins Firebase CLI 15.32.1 and uses JDK 21 for the rules tests.

```sh
cd tests/firestore-rules
npm install
npm test
```

`npm test` starts the Firestore emulator from the repository root, so it uses the same `firebase.json` and `firestore.rules` as a deploy. It does not deploy anything.

`npm run test:static` needs only Node.js. It checks that the rules file is balanced, that every helper it calls exists, and that update rules use explicit `hasOnly()` key sets rather than the `hasAll()` pattern from #54. It is a quick guard, not a substitute for the emulator suite.
