// Firestore security rules tests for issues #54 and #70.
// Run with `npm test` in this directory (JDK 25+ and the Firebase CLI required).
// All data is synthetic; the demo- project ID keeps the emulator offline.
import { after, before, beforeEach, describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  arrayUnion,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  runTransaction,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';

const PROJECT_ID = 'demo-prescriptions-rules';
const RULES = readFileSync(fileURLToPath(new URL('../../firestore.rules', import.meta.url)), 'utf8');

const ALICE = 'alice';
const BOB = 'bob';
const RX = 'rx-1';
const LEGACY_RX = 'rx-legacy';
const CATEGORY = 'cat-1';
const LEGACY_CATEGORY = 'cat-legacy';

const day = (iso) => Timestamp.fromDate(new Date(`${iso}T00:00:00Z`));
const CREATED = Timestamp.fromDate(new Date('2026-01-01T09:30:00Z'));
const WEB_DELIVERY = { date: day('2026-02-01'), quantity: 28 };
const IOS_DELIVERY = { eventId: 'evt-ios-1', date: day('2026-03-01'), quantity: 56 };
const CORRECTION = {
  correctionId: 'fix-1', deliveryId: 'legacy-0', date: day('2026-02-02'), quantity: 14,
  correctedAt: Timestamp.fromDate(new Date('2026-02-03T10:15:00Z')),
};
const REMOVAL = { ...CORRECTION, correctionId: 'fix-2', quantity: 0 };
const DOSE_CHANGE = { effectiveDate: day('2026-01-08'), dailyDose: 1 };
const photo = (n) =>
  `https://firebasestorage.googleapis.com/v0/b/demo-prescriptions.appspot.com/o/prescriptions%2Falice%2Frx-1%2Fphoto-${n}.jpg?alt=media`;

// A record as the current web and iOS clients create it.
const prescription = () => ({
  name: 'Example tablets',
  packSize: 28,
  dailyDose: 1,
  startDate: day('2026-01-01'),
  startSupply: 28,
  supplyLog: [WEB_DELIVERY],
  photoUrls: [],
  createdAt: CREATED,
  categoryId: CATEGORY,
  notes: 'Take with food',
  emailThresholds: [10, 5],
  reorderBufferDays: 10,
});

// An older record: no supplyLog, photoUrls or optional fields, a fractional
// dose and an unknown field that updates must leave untouched.
const legacyPrescription = () => ({
  name: 'Legacy capsules',
  packSize: 30,
  dailyDose: 0.5,
  startDate: day('2025-06-01'),
  startSupply: 30,
  createdAt: CREATED,
  legacyReminderEmail: true,
});

const category = () => ({ name: 'Morning', color: '#3B82F6', createdAt: CREATED });
const legacyCategory = () => ({ name: 'Old group', createdAt: CREATED });

let env;

const db = (uid) => env.authenticatedContext(uid, { email_verified: true }).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const rxRef = (store, id = RX, owner = ALICE) => doc(store, 'users', owner, 'prescriptions', id);
const catRef = (store, id = CATEGORY, owner = ALICE) => doc(store, 'users', owner, 'categories', id);
const settingsRef = (store, owner = ALICE) => doc(store, 'users', owner, 'settings', 'email');
const doseLogRef = (store, id = 'rx-1_2026-02-01_1900', owner = ALICE) =>
  doc(store, 'users', owner, 'doseLogs', id);

const doseLog = () => ({
  prescriptionId: RX,
  prescriptionName: 'Example tablets',
  date: '2026-02-01',
  scheduledTime: '19:00',
  status: 'taken',
  loggedAt: CREATED,
});

async function readAsAdmin(ref) {
  let data;
  await env.withSecurityRulesDisabled(async (ctx) => {
    data = (await getDoc(ref(ctx.firestore()))).data();
  });
  return data;
}

before(async () => {
  env = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules: RULES } });
});

after(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const store = ctx.firestore();
    await setDoc(rxRef(store), prescription());
    await setDoc(rxRef(store, LEGACY_RX), legacyPrescription());
    await setDoc(catRef(store), category());
    await setDoc(catRef(store, LEGACY_CATEGORY), legacyCategory());
    await setDoc(settingsRef(store), { defaultEmailThresholds: [10] });
    await setDoc(doseLogRef(store), doseLog());
  });
});

