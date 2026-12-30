import './support/dom';
import assert from 'node:assert/strict';
import { mock, test, type TestContext } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { initializeApp } from 'firebase/app';
import type { User } from 'firebase/auth';
import * as firestore from 'firebase/firestore';
import { captureConsole } from './support/captureConsole';

interface Listener {
  next: (snapshot: { docs: { id: string; data: () => firestore.DocumentData }[] }) => void;
  error: (error: firestore.FirestoreError) => void;
  unsubscribe: ReturnType<typeof mock.fn>;
}

const listeners: Listener[] = [];
const otherListeners = mock.fn();
const db = firestore.getFirestore(initializeApp({ projectId: 'demo-prescription-load' }));

mock.module('firebase/firestore', {
  namedExports: {
    ...firestore,
    onSnapshot: (query: firestore.CollectionReference, next: Listener['next'], error: Listener['error']) => {
      if (query.id !== 'prescriptions') {
        otherListeners();
        return () => {};
      }
      const listener = { next, error, unsubscribe: mock.fn() };
      listeners.push(listener);
      return listener.unsubscribe;
    },
  },
});

const owner = {
  uid: 'test-owner', providerData: [], emailVerified: true,
  getIdTokenResult: async () => ({ claims: { email_verified: true } }),
} as unknown as User;
let initialUser: User | null = owner;
let changeUser: (user: User | null) => void;
mock.module('firebase/auth', {
  namedExports: {
    ...await import('firebase/auth'),
    multiFactor: () => ({ enrolledFactors: [] }),
    onIdTokenChanged: (_auth: unknown, callback: typeof changeUser) => {
      changeUser = callback;
      callback(initialUser);
      return () => {};
    },
  },
});
mock.module('../src/firebase/config.ts', {
  namedExports: { initializeFirebase() {}, getFirebaseAuth: () => ({ currentUser: initialUser }), getFirebaseDb: () => db, getFirebaseStorage() {} },
});
mock.module('../src/components/LoadingScreen.tsx', { namedExports: { LoadingScreen: () => null } });

const { default: App } = await import('../src/App');
const { EditPrescriptionModal } = await import('../src/components/EditPrescriptionModal');
const { PrescriptionConflict } = await import('../src/services/prescriptionService');

function mountApp(t: TestContext) {
  listeners.length = 0;
  window.matchMedia = (media) => ({
    media,
    matches: false,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null },
  });
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  t.after(async () => {
    await act(() => root.unmount());
    container.remove();
  });
  return { container, root };
}

test('edit opens with saved details, validates input and discards cancelled changes', async t => {
  const { container, root } = mountApp(t);
  await act(async () => root.render(createElement(App, { firebaseReady: true })));
  const day = firestore.Timestamp.now();
  const record = {
    name: 'Tablets', packSize: 28, dailyDose: 1, startDate: day, startSupply: 28,
    createdAt: day, supplyLog: [], notes: 'Original', emailThresholds: [7, 3],
  };
  await act(() => listeners[0].next({ docs: [{ id: 'rx', data: () => record }] }));
  const triggers = container.querySelectorAll<HTMLButtonElement>('[aria-label="Edit prescription for Tablets"]');
  assert.equal(triggers.length, 2);
  for (const trigger of triggers) {
    await act(() => trigger.click());
    const dialog = document.querySelector<HTMLFormElement>('form[role="dialog"]')!;
    const field = (key: string) => dialog.elements.namedItem(key) as HTMLInputElement;
    assert.equal(field('name').value, 'Tablets');
    assert.equal(field('notes').value, 'Original');
    assert.equal(field('days').value, '7, 3');
    field('name').value = '  ';
    await act(() => dialog.requestSubmit());
    assert.match(dialog.textContent!, /Enter a medication name/);
    field('name').value = 'New name';
    field('days').value = '5, 5';
    await act(() => dialog.requestSubmit());
    assert.match(dialog.textContent!, /different positive whole numbers/);
    await act(() => dialog.querySelector<HTMLButtonElement>('button[type=button]')!.click());
    assert.equal(dialog.isConnected, false);
  }
});

