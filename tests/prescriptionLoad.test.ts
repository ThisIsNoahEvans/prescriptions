import './support/dom';
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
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

const owner = { uid: 'test-owner', providerData: [] } as unknown as User;
let changeUser: (user: User | null) => void;
mock.module('firebase/auth', {
  namedExports: {
    ...await import('firebase/auth'),
    multiFactor: () => ({ enrolledFactors: [] }),
    onAuthStateChanged: (_auth: unknown, callback: typeof changeUser) => {
      changeUser = callback;
      callback(owner);
      return () => {};
    },
  },
});
mock.module('../src/firebase/config.ts', {
  namedExports: { initializeFirebase() {}, getFirebaseAuth() {}, getFirebaseDb: () => db, getFirebaseStorage() {} },
});
mock.module('../src/components/LoadingScreen.tsx', { namedExports: { LoadingScreen: () => null } });

const { default: App } = await import('../src/App');

test('prescription read failures allow retry, preserve loaded rows and clear after recovery', async (t) => {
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
  t.after(() => act(() => root.unmount()));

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

  await act(() => root.render(createElement(App, { firebaseReady: true })));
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