describe('prescriptions: supported owner updates succeed', () => {
  test('web delivery log rewrites supplyLog with one appended entry', async () => {
    const entry = { date: day('2026-02-28'), quantity: 28 };
    await assertSucceeds(updateDoc(rxRef(db(ALICE)), { supplyLog: [WEB_DELIVERY, entry] }));
  });

  test('new deliveries respect the iPhone quantity limit', async () => {
    const ref = rxRef(db(ALICE));
    await assertSucceeds(updateDoc(ref, { supplyLog: arrayUnion({ ...WEB_DELIVERY, quantity: 1000000 }) }));
    await assertFails(updateDoc(ref, { supplyLog: arrayUnion({ ...IOS_DELIVERY, quantity: 1000001 }) }));
  });

  test('oversized history stays readable, editable and correctable', async () => {
    const oversized = { ...WEB_DELIVERY, quantity: 1000001 };
    await env.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(rxRef(ctx.firestore()), { supplyLog: [oversized] });
    });
    const ref = rxRef(db(ALICE));
    await assertSucceeds(getDoc(ref));
    await assertSucceeds(updateDoc(ref, { notes: 'Check pack size' }));
    await assertSucceeds(updateDoc(ref, { supplyCorrections: arrayUnion(CORRECTION) }));
    await assertSucceeds(updateDoc(ref, { supplyLog: arrayUnion(IOS_DELIVERY) }));
    const saved = (await getDoc(ref)).data();
    if (saved.supplyLog[0].quantity !== oversized.quantity) throw new Error('original delivery changed');
  });

  test('iOS delivery appends an entry with an eventId via arrayUnion', async () => {
    await assertSucceeds(updateDoc(rxRef(db(ALICE)), { supplyLog: arrayUnion(IOS_DELIVERY) }));
    const data = await readAsAdmin((s) => rxRef(s));
    if (data.supplyLog.length !== 2 || data.supplyLog[1].eventId !== IOS_DELIVERY.eventId) {
      throw new Error('expected the iOS delivery to be appended');
    }
  });

  test('a retried iOS delivery with the same eventId is a no-op', async () => {
    await assertSucceeds(updateDoc(rxRef(db(ALICE)), { supplyLog: arrayUnion(IOS_DELIVERY) }));
    await assertSucceeds(updateDoc(rxRef(db(ALICE)), { supplyLog: arrayUnion(IOS_DELIVERY) }));
  });

  test('iOS delivery inside a transaction succeeds', async () => {
    const store = db(ALICE);
    await assertSucceeds(
      runTransaction(store, async (tx) => {
        const snap = await tx.get(rxRef(store));
        if (!snap.exists()) throw new Error('missing');
        tx.update(rxRef(store), { supplyLog: arrayUnion(IOS_DELIVERY) });
      }),
    );
  });

  test('a new record with an empty supplyLog accepts its first web or iOS delivery', async () => {
    const store = db(ALICE);
    for (const [id, supplyLog] of [['rx-web', [WEB_DELIVERY]], ['rx-ios', arrayUnion(IOS_DELIVERY)]]) {
      await assertSucceeds(setDoc(rxRef(store, id), { ...prescription(), supplyLog: [] }));
      await assertSucceeds(updateDoc(rxRef(store, id), { supplyLog }));
    }
  });

  test('a first delivery is still type-checked', async () => {
    const store = db(ALICE);
    await assertSucceeds(setDoc(rxRef(store, 'rx-new'), { ...prescription(), supplyLog: [] }));
    await assertFails(updateDoc(rxRef(store, 'rx-new'), { supplyLog: [{ ...WEB_DELIVERY, quantity: 0 }] }));
    await assertFails(updateDoc(rxRef(store, 'rx-new'), { supplyLog: [WEB_DELIVERY, IOS_DELIVERY] }));
  });

  test('a delivery can be appended to a legacy record without supplyLog', async () => {
    await assertSucceeds(updateDoc(rxRef(db(ALICE), LEGACY_RX), { supplyLog: [WEB_DELIVERY] }));
    const data = await readAsAdmin((s) => rxRef(s, LEGACY_RX));
    if (data.legacyReminderEmail !== true) throw new Error('legacy field was not preserved');
  });

  test('photoUrls can be set, filled to five and cleared', async () => {
    const store = db(ALICE);
    await assertSucceeds(updateDoc(rxRef(store), { photoUrls: [photo(1)] }));
    await assertSucceeds(updateDoc(rxRef(store), { photoUrls: [1, 2, 3, 4, 5].map(photo) }));
    await assertSucceeds(updateDoc(rxRef(store), { photoUrls: [] }));
  });

  test('photoUrls can be added to a legacy record without photoUrls', async () => {
    await assertSucceeds(updateDoc(rxRef(db(ALICE), LEGACY_RX), { photoUrls: [photo(1)] }));
  });

  test('supplyLog and photoUrls can change together', async () => {
    await assertSucceeds(
      updateDoc(rxRef(db(ALICE)), {
        supplyLog: [WEB_DELIVERY, IOS_DELIVERY],
        photoUrls: [photo(1), photo(2)],
      }),
    );
  });

  test('a delivery can be corrected, then removed, without touching the log', async () => {
    const store = db(ALICE);
    await assertSucceeds(updateDoc(rxRef(store), { supplyCorrections: arrayUnion(CORRECTION) }));
    await assertSucceeds(updateDoc(rxRef(store), { supplyCorrections: arrayUnion(CORRECTION) }));
    await assertSucceeds(updateDoc(rxRef(store), { supplyCorrections: arrayUnion(REMOVAL) }));
    const data = await readAsAdmin((s) => rxRef(s));
    if (data.supplyCorrections.length !== 2 || data.supplyLog.length !== 1) {
      throw new Error('expected two corrections and an unchanged log');
    }
  });

  test('categoryId can be changed, added and cleared', async () => {
    const store = db(ALICE);
    await assertSucceeds(updateDoc(rxRef(store), { categoryId: 'cat-2' }));
    await assertSucceeds(updateDoc(rxRef(store), { categoryId: deleteField() }));
    await assertSucceeds(updateDoc(rxRef(store, LEGACY_RX), { categoryId: CATEGORY }));
  });

  test('expiry dates can be set and cleared independently, but send receipts are private', async () => {
    const ref = rxRef(db(ALICE), LEGACY_RX);
    await assertSucceeds(updateDoc(ref, { expiryDate: day('2027-03-01') }));
    await assertFails(updateDoc(ref, { expiryDate: 'tomorrow' }));
    await assertFails(updateDoc(ref, { expiryDate: CREATED, notes: 'changed' }));
    await assertFails(updateDoc(ref, { expiryReminder: { lastDay: 1 } }));
    await assertSucceeds(updateDoc(ref, { expiryDate: deleteField() }));
  });

  test('notes can be changed, added and cleared', async () => {
    const store = db(ALICE);
    await assertSucceeds(updateDoc(rxRef(store), { notes: 'Take after breakfast' }));
    await assertSucceeds(updateDoc(rxRef(store), { notes: deleteField() }));
    await assertSucceeds(updateDoc(rxRef(store, LEGACY_RX), { notes: 'Added later' }));
  });

  test('emailThresholds can be changed, filled to ten and cleared', async () => {
    const store = db(ALICE);
    await assertSucceeds(updateDoc(rxRef(store), { emailThresholds: [14, 7, 3] }));
    await assertSucceeds(updateDoc(rxRef(store), { emailThresholds: [10, 9, 8, 7, 6, 5, 4, 3, 2, 1] }));
    await assertSucceeds(updateDoc(rxRef(store), { emailThresholds: deleteField() }));
  });

  test('reorderBufferDays can be changed, added and cleared', async () => {
    const store = db(ALICE);
    await assertSucceeds(updateDoc(rxRef(store), { reorderBufferDays: 1 }));
    await assertSucceeds(updateDoc(rxRef(store, LEGACY_RX), { reorderBufferDays: 3650 }));
    await assertSucceeds(updateDoc(rxRef(store), { reorderBufferDays: deleteField() }));
  });

  test('doseChanges can be set, filled to ten, emptied and cleared', async () => {
    const store = db(ALICE);
    await assertSucceeds(updateDoc(rxRef(store), { doseChanges: [DOSE_CHANGE] }));
    await assertSucceeds(
      updateDoc(rxRef(store), {
        doseChanges: Array.from({ length: 10 }, (_, i) => ({
          effectiveDate: day(`2026-02-${String(i + 1).padStart(2, '0')}`),
          dailyDose: 0.5 + i * 0.25,
        })),
      }),
    );
    await assertSucceeds(updateDoc(rxRef(store), { doseChanges: [] }));
    await assertSucceeds(updateDoc(rxRef(store), { doseChanges: deleteField() }));
    await assertSucceeds(updateDoc(rxRef(store, LEGACY_RX), { doseChanges: [DOSE_CHANGE] }));
  });

  test('a prescription can be created with valid doseChanges', async () => {
    const store = db(ALICE);
    await assertSucceeds(
      setDoc(rxRef(store, 'rx-taper'), { ...prescription(), supplyLog: [], doseChanges: [DOSE_CHANGE] }),
    );
  });

  test('medicationReminder can be set, updated, toggled and cleared', async () => {
    const store = db(ALICE);
    await assertSucceeds(updateDoc(rxRef(store), {
      medicationReminder: { enabled: true, times: ['19:00'] },
    }));
    await assertSucceeds(updateDoc(rxRef(store), {
      medicationReminder: { enabled: false, times: ['08:00', '12:30', '18:00', '20:00', '21:15', '23:59'] },
    }));
    await assertSucceeds(updateDoc(rxRef(store, LEGACY_RX), {
      medicationReminder: { enabled: true, times: ['09:00'] },
    }));
    await assertSucceeds(updateDoc(rxRef(store), { medicationReminder: deleteField() }));
  });

  test('a prescription can be created with a valid medicationReminder', async () => {
    const store = db(ALICE);
    await assertSucceeds(setDoc(rxRef(store, 'rx-with-reminder'), {
      ...prescription(),
      supplyLog: [],
      medicationReminder: { enabled: true, times: ['08:00', '19:00'] },
    }));
  });

  test('a legacy record keeps its unknown fields through a single-field edit', async () => {
    await assertSucceeds(updateDoc(rxRef(db(ALICE), LEGACY_RX), { notes: 'Still on these' }));
    const data = await readAsAdmin((s) => rxRef(s, LEGACY_RX));
    if (data.legacyReminderEmail !== true) throw new Error('legacy field was not preserved');
  });

  test('an update that changes nothing succeeds', async () => {
    await assertSucceeds(updateDoc(rxRef(db(ALICE)), { notes: 'Take with food' }));
  });

  test('the owner can still create, read and delete prescriptions', async () => {
    const store = db(ALICE);
    await assertSucceeds(getDoc(rxRef(store)));
    await assertSucceeds(setDoc(rxRef(store, 'rx-new'), { ...prescription(), supplyLog: [] }));
    await assertSucceeds(deleteDoc(rxRef(store, 'rx-new')));
  });
});