test('as-needed edits keep hidden settings and stay open on a conflict', async t => {
  const { root } = mountApp(t);
  const day = firestore.Timestamp.now();
  const close = mock.fn();
  const save = mock.fn(async () => { throw new PrescriptionConflict(); });
  await act(() => root.render(createElement(EditPrescriptionModal, {
    prescription: {
      id: 'rx', name: 'Tablets', packSize: 28, dailyDose: 0, startDate: day, startSupply: 28,
      createdAt: day, supplyLog: [], asNeeded: true, notes: 'Old', emailThresholds: [7],
    },
    categories: [], onClose: close, onSave: save,
  })));
  const form = document.querySelector<HTMLFormElement>('form[role="dialog"]')!;
  assert.equal(form.elements.namedItem('days'), null);
  form.querySelector<HTMLInputElement>('[name=name]')!.value = ' Capsules ';
  form.querySelector<HTMLInputElement>('[name=packSize]')!.value = '56';
  form.querySelector('textarea')!.value = '';
  await act(async () => form.requestSubmit());
  assert.deepEqual(save.mock.calls[0].arguments, [{
    name: 'Capsules', packSize: 56, notes: undefined, categoryId: undefined,
    emailThresholds: [7], reorderBufferDays: undefined,
  }]);
  assert.match(form.textContent!, /changed elsewhere/);
  assert.equal(close.mock.callCount(), 0);
});

test('prescription read failures allow retry, preserve loaded rows and clear after recovery', async (t) => {
  const { container, root } = mountApp(t);

  const emptyMessage = /haven't added any prescriptions yet/;
  const retry = () => {
    const button = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Try again');
    assert.ok(button);
    return act(() => button.click());
  };
  const fail = async (listener: Listener) => {
    const error: firestore.FirestoreError = Object.assign(new Error('synthetic private error detail'), {
      code: 'permission-denied' as const,
    });
    await captureConsole(() => act(() => listener.error(error)));
    assert.match(container.querySelector('[role="alert"]')?.textContent ?? '', /Couldn’t load your prescriptions/);
    assert.doesNotMatch(container.textContent ?? '', emptyMessage);
    assert.doesNotMatch(container.textContent ?? '', /synthetic private error detail/);
  };

  await act(async () => root.render(createElement(App, { firebaseReady: true })));
  assert.equal(listeners.length, 1);
  const otherSubscriptionCount = otherListeners.mock.callCount();
  await fail(listeners[0]);
  await retry();
  assert.equal(listeners.length, 2);
  assert.equal(listeners[0].unsubscribe.mock.callCount(), 1);
  assert.equal(otherListeners.mock.callCount(), otherSubscriptionCount);
  assert.match(container.textContent ?? '', /Loading prescriptions/);
  assert.doesNotMatch(container.textContent ?? '', emptyMessage);

  const day = firestore.Timestamp.now();
  const doc = {
    id: 'rx-test',
    data: () => ({
      name: 'Example medication', packSize: 28, dailyDose: 1, startDate: day,
      startSupply: 28, supplyLog: [], photoUrls: [], createdAt: day,
    }),
  };
  await act(() => listeners[1].next({ docs: [doc] }));
  assert.match(container.textContent ?? '', /Example medication/);
  assert.equal(container.querySelector('[role="alert"]'), null);

  await fail(listeners[1]);
  assert.match(container.textContent ?? '', /Showing previously loaded prescriptions/);
  assert.match(container.textContent ?? '', /Example medication/);
  await retry();
  assert.equal(listeners.length, 3);
  assert.match(container.textContent ?? '', /Example medication/);
  await act(() => listeners[2].next({ docs: [] }));
  assert.match(container.textContent ?? '', emptyMessage);
  assert.equal(container.querySelector('[role="alert"]'), null);
  assert.doesNotMatch(container.textContent ?? '', /Example medication/);

  await act(() => listeners[2].next({ docs: [doc] }));
  await act(() => changeUser({ ...owner, uid: 'another-test-owner' }));
  assert.equal(listeners.length, 4);
  await fail(listeners[3]);
  assert.doesNotMatch(container.textContent ?? '', /Example medication|Showing previously loaded prescriptions/);
});

