import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { User } from 'firebase/auth';
import {
  ALICE,
  BOB,
  addDoc,
  addPhoto,
  addPrescription,
  captureConsole,
  docsFor,
  fake,
  leaksUrl,
  objectsFor,
  resetFake,
} from '../test/fakeFirebase';
import { deleteAccount, reauthenticateWithPassword } from '../services/authService';
import { DeleteAccountModal } from './DeleteAccountModal';

vi.mock('firebase/firestore', async () => (await import('../test/fakeFirebase')).firestore);
vi.mock('firebase/storage', async () => (await import('../test/fakeFirebase')).storage);
vi.mock('../firebase/config', async () => (await import('../test/fakeFirebase')).config);
vi.mock('../services/authService', () => ({
  deleteAccount: vi.fn(async () => {
    fake.log.push('auth:delete');
  }),
  reauthenticateWithPassword: vi.fn(async () => undefined),
  reauthenticateWithGoogle: vi.fn(async () => undefined),
}));

const alice = {
  uid: ALICE,
  email: 'alice@example.invalid',
  providerData: [{ providerId: 'password' }],
} as unknown as User;

function seed() {
  addPrescription(ALICE, 'rx-1', [addPhoto(ALICE, 'rx-1', 'a.jpg')]);
  addDoc(`users/${ALICE}/categories/cat-1`, { name: 'Synthetic category' });
  addDoc(`users/${ALICE}/settings/email`, { defaultEmailThresholds: [10] });
  addPrescription(BOB, 'rx-1', [addPhoto(BOB, 'rx-1', 'a.jpg')]);
}

function renderModal() {
  const props = {
    onClose: vi.fn(),
    onConfirm: vi.fn(async () => undefined),
    onError: vi.fn(),
  };
  render(<DeleteAccountModal user={alice} isOpen {...props} />);
  return props;
}

function confirmDelete() {
  fireEvent.change(screen.getByLabelText(/to confirm/i), { target: { value: 'DELETE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Delete Account' }));
}

function reauthenticate() {
  fireEvent.change(screen.getByLabelText(/enter your password/i), { target: { value: 'synthetic-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
}

beforeEach(() => {
  resetFake();
  seed();
});

afterEach(() => {
  cleanup();
});

describe('DeleteAccountModal', () => {
  it('asks for re-authentication before deleting anything', () => {
    renderModal();
    const before = [...docsFor(ALICE), ...objectsFor(ALICE)];

    confirmDelete();

    expect(screen.getByText('Re-authentication Required')).toBeTruthy();
    expect([...docsFor(ALICE), ...objectsFor(ALICE)]).toEqual(before);
    expect(fake.log).toEqual([]);
  });

  it('deletes nothing when re-authentication is cancelled', async () => {
    const props = renderModal();
    const before = [...docsFor(ALICE), ...objectsFor(ALICE)];

    confirmDelete();
    const cancels = screen.getAllByRole('button', { name: 'Cancel' });
    fireEvent.click(cancels[cancels.length - 1]);

    await waitFor(() => expect(screen.queryByText('Re-authentication Required')).toBeNull());
    expect(fake.log).toEqual([]);
    expect([...docsFor(ALICE), ...objectsFor(ALICE)]).toEqual(before);
    expect(deleteAccount).not.toHaveBeenCalled();
    expect(props.onConfirm).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Delete Account' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('deletes nothing when re-authentication fails', async () => {
    vi.mocked(reauthenticateWithPassword).mockRejectedValueOnce(
      Object.assign(new Error('synthetic'), { code: 'auth/wrong-password' })
    );
    captureConsole();
    const props = renderModal();

    confirmDelete();
    reauthenticate();

    await waitFor(() => expect(props.onError).toHaveBeenCalledWith('Incorrect password. Please try again.'));
    expect(fake.log).toEqual([]);
    expect(docsFor(ALICE)).toHaveLength(3);
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it('deletes photos, records and settings, then the Auth account, after re-authentication', async () => {
    const props = renderModal();

    confirmDelete();
    reauthenticate();

    await waitFor(() => expect(props.onConfirm).toHaveBeenCalled());
    expect(objectsFor(ALICE)).toEqual([]);
    expect(docsFor(ALICE)).toEqual([]);
    expect(fake.log[0]).toBe(`storage:delete:prescriptions/${ALICE}/rx-1/a.jpg`);
    expect(fake.log[fake.log.length - 1]).toBe('auth:delete');
    expect(objectsFor(BOB)).toHaveLength(1);
    expect(docsFor(BOB)).toHaveLength(1);
    expect(props.onClose).toHaveBeenCalled();
    expect(props.onError).not.toHaveBeenCalled();
  });

  it('keeps the account after a failed photo delete, says so, and can be retried', async () => {
    const lines = captureConsole();
    fake.failingObjects.set(`prescriptions/${ALICE}/rx-1/a.jpg`, 'storage/retry-limit-exceeded');
    const props = renderModal();

    confirmDelete();
    reauthenticate();

    await waitFor(() =>
      expect(props.onError).toHaveBeenCalledWith(
        "Some photos couldn't be deleted, so your prescriptions, settings and account were kept. Please try again."
      )
    );
    expect(deleteAccount).not.toHaveBeenCalled();
    expect(props.onConfirm).not.toHaveBeenCalled();
    expect(docsFor(ALICE)).toHaveLength(3);
    expect(lines.filter(leaksUrl)).toEqual([]);

    // Retry: the button is usable again and re-authentication is asked again.
    fake.failingObjects.clear();
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Delete Account' }) as HTMLButtonElement).disabled).toBe(false)
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete Account' }));
    reauthenticate();

    await waitFor(() => expect(props.onConfirm).toHaveBeenCalled());
    expect(docsFor(ALICE)).toEqual([]);
    expect(objectsFor(ALICE)).toEqual([]);
    expect(reauthenticateWithPassword).toHaveBeenCalledTimes(2);
  });

  it('can finish an account delete that was interrupted after the data went', async () => {
    captureConsole();
    vi.mocked(deleteAccount).mockRejectedValueOnce(
      Object.assign(new Error('synthetic'), { code: 'auth/network-request-failed' })
    );
    const props = renderModal();

    confirmDelete();
    reauthenticate();

    await waitFor(() =>
      expect(props.onError).toHaveBeenCalledWith(
        "Your data was deleted, but the account couldn't be removed. Please try again to finish."
      )
    );
    expect(docsFor(ALICE)).toEqual([]);
    expect(props.onConfirm).not.toHaveBeenCalled();

    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Delete Account' }) as HTMLButtonElement).disabled).toBe(false)
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete Account' }));
    reauthenticate();

    await waitFor(() => expect(props.onConfirm).toHaveBeenCalled());
    expect(deleteAccount).toHaveBeenCalledTimes(2);
  });
});