describe('prescriptions: pause history (#90)', () => {
  const first = day('2026-03-05');
  const later = day('2026-03-09');

  test('pause, resume and same-day changes append only one calendar date', async () => {
    for (const id of [RX, LEGACY_RX]) {
      const ref = rxRef(db(ALICE), id);
      await assertSucceeds(updateDoc(ref, { pauseLog: [first] }));
      await assertSucceeds(updateDoc(ref, { pauseLog: [first, later] }));
      await assertSucceeds(updateDoc(ref, { pauseLog: [first, later, later] }));
    }
  });

  test('reject a forged history, malformed dates, rewrites and unrelated updates', async () => {
    const store = db(ALICE);
    const ref = rxRef(store);
    await assertFails(setDoc(rxRef(store, 'rx-new'), { ...prescription(), supplyLog: [], pauseLog: [first] }));
    await assertFails(updateDoc(rxRef(db(BOB)), { pauseLog: [first] }));
    await assertFails(updateDoc(ref, { pauseLog: [first], notes: 'changed' }));
    await assertSucceeds(updateDoc(ref, { pauseLog: [first] }));
    for (const pauseLog of [null, deleteField(), [], [later], [later, later], [first, later, later],
      [first, 'bad'], [first, day('2026-03-04')], [first, Timestamp.fromMillis(later.toMillis() + 1)]]) {
      await assertFails(updateDoc(ref, { pauseLog }));
    }
  });
});

describe('prescriptions: placed orders (#37)', () => {
  const ORDER = { date: day('2026-02-10'), logCount: 1 };

  test('an order can be marked, redated and cancelled, also on a legacy record', async () => {
    for (const id of [RX, LEGACY_RX]) {
      const ref = rxRef(db(ALICE), id);
      await assertSucceeds(updateDoc(ref, { order: ORDER }));
      await assertSucceeds(updateDoc(ref, { order: { ...ORDER, date: day('2026-02-09') } }));
      await assertSucceeds(updateDoc(ref, { order: deleteField() }));
    }
  });

  test('a prescription can be created with a valid order only', async () => {
    const store = db(ALICE);
    await assertSucceeds(setDoc(rxRef(store, 'rx-new'), { ...prescription(), supplyLog: [], order: ORDER }));
    await assertFails(setDoc(rxRef(store, 'rx-bad'), { ...prescription(), supplyLog: [], order: true }));
  });

  test('a malformed order is refused', async () => {
    for (const order of [
      null, true, day('2026-02-10'), {}, { date: ORDER.date }, { logCount: 1 },
      { ...ORDER, date: '2026-02-10' }, { ...ORDER, logCount: -1 }, { ...ORDER, logCount: 1.5 },
      { ...ORDER, note: 'extra' },
    ]) {
      await assertFails(updateDoc(rxRef(db(ALICE)), { order }));
    }
  });

  test('an order cannot be bundled with another change or set by someone else', async () => {
    await assertFails(updateDoc(rxRef(db(ALICE)), { order: ORDER, notes: 'changed' }));
    await assertFails(updateDoc(rxRef(db(ALICE)), { order: ORDER, supplyLog: arrayUnion(IOS_DELIVERY) }));
    await assertFails(updateDoc(rxRef(db(BOB)), { order: ORDER }));
  });
});

