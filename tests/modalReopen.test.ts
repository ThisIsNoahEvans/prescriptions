import './support/dom';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test, type TestContext } from 'node:test';
import { multiFactor, type User, type MultiFactorInfo } from 'firebase/auth';
import { Timestamp } from 'firebase/firestore';
import { act, createElement, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { DosageModal } from '../src/components/DosageModal';
import { MedicationReminderModal } from '../src/components/MedicationReminderModal';
import { PhotoGalleryModal } from '../src/components/PhotoGalleryModal';
import { TabletIconModal } from '../src/components/TabletIconModal';
import { LogDeliveryModal } from '../src/components/LogDeliveryModal';

const startDate = Timestamp.fromMillis(0);
const prescription = {
  id: 'rx', name: 'Example', packSize: 28, dailyDose: 1,
  startDate, startSupply: 0, supplyLog: [], createdAt: startDate,
};
const callbacks = {
  onClose() {}, onError: assert.fail, onSuccess() {}, async onSave() {},
};

function mount(t: TestContext, dialog: (open: boolean) => ReactElement) {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  t.after(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  return async (open: boolean) => {
    await act(async () => root.render(dialog(open)));
    if (!open) {
      assert.equal(document.body.textContent, '');
      assert.equal(document.body.style.overflow, '');
    }
  };
}

const input = (selector: string) => document.querySelector<HTMLInputElement>(selector)!;
const click = (element: HTMLElement) => act(async () => element.click());
const type = (field: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(field.value, value);
});

test('dosage reopens without the unsaved change', async t => {
  const render = mount(t, isOpen => createElement(DosageModal, { ...callbacks, isOpen, prescription }));
  await render(true);
  await click(Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('Add Dose Change'))!);
  assert.ok(input('input[type=date]'));
  await render(false);
  await render(true);
  assert.equal(input('input[type=date]'), null);
});

test('reminder and tablet icon editors reopen with saved choices', async t => {
  const reminder = mount(t, isOpen => createElement(MedicationReminderModal, {
    ...callbacks, isOpen, prescription, doseLogs: [], async onSaveReminder() {}, async onUndoDose() {},
  }));
  await reminder(true);
  const checkbox = () => input('input[type=checkbox]');
  await click(checkbox());
  assert.ok(checkbox().checked);
  await reminder(false);
  await reminder(true);
  assert.equal(checkbox().checked, false);
  await reminder(false);

  const icon = mount(t, isOpen => createElement(TabletIconModal, { ...callbacks, isOpen, prescription }));
  const selected = () => document.querySelector('[aria-label="Tablet shape"] [aria-pressed=true]')!.textContent;
  await icon(true);
  const original = selected();
  await click(document.querySelector<HTMLButtonElement>('[aria-label="Tablet shape"] [aria-pressed=false]')!);
  assert.notEqual(selected(), original);
  await icon(false);
  await icon(true);
  assert.equal(selected(), original);
});

test('gallery reopens at the first photo', async t => {
  const render = mount(t, isOpen => createElement(PhotoGalleryModal, {
    isOpen, photoUrls: ['one', 'two'], prescriptionName: prescription.name, onClose() {},
  }));
  await render(true);
  await click(document.querySelector<HTMLButtonElement>('[aria-label="Next photo"]')!);
  assert.equal(document.querySelector('img')!.getAttribute('src'), 'two');
  await render(false);
  await render(true);
  assert.equal(document.querySelector('img')!.getAttribute('src'), 'one');
});

test('delivery resets quantity but keeps the retry ID across reopening', async t => {
  t.mock.method(console, 'error', () => {});
  const ids: string[] = [];
  const render = mount(t, isOpen => createElement(LogDeliveryModal, {
    ...callbacks, isOpen, prescription, onError() {},
    async onSave(_, event) {
      ids.push(event.eventId);
      if (ids.length === 1) throw new Error('Response lost');
    },
  }));
  await render(true);
  const submit = () => click(document.querySelector<HTMLButtonElement>('button[type=submit]')!);
  await submit();
  const quantity = () => input('input[type=number]');
  await type(quantity(), '12');
  await render(false);
  await render(true);
  assert.equal(quantity().value, '28');
  await submit();
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);
});

test('account dialogs discard typed fields and reload enrolled factors on reopen', async t => {
  // Isolate these UI tests from the Vite environment and all Firebase calls.
  const hooks = registerHooks({
    load(url, context, next) {
      const stub = (source: string) => ({ format: 'module', shortCircuit: true, source });
      if (url.endsWith('/firebase/config.ts')) {
        return stub('export function getFirebaseAuth() {} export function getFirebaseDb() {} export function getFirebaseStorage() {}');
      }
      if (url.endsWith('/services/userSettingsService.ts')) {
        return stub('export const MAX_EMAIL_THRESHOLDS = 10; export async function getUserSettings() { return {}; } export async function updateUserSettings() {}');
      }
      return next(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const { AccountSettings } = await import('../src/components/AccountSettings');
  const { MFASettings } = await import('../src/components/MFASettings');
  const { LinkProviderModal } = await import('../src/components/LinkProviderModal');
  const { DeleteAccountModal } = await import('../src/components/DeleteAccountModal');
  const account = { uid: 'test', providerData: [], emailVerified: true, _onReload() {} };
  const user = account as unknown as User;
  const props = { ...callbacks, user, onAccountDeleted() {}, async onConfirm() {} };
  const renderAccount = mount(t, isOpen => createElement(AccountSettings, { ...props, isOpen }));
  await renderAccount(true);
  const reminderDays = input('input[type=number]');
  const label = reminderDays.labels?.[0];
  assert.equal(label?.textContent?.trim(), 'Default email reminder days');
  assert.equal(label?.control, reminderDays);
  await type(reminderDays, '14');
  await act(async () => {
    reminderDays.dispatchEvent(new window.KeyboardEvent('keypress', { key: 'Enter', charCode: 13, bubbles: true }));
  });
  assert.ok(document.querySelector('button[aria-label="Remove 14 days threshold"]'));
  await type(reminderDays, '21');
  const add = Array.from(document.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Add');
  assert.ok(add);
  await click(add);
  assert.ok(document.querySelector('button[aria-label="Remove 21 days threshold"]'));
  await renderAccount(false);

  for (const [dialog, selector, value] of [
    [(isOpen: boolean) => createElement(AccountSettings, { ...props, isOpen }), 'input[type=number]', '15'],
    [(isOpen: boolean) => createElement(LinkProviderModal, { ...props, isOpen }), 'input[type=password]', 'example'],
    [(isOpen: boolean) => createElement(DeleteAccountModal, { ...props, isOpen }), 'input', 'DELETE'],
  ] as const) {
    const render = mount(t, dialog);
    await render(true);
    await type(input(selector), value);
    await render(false);
    await render(true);
    assert.equal(input(selector).value, '');
    await render(false);
  }
  const render = mount(t, isOpen => createElement(MFASettings, { ...props, isOpen }));
  await render(true);
  assert.match(document.body.textContent!, /MFA is not enabled/);
  await render(false);
  multiFactor(user).enrolledFactors.push({ uid: 'factor' } as MultiFactorInfo);
  await render(true);
  assert.match(document.body.textContent!, /MFA is enabled/);
});
