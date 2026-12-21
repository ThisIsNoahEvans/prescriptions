import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Prescription } from '../types';
import { PhotoCleanupError } from '../services/storageService';
import { captureConsole, leaksUrl } from '../test/fakeFirebase';
import { DeleteConfirmationModal } from './DeleteConfirmationModal';

vi.mock('firebase/firestore', async () => (await import('../test/fakeFirebase')).firestore);
vi.mock('firebase/storage', async () => (await import('../test/fakeFirebase')).storage);
vi.mock('../firebase/config', async () => (await import('../test/fakeFirebase')).config);

const prescription = { id: 'rx-1', name: 'Synthetic medicine' } as Prescription;

afterEach(() => {
  cleanup();
});

describe('DeleteConfirmationModal', () => {
  it('tells the user the prescription was kept when its photos could not be deleted', async () => {
    const lines = captureConsole();
    const onError = vi.fn();
    const onClose = vi.fn();
    render(
      <DeleteConfirmationModal
        prescription={prescription}
        isOpen
        onClose={onClose}
        onConfirm={vi.fn(async () => {
          throw new PhotoCleanupError(2, 'storage/retry-limit-exceeded');
        })}
        onError={onError}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(
        "Couldn't delete 2 of its photos, so the prescription was kept. Please try again."
      )
    );
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(false);
    expect(lines.filter(leaksUrl)).toEqual([]);
  });
});