describe('prescriptions: unrelated changes bundled into an update fail', () => {
  const bundles = {
    'supplyLog + photoUrls + name': { name: 'Something else' },
    'supplyLog + photoUrls + packSize': { packSize: 100 },
    'supplyLog + photoUrls + dailyDose': { dailyDose: 4 },
    'supplyLog + photoUrls + startDate': { startDate: day('2020-01-01') },
    'supplyLog + photoUrls + startSupply': { startSupply: 9999 },
    'supplyLog + photoUrls + createdAt': { createdAt: day('2020-01-01') },
    'supplyLog + photoUrls + a new field': { ownerOverride: BOB },
    'supplyLog + photoUrls + categoryId': { categoryId: 'cat-2' },
    'supplyLog + photoUrls + notes': { notes: 'changed' },
  };
  for (const [label, extra] of Object.entries(bundles)) {
    test(label, async () => {
      await assertFails(
        updateDoc(rxRef(db(ALICE)), {
          supplyLog: [WEB_DELIVERY, IOS_DELIVERY],
          photoUrls: [photo(1)],
          ...extra,
        }),
      );
    });
  }

  test('supplyLog alone plus name fails', async () => {
    await assertFails(
      updateDoc(rxRef(db(ALICE)), { supplyLog: arrayUnion(IOS_DELIVERY), name: 'Renamed' }),
    );
  });

  test('photoUrls alone plus createdAt fails', async () => {
    await assertFails(updateDoc(rxRef(db(ALICE)), { photoUrls: [photo(1)], createdAt: day('2020-01-01') }));
  });

  test('dose changes stay separate from prescription details', async () => {
    await assertFails(updateDoc(rxRef(db(ALICE)), { doseChanges: [DOSE_CHANGE], name: 'Renamed' }));
  });

  for (const [field, value] of Object.entries({
    name: 'Renamed',
    startSupply: 9999,
    notes: 'changed',
    photoUrls: [photo(1)],
    supplyLog: [WEB_DELIVERY, IOS_DELIVERY],
  })) {
    test(`supplyCorrections plus ${field} fails`, async () => {
      await assertFails(
        updateDoc(rxRef(db(ALICE)), { supplyCorrections: arrayUnion(CORRECTION), [field]: value }),
      );
    });
  }

  test('owners can edit details together and clear optional values', async () => {
    await assertSucceeds(updateDoc(rxRef(db(ALICE)), {
      name: 'Renamed', packSize: 56, notes: deleteField(), categoryId: deleteField(),
      emailThresholds: [7], reorderBufferDays: 3,
    }));
  });

  for (const [key, values] of Object.entries({
    name: ['', '   ', 42, deleteField()],
    packSize: [0, -1, 1.5, '28', deleteField()],
  })) {
    test(`invalid ${key} rejects the entire edit`, async () => {
      for (const value of values) {
        await assertFails(updateDoc(rxRef(db(ALICE)), { [key]: value, notes: 'changed' }));
      }
    });
  }

  test('medicationReminder bundled with notes or name fails', async () => {
    await assertFails(updateDoc(rxRef(db(ALICE)), {
      medicationReminder: { enabled: true, times: ['19:00'] },
      notes: 'changed',
    }));
    await assertFails(updateDoc(rxRef(db(ALICE)), {
      medicationReminder: { enabled: true, times: ['19:00'] },
      name: 'Renamed',
    }));
  });

  for (const [field, value] of Object.entries({
    dailyDose: 2,
    startDate: day('2026-01-02'),
    startSupply: 0,
    createdAt: day('2026-01-02'),
  })) {
    test(`changing fixed field ${field} on its own fails`, async () => {
      await assertFails(updateDoc(rxRef(db(ALICE)), { [field]: value }));
    });
  }

  test('adding an unknown field on its own fails', async () => {
    await assertFails(updateDoc(rxRef(db(ALICE)), { shared: true }));
  });

  test('removing a legacy unknown field fails', async () => {
    await assertFails(updateDoc(rxRef(db(ALICE), LEGACY_RX), { legacyReminderEmail: deleteField() }));
  });

  test('renaming cannot reset delivery history', async () => {
    await assertFails(setDoc(rxRef(db(ALICE)), { ...prescription(), name: 'Overwritten', supplyLog: [] }));
  });
});

