import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { DeleteCategoryModal } from '../src/components/DeleteCategoryModal';
import { DeleteConfirmationModal } from '../src/components/DeleteConfirmationModal';

const createdAt = Timestamp.fromMillis(0);

const dialogs = [
  {
    name: 'prescription',
    render: (id: string | null, callbacks: Callbacks) =>
      createElement(DeleteConfirmationModal, {
        ...callbacks,
        isOpen: id !== null,
        prescription: id === null ? null : {
          id, name: id, packSize: 30, dailyDose: 1, startDate: createdAt,
          startSupply: 30, supplyLog: [], createdAt,
        },
      }),
  },
  {
    name: 'category',
    render: (id: string | null, callbacks: Callbacks) =>
      createElement(DeleteCategoryModal, {
        ...callbacks,
        isOpen: id !== null,
        category: id === null ? null : { id, name: id, color: '#ff0000', createdAt },
      }),
  },
];

interface Callbacks {
  onConfirm: (item: { id: string }) => Promise<void>;
  onClose: () => void;
  onError: (message: string) => void;
}

for (const dialog of dialogs) {
  test(`${dialog.name} delete dialog resets after success and allows retry after failure`, async (t) => {
    const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
    const globals = {
      window: dom.window,
      document: dom.window.document,
      requestAnimationFrame: dom.window.requestAnimationFrame,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    Object.assign(globalThis, globals);
    t.after(() => {
      for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
    });
    t.mock.method(console, 'error');
    const root = createRoot(document.getElementById('root')!);

    try {
      let finishDeletion!: () => void;
      const deletion = new Promise<void>((resolve) => {
        finishDeletion = resolve;
      });
      const confirmed: string[] = [];
      const errors: string[] = [];
      const callbacks: Callbacks = {
        onConfirm: ({ id }) => {
          confirmed.push(id);
          if (confirmed.length === 1) return deletion;
          if (confirmed.length === 2) return Promise.reject(new Error('Simulated failure'));
          return Promise.resolve();
        },
        onClose: () => root.render(dialog.render(null, callbacks)),
        onError: (message) => errors.push(message),
      };
      const buttons = () => Array.from(document.querySelectorAll('button'));
      const confirm = () => {
        const [cancel, remove] = buttons();
        assert.equal(cancel.disabled, false);
        assert.equal(remove.disabled, false);
        assert.equal(remove.textContent, 'Delete');
        return act(() => remove.click());
      };

      await act(() => root.render(dialog.render('first', callbacks)));
      await confirm();
      assert.deepEqual(buttons().map(({ disabled }) => disabled), [true, true]);
      assert.equal(buttons()[1].textContent, 'Deleting...');
      await act(finishDeletion);
      assert.equal(buttons().length, 0);

      await act(() => root.render(dialog.render('second', callbacks)));
      await confirm();
      assert.deepEqual(errors, [`Error deleting ${dialog.name}. Please try again.`]);

      await confirm();
      assert.equal(buttons().length, 0);
      assert.deepEqual(confirmed, ['first', 'second', 'second']);
    } finally {
      await act(() => root.unmount());
      dom.window.close();
    }
  });
}