test('mobile and desktop prescription cards open the tablet icon chooser', async (t) => {
  const { container, root } = mountApp(t);
  await act(async () => root.render(createElement(App, { firebaseReady: true })));

  const day = firestore.Timestamp.now();
  const prescription = {
    name: 'Example medication', packSize: 28, dailyDose: 1, startDate: day,
    startSupply: 28, supplyLog: [], photoUrls: [], createdAt: day,
  };
  await act(() => listeners[0].next({ docs: [
    { id: 'rx-no-icon', data: () => prescription },
    { id: 'rx-with-icon', data: () => ({
      ...prescription,
      name: 'Example with icon',
      tabletIcon: { shape: 'oval', size: 'medium', color: '#FFFFFF' },
    }) },
  ] }));

  // JSDOM renders both responsive layouts. Scope each click to its own layout.
  for (const layoutSelector of ['.lg\\:hidden.pb-20', '.lg\\:grid']) {
    const layout = container.querySelector(layoutSelector);
    assert.ok(layout, layoutSelector);
    for (const [label, name, canRemove] of [
      ['Set tablet icon for Example medication', 'Example medication', false],
      ['Edit tablet icon for Example with icon', 'Example with icon', true],
    ] as const) {
      const trigger: HTMLButtonElement | null = layout.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
      assert.ok(trigger, `${layoutSelector} should offer ${label}`);
      await act(() => trigger.click());

      const heading = [...document.body.querySelectorAll('h2')].find((h) => h.textContent === 'Tablet Icon');
      const chooser = heading?.closest('.max-h-\\[90vh\\]');
      assert.ok(chooser);
      assert.equal(heading?.nextElementSibling?.textContent, name);
      const buttons = [...chooser.querySelectorAll('button')];
      assert.ok(buttons.some((button) => button.textContent === 'Save Icon'));
      assert.equal(buttons.some((button) => button.textContent === 'Remove Icon'), canRemove);

      const close = chooser.querySelector<HTMLButtonElement>('button[aria-label="Close"]');
      assert.ok(close);
      await act(() => close.click());
      assert.equal(chooser.isConnected, false);
    }
  }
});

test('restored accounts wait for both verification and a fresh claim before any data subscriptions', async (t) => {
  const { container, root } = mountApp(t);
  let claim = false;
  const pending = {
    ...owner, emailVerified: false,
    reload: async () => { pending.emailVerified = true; },
    getIdTokenResult: async (force?: boolean) => {
      assert.equal(force, true);
      return { claims: { email_verified: claim } };
    },
  };
  initialUser = pending as unknown as User;
  t.after(() => { initialUser = owner; });
  const others = otherListeners.mock.callCount();
  await act(async () => root.render(createElement(App, { firebaseReady: true })));
  const check = () => {
    const button = [...container.querySelectorAll('button')].find(b => b.textContent?.includes('I’ve Verified'));
    assert.ok(button);
    return act(async () => button.click());
  };
  assert.match(container.textContent ?? '', /Verify Your Email/);
  await check();
  assert.match(container.textContent ?? '', /Resend Verification Email/);
  assert.equal(listeners.length, 0);
  assert.equal(otherListeners.mock.callCount(), others);
  claim = true;
  await check();
  assert.equal(listeners.length, 1);
  assert.ok(otherListeners.mock.callCount() >= others + 2);
  await act(() => changeUser(owner));
  assert.equal(listeners.length, 1);
  await act(() => changeUser({ ...owner, emailVerified: false }));
  assert.equal(listeners[0].unsubscribe.mock.callCount(), 1);
  assert.match(container.textContent ?? '', /Verify Your Email/);
});