describe('prescriptions: changed fields must have valid types', () => {
  const badDeliveries = {
    'quantity as a string': { date: day('2026-04-01'), quantity: '28' },
    'zero quantity': { date: day('2026-04-01'), quantity: 0 },
    'negative quantity': { date: day('2026-04-01'), quantity: -1 },
    'fractional quantity': { date: day('2026-04-01'), quantity: 1.5 },
    'date as a string': { date: '2026-04-01', quantity: 28 },
    'missing date': { quantity: 28 },
    'missing quantity': { date: day('2026-04-01') },
    'an extra key': { date: day('2026-04-01'), quantity: 28, note: 'x' },
    'an empty eventId': { eventId: '', date: day('2026-04-01'), quantity: 28 },
    'a numeric eventId': { eventId: 7, date: day('2026-04-01'), quantity: 28 },
    'a non-map entry': 'delivery',
  };
  for (const [label, entry] of Object.entries(badDeliveries)) {
    test(`supplyLog append with ${label} fails`, async () => {
      await assertFails(updateDoc(rxRef(db(ALICE)), { supplyLog: [WEB_DELIVERY, entry] }));
    });
  }

  test('supplyLog that edits an earlier delivery fails', async () => {
    await assertFails(
      updateDoc(rxRef(db(ALICE)), {
        supplyLog: [{ ...WEB_DELIVERY, quantity: 999 }, IOS_DELIVERY],
      }),
    );
  });

  test('supplyLog that drops a delivery fails', async () => {
    await assertFails(updateDoc(rxRef(db(ALICE)), { supplyLog: [] }));
  });

  test('supplyLog that appends two deliveries at once fails', async () => {
    await assertFails(
      updateDoc(rxRef(db(ALICE)), {
        supplyLog: [WEB_DELIVERY, IOS_DELIVERY, { ...IOS_DELIVERY, eventId: 'evt-ios-2' }],
      }),
    );
  });

  test('supplyLog that is not a list fails', async () => {
    await assertFails(updateDoc(rxRef(db(ALICE)), { supplyLog: { 0: WEB_DELIVERY } }));
  });

  test('deleting supplyLog fails', async () => {
    await assertFails(updateDoc(rxRef(db(ALICE)), { supplyLog: deleteField() }));
  });

  const { correctedAt: _unused, ...undated } = CORRECTION;
  const badCorrections = {
    'a negative quantity': { ...CORRECTION, quantity: -1 },
    'a fractional quantity': { ...CORRECTION, quantity: 1.5 },
    'a quantity over the limit': { ...CORRECTION, quantity: 1000001 },
    'quantity as a string': { ...CORRECTION, quantity: '14' },
    'date as a string': { ...CORRECTION, date: '2026-02-02' },
    'an empty deliveryId': { ...CORRECTION, deliveryId: '' },
    'a numeric deliveryId': { ...CORRECTION, deliveryId: 0 },
    'an empty correctionId': { ...CORRECTION, correctionId: '' },
    'no correctedAt': undated,
    'an extra key': { ...CORRECTION, note: 'x' },
    'a non-map entry': 'correction',
  };
  for (const [label, entry] of Object.entries(badCorrections)) {
    test(`supplyCorrections with ${label} fails`, async () => {
      await assertFails(updateDoc(rxRef(db(ALICE)), { supplyCorrections: [entry] }));
    });
  }

  test('supplyCorrections cannot be rewritten, dropped, bulk-added or deleted', async () => {
    const ref = rxRef(db(ALICE));
    await assertFails(updateDoc(ref, { supplyCorrections: [CORRECTION, REMOVAL] }));
    await assertFails(updateDoc(ref, { supplyCorrections: { 0: CORRECTION } }));
    await assertSucceeds(updateDoc(ref, { supplyCorrections: [CORRECTION] }));
    await assertFails(updateDoc(ref, { supplyCorrections: [{ ...CORRECTION, quantity: 1 }] }));
    await assertFails(updateDoc(ref, { supplyCorrections: [{ ...CORRECTION, quantity: 1 }, REMOVAL] }));
    await assertFails(updateDoc(ref, { supplyCorrections: [] }));
    await assertFails(updateDoc(ref, { supplyCorrections: deleteField() }));
  });

  test('photoUrls with six entries fails', async () => {
    await assertFails(updateDoc(rxRef(db(ALICE)), { photoUrls: [1, 2, 3, 4, 5, 6].map(photo) }));
  });

  for (const index of [0, 4]) {
    test(`photoUrls with a non-string at index ${index} fails`, async () => {
      const urls = [1, 2, 3, 4, 5].map(photo);
      urls[index] = 42;
      await assertFails(updateDoc(rxRef(db(ALICE)), { photoUrls: urls }));
    });
  }

  test('photoUrls that is not a list fails', async () => {
    await assertFails(updateDoc(rxRef(db(ALICE)), { photoUrls: photo(1) }));
  });

  test('deleting photoUrls fails', async () => {
    await assertFails(updateDoc(rxRef(db(ALICE)), { photoUrls: deleteField() }));
  });

  test('categoryId that is not a string fails', async () => {
    await assertFails(updateDoc(rxRef(db(ALICE)), { categoryId: 12 }));
  });

  test('categoryId that is empty fails', async () => {
    await assertFails(updateDoc(rxRef(db(ALICE)), { categoryId: '' }));
  });

  test('notes that are not a string fail', async () => {
    await assertFails(updateDoc(rxRef(db(ALICE)), { notes: ['x'] }));
  });

  const badThresholds = {
    'an empty list': [],
    'eleven entries': [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
    'a string entry': [10, '5'],
    'a zero entry': [0],
    'a negative entry': [-3],
    'a fractional entry': [1.5],
    'a non-integer in the last slot': [10, 9, 8, 7, 6, 5, 4, 3, 2, 'x'],
    'a non-list value': 10,
  };
  for (const [label, value] of Object.entries(badThresholds)) {
    test(`emailThresholds with ${label} fails`, async () => {
      await assertFails(updateDoc(rxRef(db(ALICE)), { emailThresholds: value }));
    });
  }

  for (const [label, value] of Object.entries({ zero: 0, negative: -5, fractional: 2.5, string: '5' })) {
    test(`reorderBufferDays that is ${label} fails`, async () => {
      await assertFails(updateDoc(rxRef(db(ALICE)), { reorderBufferDays: value }));
    });
  }

  const badDoseChanges = {
    'eleven entries': Array.from({ length: 11 }, (_, i) => ({
      effectiveDate: day(`2026-02-${String(i + 1).padStart(2, '0')}`),
      dailyDose: 1,
    })),
    'zero dailyDose': [{ effectiveDate: day('2026-02-01'), dailyDose: 0 }],
    'negative dailyDose': [{ effectiveDate: day('2026-02-01'), dailyDose: -1 }],
    'string dailyDose': [{ effectiveDate: day('2026-02-01'), dailyDose: '1' }],
    'string effectiveDate': [{ effectiveDate: '2026-02-01', dailyDose: 1 }],
    'missing effectiveDate': [{ dailyDose: 1 }],
    'missing dailyDose': [{ effectiveDate: day('2026-02-01') }],
    'extra key': [{ effectiveDate: day('2026-02-01'), dailyDose: 1, note: 'taper' }],
    'non-map entry': ['2026-02-01'],
    'non-list value': DOSE_CHANGE,
  };
  for (const [label, value] of Object.entries(badDoseChanges)) {
    test(`doseChanges with ${label} fails on update and create`, async () => {
      await assertFails(updateDoc(rxRef(db(ALICE)), { doseChanges: value }));
      await assertFails(
        setDoc(rxRef(db(ALICE), 'rx-bad-dose'), { ...prescription(), supplyLog: [], doseChanges: value }),
      );
    });
  }

  const badReminders = {
    'missing enabled': { times: ['19:00'] },
    'non-bool enabled': { enabled: 'yes', times: ['19:00'] },
    'empty times': { enabled: true, times: [] },
    'seven times': { enabled: true, times: ['07:00', '09:00', '11:00', '13:00', '15:00', '17:00', '19:00'] },
    'invalid hour 24:00': { enabled: true, times: ['24:00'] },
    'invalid minute 19:60': { enabled: true, times: ['19:60'] },
    'unpadded hour 7:00': { enabled: true, times: ['7:00'] },
    'extra key': { enabled: true, times: ['19:00'], sound: 'bell' },
    'non-map value': ['19:00'],
  };
  for (const [label, value] of Object.entries(badReminders)) {
    test(`medicationReminder with ${label} fails on update`, async () => {
      await assertFails(updateDoc(rxRef(db(ALICE)), { medicationReminder: value }));
    });
  }

  test('creating a prescription with an invalid medicationReminder fails', async () => {
    await assertFails(setDoc(rxRef(db(ALICE), 'rx-bad-reminder'), {
      ...prescription(),
      supplyLog: [],
      medicationReminder: { enabled: true, times: ['25:00'] },
    }));
  });
});

describe('prescriptions: creates accept only known, valid fields', () => {
  // Required fields only, as both clients send them.
  const minimal = () => ({
    name: 'Example tablets',
    packSize: 28,
    dailyDose: 1,
    startDate: day('2026-01-01'),
    startSupply: 28,
    supplyLog: [],
    photoUrls: [],
    createdAt: CREATED,
  });
  const create = (data) => setDoc(rxRef(db(ALICE), 'rx-created'), data);

  const payloads = {
    'web and iOS, no optional fields': {},
    'web, every optional field at its largest': {
      expiryDate: day('2027-03-01'),
      order: { date: day('2026-02-10'), logCount: 0 },
      photoUrls: [1, 2, 3, 4, 5].map(photo),
      categoryId: CATEGORY,
      notes: 'Take with food',
      emailThresholds: [10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
      reorderBufferDays: 10,
      asNeeded: false,
      doseChanges: Array.from({ length: 10 }, (_, i) => ({
        effectiveDate: day(`2026-02-${String(i + 1).padStart(2, '0')}`),
        dailyDose: 0.5 + i,
      })),
      medicationReminder: { enabled: true, times: ['08:00', '10:00', '12:00', '14:00', '16:00', '18:00'] },
    },
    'iOS, scheduled with optional fields': {
      reorderBufferDays: 10, emailThresholds: [10, 5], categoryId: CATEGORY, notes: 'Take with food',
    },
    'web and iOS, as needed': { dailyDose: 0, asNeeded: true, notes: 'For pain' },
  };
  for (const [label, extra] of Object.entries(payloads)) {
    test(`${label}: succeeds`, async () => {
      await assertSucceeds(create({ ...minimal(), ...extra }));
    });
  }

  test('an iOS create inside a transaction succeeds', async () => {
    const store = db(ALICE);
    const ref = rxRef(store, 'rx-created');
    await assertSucceeds(
      runTransaction(store, async (tx) => {
        await tx.get(ref);
        tx.set(ref, { ...minimal(), reorderBufferDays: 10 });
      }),
    );
  });

  const rejected = {
    'an unknown field': { shared: true },
    'an embedded id': { id: 'rx-created' },
    'supplyCorrections': { supplyCorrections: [CORRECTION] },
    'a valid delivery': { supplyLog: [WEB_DELIVERY] },
    'a malformed delivery': { supplyLog: [{ quantity: '28' }] },
    'a supplyLog that is not a list': { supplyLog: {} },
    'a non-string photo URL': { photoUrls: [photo(1), 42] },
    'six photo URLs': { photoUrls: [1, 2, 3, 4, 5, 6].map(photo) },
    'photoUrls that is not a list': { photoUrls: photo(1) },
    'no reminder days': { emailThresholds: [] },
    'a string reminder day': { emailThresholds: [10, '5'] },
    'a zero reminder day': { emailThresholds: [0] },
    'a fractional reminder day': { emailThresholds: [1.5] },
    'eleven reminder days': { emailThresholds: [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1] },
    'a non-boolean asNeeded': { asNeeded: 'yes' },
  };
  for (const [label, extra] of Object.entries(rejected)) {
    test(`${label}: fails`, async () => {
      await assertFails(create({ ...minimal(), ...extra }));
    });
  }

  for (const field of Object.keys(minimal())) {
    test(`a missing ${field}: fails`, async () => {
      const data = minimal();
      delete data[field];
      await assertFails(create(data));
    });
  }
});

describe('doseLogs', () => {
  test('the owner can create, read, update and delete dose logs', async () => {
    const store = db(ALICE);
    const ref = doseLogRef(store, 'rx-1_2026-02-02_0800');
    await assertSucceeds(getDoc(doseLogRef(store)));
    await assertSucceeds(setDoc(ref, { ...doseLog(), date: '2026-02-02', scheduledTime: '08:00' }));
    await assertSucceeds(updateDoc(ref, { status: 'skipped' }));
    await assertSucceeds(deleteDoc(ref));
  });

  const badDoseLogs = {
    'invalid status': { status: 'missed' },
    'invalid date format': { date: '2026-2-1' },
    'invalid month in date': { date: '2026-13-01' },
    'invalid scheduledTime': { scheduledTime: '7pm' },
    'empty prescriptionId': { prescriptionId: '' },
    'empty prescriptionName': { prescriptionName: '' },
    'non-timestamp loggedAt': { loggedAt: '2026-02-01T19:00:00Z' },
    'extra field': { note: 'took with water' },
  };
  for (const [label, patch] of Object.entries(badDoseLogs)) {
    test(`doseLog with ${label} fails`, async () => {
      await assertFails(setDoc(doseLogRef(db(ALICE), 'rx-1_bad'), { ...doseLog(), ...patch }));
    });
  }

  test('other users and signed-out clients cannot read or write doseLogs', async () => {
    for (const store of [db(BOB), anon()]) {
      await assertFails(getDoc(doseLogRef(store)));
      await assertFails(setDoc(doseLogRef(store, 'rx-1_2026-02-03_1900'), doseLog()));
      await assertFails(updateDoc(doseLogRef(store), { status: 'skipped' }));
      await assertFails(deleteDoc(doseLogRef(store)));
    }
  });
});

describe('categories', () => {
  test('the owner can rename a category (web)', async () => {
    await assertSucceeds(updateDoc(catRef(db(ALICE)), { name: 'Evening' }));
  });

  test('the owner can recolour a category', async () => {
    await assertSucceeds(updateDoc(catRef(db(ALICE)), { color: '#10B981' }));
  });

  test('the owner can change name and color together (iOS)', async () => {
    await assertSucceeds(updateDoc(catRef(db(ALICE)), { name: 'Evening', color: '#10B981' }));
  });

  test('a legacy category without a color can be renamed', async () => {
    await assertSucceeds(updateDoc(catRef(db(ALICE), LEGACY_CATEGORY), { name: 'Renamed group' }));
  });

  test('the owner can create, read and delete categories', async () => {
    const store = db(ALICE);
    await assertSucceeds(getDoc(catRef(store)));
    await assertSucceeds(setDoc(catRef(store, 'cat-new'), category()));
    await assertSucceeds(deleteDoc(catRef(store, 'cat-new')));
  });

  test('creating a category with an extra, missing or mistyped field fails', async () => {
    const ref = catRef(db(ALICE), 'cat-new');
    await assertFails(setDoc(ref, { ...category(), shared: true }));
    await assertFails(setDoc(ref, legacyCategory()));
    await assertFails(setDoc(ref, { ...category(), color: 5 }));
  });

  test('name + color + createdAt fails', async () => {
    await assertFails(
      updateDoc(catRef(db(ALICE)), { name: 'Evening', color: '#10B981', createdAt: day('2020-01-01') }),
    );
  });

  test('name + color + a new field fails', async () => {
    await assertFails(updateDoc(catRef(db(ALICE)), { name: 'Evening', color: '#10B981', shared: true }));
  });

  test('name + a new field fails', async () => {
    await assertFails(updateDoc(catRef(db(ALICE)), { name: 'Evening', shared: true }));
  });

  test('changing createdAt alone fails', async () => {
    await assertFails(updateDoc(catRef(db(ALICE)), { createdAt: day('2020-01-01') }));
  });

  test('a non-string name fails', async () => {
    await assertFails(updateDoc(catRef(db(ALICE)), { name: 5 }));
  });

  test('a non-string color fails', async () => {
    await assertFails(updateDoc(catRef(db(ALICE)), { name: 'Evening', color: null }));
  });

  test('deleting the name fails', async () => {
    await assertFails(updateDoc(catRef(db(ALICE)), { name: deleteField() }));
  });
});

describe('settings', () => {
  test('the owner can read and merge default reminder days', async () => {
    const store = db(ALICE);
    await assertSucceeds(getDoc(settingsRef(store)));
    await assertSucceeds(setDoc(settingsRef(store), { defaultEmailThresholds: [14, 7] }, { merge: true }));
  });

  test('the web merge write and the iOS transaction can create the document', async () => {
    const store = db(ALICE);
    const ref = settingsRef(store);
    await assertSucceeds(deleteDoc(ref));
    await assertSucceeds(setDoc(ref, { defaultEmailThresholds: [10] }, { merge: true }));
    await assertSucceeds(deleteDoc(ref));
    for (const days of [[7], [14, 7]]) {
      await assertSucceeds(
        runTransaction(store, async (tx) => {
          await tx.get(ref);
          tx.set(ref, { defaultEmailThresholds: days }, { merge: true });
        }),
      );
    }
  });

  test('other document IDs cannot be written but can be deleted', async () => {
    const old = (store) => doc(store, 'users', ALICE, 'settings', 'old');
    await assertFails(setDoc(old(db(ALICE)), { defaultEmailThresholds: [10] }));
    await env.withSecurityRulesDisabled((ctx) => setDoc(old(ctx.firestore()), { a: 1 }));
    await assertFails(setDoc(old(db(ALICE)), { defaultEmailThresholds: [10] }));
    await assertFails(deleteDoc(old(db(BOB))));
    await assertSucceeds(deleteDoc(old(db(ALICE))));
  });

  test('other keys fail on create, merge and overwrite', async () => {
    const ref = settingsRef(db(ALICE));
    const data = { defaultEmailThresholds: [10], theme: 'dark' };
    await assertFails(setDoc(ref, data));
    await assertFails(setDoc(ref, data, { merge: true }));
    await assertFails(setDoc(ref, { theme: 'dark' }, { merge: true }));
    await assertSucceeds(deleteDoc(ref));
    await assertFails(setDoc(ref, data));
    await assertFails(setDoc(ref, {}));
  });

  test('an old document with an extra key still accepts new reminder days', async () => {
    await env.withSecurityRulesDisabled((ctx) =>
      setDoc(settingsRef(ctx.firestore()), { defaultEmailThresholds: [10], theme: 'dark' }));
    await assertSucceeds(setDoc(settingsRef(db(ALICE)), { defaultEmailThresholds: [7] }, { merge: true }));
  });

  for (const [label, value] of Object.entries({
    'an empty list': [],
    'eleven days': [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
    'a string day': ['10'],
    'a zero day': [0],
    'a fractional day': [1.5],
    'a non-list': 10,
    'a removed value': deleteField(),
  })) {
    test(`default reminder days with ${label} fail`, async () => {
      const ref = settingsRef(db(ALICE));
      await assertFails(setDoc(ref, { defaultEmailThresholds: value }, { merge: true }));
    });
  }
});

test('renewal dates are optional timestamps editable independently of stock', async () => {
  const store = db(ALICE);
  const ref = rxRef(store, 'renewal');
  const data = { ...prescription(), supplyLog: [] };
  await assertFails(setDoc(ref, { ...data, renewalDate: '2026-03-01' }));
  await assertSucceeds(setDoc(ref, { ...data, renewalDate: day('2026-03-01') }));
  await assertFails(updateDoc(ref, { renewalDate: 42 }));
  await assertFails(updateDoc(ref, { renewalDate: day('2026-04-01'), notes: 'extra' }));
  await assertSucceeds(updateDoc(ref, { renewalDate: day('2026-04-01') }));
  await assertSucceeds(updateDoc(ref, { renewalDate: deleteField() }));
  await assertSucceeds(updateDoc(rxRef(store), { renewalDate: day('2026-05-01') }));
});

describe('tablet icon updates and creates', () => {
  const VALID_ICON = { shape: 'oval', size: 'large', color: '#2563EB', scored: true };

  test('can create a prescription with a valid tabletIcon', async () => {
    const store = db(ALICE);
    await assertSucceeds(setDoc(rxRef(store, 'rx-icon'), {
      ...prescription(),
      supplyLog: [],
      tabletIcon: VALID_ICON,
    }));
  });

  test('can set, update, and remove tabletIcon on an existing prescription', async () => {
    const store = db(ALICE);
    await assertSucceeds(updateDoc(rxRef(store), { tabletIcon: { shape: 'capsule', size: 'small', color: '#EF4444' } }));
    await assertSucceeds(updateDoc(rxRef(store), { tabletIcon: VALID_ICON }));
    await assertSucceeds(updateDoc(rxRef(store), { tabletIcon: deleteField() }));
  });

  for (const [label, value] of Object.entries({
    'an unknown shape': { shape: 'star', size: 'medium', color: '#FFFFFF' },
    'an unknown size': { shape: 'round', size: 'giant', color: '#FFFFFF' },
    'an invalid color': { shape: 'round', size: 'medium', color: 'blue' },
    'a non-boolean scored flag': { shape: 'round', size: 'medium', color: '#FFFFFF', scored: 'yes' },
    'an extra key': { shape: 'round', size: 'medium', color: '#FFFFFF', extra: true },
    'a missing color': { shape: 'round', size: 'medium' },
  })) {
    test(`tabletIcon with ${label} is denied`, async () => {
      const store = db(ALICE);
      await assertFails(updateDoc(rxRef(store), { tabletIcon: value }));
      await assertFails(setDoc(rxRef(store, `rx-bad-icon-${label.replace(/\s+/g, '-')}`), {
        ...prescription(),
        supplyLog: [],
        tabletIcon: value,
      }));
    });
  }
});

describe('other users are denied', () => {
  test('cannot read, update, overwrite, create or delete a prescription', async () => {
    const store = db(BOB);
    await assertFails(getDoc(rxRef(store)));
    await assertFails(updateDoc(rxRef(store), { supplyLog: arrayUnion(IOS_DELIVERY) }));
    await assertFails(updateDoc(rxRef(store), { supplyCorrections: arrayUnion(CORRECTION) }));
    await assertFails(updateDoc(rxRef(store), { notes: 'hijacked' }));
    await assertFails(setDoc(rxRef(store), prescription()));
    await assertFails(setDoc(rxRef(store, 'rx-bob'), { ...prescription(), supplyLog: [] }));
    await assertFails(deleteDoc(rxRef(store)));
  });

  test('cannot read, update, create or delete a category', async () => {
    const store = db(BOB);
    await assertFails(getDoc(catRef(store)));
    await assertFails(updateDoc(catRef(store), { name: 'hijacked' }));
    await assertFails(setDoc(catRef(store, 'cat-bob'), category()));
    await assertFails(deleteDoc(catRef(store)));
  });

  test('cannot read or write settings', async () => {
    const store = db(BOB);
    await assertFails(getDoc(settingsRef(store)));
    await assertFails(setDoc(settingsRef(store), { defaultEmailThresholds: [1] }, { merge: true }));
  });

  test('access to their own path grants nothing under another user', async () => {
    // Bob writing to his own path is fine; the owner boundary is the path, not the payload.
    await assertSucceeds(setDoc(rxRef(db(BOB), 'rx-bob', BOB), { ...prescription(), supplyLog: [] }));
    await assertFails(getDoc(rxRef(db(BOB), 'rx-bob', ALICE)));
  });
});

describe('signed-out clients are denied', () => {
  test('cannot read or write prescriptions', async () => {
    const store = anon();
    await assertFails(getDoc(rxRef(store)));
    await assertFails(updateDoc(rxRef(store), { notes: 'x' }));
    await assertFails(setDoc(rxRef(store, 'rx-anon'), { ...prescription(), supplyLog: [] }));
    await assertFails(deleteDoc(rxRef(store)));
  });

  test('cannot read or write categories', async () => {
    const store = anon();
    await assertFails(getDoc(catRef(store)));
    await assertFails(updateDoc(catRef(store), { name: 'x' }));
    await assertFails(setDoc(catRef(store, 'cat-anon'), category()));
    await assertFails(deleteDoc(catRef(store)));
  });

  test('cannot read or write settings', async () => {
    const store = anon();
    await assertFails(getDoc(settingsRef(store)));
    await assertFails(setDoc(settingsRef(store), { defaultEmailThresholds: [1] }));
  });

  test('cannot read or write documents outside the user collections', async () => {
    const store = anon();
    await assertFails(getDoc(doc(store, 'users', ALICE)));
    await assertFails(setDoc(doc(store, 'other', 'doc'), { a: 1 }));
    await assertFails(getDoc(doc(db(ALICE), 'users', ALICE)));
  });
});

describe('a verified email claim is required even for existing owners', () => {
  for (const claims of [{}, { email_verified: false }]) {
    test(`deny access when email_verified is ${claims.email_verified}`, async () => {
      const store = env.authenticatedContext(ALICE, claims).firestore();
      for (const ref of [rxRef(store), rxRef(store, LEGACY_RX), catRef(store), settingsRef(store), doseLogRef(store)]) {
        await assertFails(getDoc(ref));
        await assertFails(deleteDoc(ref));
      }
      await assertFails(setDoc(rxRef(store, 'new'), { ...prescription(), supplyLog: [] }));
      await assertFails(updateDoc(rxRef(store), { notes: 'changed' }));
      await assertFails(updateDoc(rxRef(store), { pauseLog: [day('2026-03-05')] }));
      await assertFails(updateDoc(catRef(store), { name: 'changed' }));
      await assertFails(setDoc(settingsRef(store), { defaultEmailThresholds: [5] }));
      await assertFails(setDoc(doseLogRef(store), doseLog()));
    });
  }
});
