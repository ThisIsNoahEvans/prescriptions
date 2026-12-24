import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import type { Prescription, TabletIcon } from '../src/types';
import { civilDayFromLocalDate, civilDayToUtcDate, type CivilDay } from '../src/utils/civilDay';
import { calculateSupplyInfo } from '../src/utils/supplyCalculator';
import {
  DEFAULT_TABLET_ICON,
  TABLET_COLORS,
  TABLET_SHAPES,
  TABLET_SIZES,
  formatTabletIconLabel,
  getTabletContrastStrokes,
  getTabletSizeScale,
  isValidTabletIcon,
  normalizeTabletIcon,
  supportsScoreLine,
} from '../src/utils/tabletIcon';

const today = civilDayFromLocalDate(new Date());
const stored = (day: CivilDay) => Timestamp.fromDate(civilDayToUtcDate(day));

function withDom(t: { after: (fn: () => void) => void }) {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
    dom.window.close();
  });
}

const basePrescription: Prescription = {
  id: 'rx-icon-1',
  name: 'Atorvastatin',
  packSize: 28,
  dailyDose: 1,
  startDate: stored(today - 10),
  startSupply: 28,
  supplyLog: [],
  reorderBufferDays: 5,
  createdAt: stored(today - 10),
};

test('validates and normalizes tablet icons', () => {
  assert.equal(isValidTabletIcon(DEFAULT_TABLET_ICON), true);
  assert.equal(
    isValidTabletIcon({ shape: 'oval', size: 'large', color: '#2563eb', scored: true }),
    true,
  );
  assert.equal(isValidTabletIcon(null), false);
  assert.equal(isValidTabletIcon({ shape: 'star', size: 'medium', color: '#FFFFFF' }), false);
  assert.equal(isValidTabletIcon({ shape: 'round', size: 'huge', color: '#FFFFFF' }), false);
  assert.equal(isValidTabletIcon({ shape: 'round', size: 'medium', color: 'white' }), false);
  assert.equal(isValidTabletIcon({ shape: 'round', size: 'medium', color: '#FFF' }), false);
  assert.equal(
    isValidTabletIcon({ shape: 'round', size: 'medium', color: '#FFFFFF', scored: 'yes' }),
    false,
  );

  assert.deepEqual(
    normalizeTabletIcon({ shape: 'oval', size: 'large', color: '#2563eb', scored: true }),
    { shape: 'oval', size: 'large', color: '#2563EB', scored: true },
  );
  // Score line is stripped when false or unsupported (capsule / triangle).
  assert.deepEqual(
    normalizeTabletIcon({ shape: 'round', size: 'small', color: '#ffffff', scored: false }),
    { shape: 'round', size: 'small', color: '#FFFFFF' },
  );
  assert.deepEqual(
    normalizeTabletIcon({ shape: 'capsule', size: 'medium', color: '#ef4444', scored: true }),
    { shape: 'capsule', size: 'medium', color: '#EF4444' },
  );
  assert.equal(normalizeTabletIcon(null), null);
});

test('formats readable tablet icon labels and scales sizes distinctly', () => {
  assert.equal(
    formatTabletIconLabel({ shape: 'round', size: 'medium', color: '#FFFFFF', scored: true }),
    'Medium round white tablet, scored',
  );
  assert.equal(
    formatTabletIconLabel({ shape: 'capsule', size: 'large', color: '#EF4444', scored: true }),
    'Large capsule red tablet',
  );
  assert.ok(getTabletSizeScale('small') < getTabletSizeScale('medium'));
  assert.ok(getTabletSizeScale('medium') < getTabletSizeScale('large'));
  assert.equal(supportsScoreLine('round'), true);
  assert.equal(supportsScoreLine('capsule'), false);
  assert.equal(supportsScoreLine('triangle'), false);

  const light = getTabletContrastStrokes('#FFFFFF');
  const dark = getTabletContrastStrokes('#2563EB');
  assert.notEqual(light.detail, dark.detail);
});

test('TabletIconSvg renders every shape and size with score line only when supported', async (t) => {
  withDom(t);
  const { createRoot } = await import('react-dom/client');
  const { TabletIconSvg } = await import('../src/components/TabletIconSvg');
  const root = createRoot(document.getElementById('root')!);

  try {
    for (const shape of TABLET_SHAPES) {
      for (const size of TABLET_SIZES) {
        const icon: TabletIcon = {
          shape: shape.value,
          size: size.value,
          color: TABLET_COLORS[0].hex,
          scored: true,
        };
        await act(() => root.render(createElement(TabletIconSvg, { icon })));
        const svg = document.querySelector('svg');
        assert.ok(svg, `SVG missing for ${shape.value}/${size.value}`);
        assert.equal(svg.getAttribute('role'), 'img');
        assert.equal(svg.getAttribute('data-tablet-shape'), shape.value);
        assert.equal(svg.getAttribute('data-tablet-size'), size.value);
        assert.equal(svg.getAttribute('aria-label'), formatTabletIconLabel(icon));
      }
    }
  } finally {
    await act(() => root.unmount());
  }
});

test('TabletIconPicker updates shape, size, color, and score line', async (t) => {
  withDom(t);
  const { createRoot } = await import('react-dom/client');
  const { TabletIconPicker } = await import('../src/components/TabletIconPicker');
  const root = createRoot(document.getElementById('root')!);
  let current: TabletIcon = { ...DEFAULT_TABLET_ICON };

  const render = async () => {
    await act(() =>
      root.render(
        createElement(TabletIconPicker, {
          value: current,
          onChange: (next) => {
            current = next;
          },
          idPrefix: 'test-picker',
        }),
      ),
    );
  };

  try {
    await render();
    const clickButton = async (text: string, selector = 'button') => {
      const btn = [...document.querySelectorAll<HTMLButtonElement>(selector)].find(
        (el) => el.textContent?.trim() === text || el.getAttribute('aria-label') === text,
      );
      assert.ok(btn, `Button not found: ${text}`);
      await act(async () => btn.click());
      await render();
    };

    await clickButton('Oval');
    assert.equal(current.shape, 'oval');

    await clickButton('Large');
    assert.equal(current.size, 'large');

    await clickButton('Light blue');
    assert.equal(current.color, '#60A5FA');

    const checkbox = document.querySelector<HTMLInputElement>('#test-picker-scored');
    assert.ok(checkbox, 'Score line checkbox should exist for oval');
    await act(async () => checkbox.click());
    await render();
    assert.equal(current.scored, true);

    // Switching to capsule clears scored and hides the checkbox.
    await clickButton('Capsule');
    assert.equal(current.shape, 'capsule');
    assert.equal(current.scored, false);
    assert.equal(document.querySelector('#test-picker-scored'), null);
  } finally {
    await act(() => root.unmount());
  }
});

test('PrescriptionCard displays tablet icon when set and offers Add icon otherwise', async (t) => {
  withDom(t);
  const { createRoot } = await import('react-dom/client');
  const { PrescriptionCard } = await import('../src/components/PrescriptionCard');
  const root = createRoot(document.getElementById('root')!);
  const opened: string[] = [];

  const show = async (prescription: Prescription) => {
    await act(() =>
      root.render(
        createElement(PrescriptionCard, {
          prescription,
          supplyInfo: calculateSupplyInfo(prescription),
          categories: [],
          onLogDelivery: () => {},
          onViewLogs: () => {},
          onManageDosage: () => {},
          onManageTabletIcon: (rx) => opened.push(rx.id),
          onDelete: () => {},
        }),
      ),
    );
  };

  try {
    await show(basePrescription);
    const addBtn = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Set tablet icon for Atorvastatin"]',
    );
    assert.ok(addBtn, 'Add icon button should be shown when no tabletIcon is set');
    await act(async () => addBtn.click());

    const icon: TabletIcon = { shape: 'diamond', size: 'small', color: '#60A5FA', scored: true };
    await show({ ...basePrescription, tabletIcon: icon });
    const editBtn = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Edit tablet icon for Atorvastatin"]',
    );
    assert.ok(editBtn, 'Edit icon button should be shown when tabletIcon is set');
    const svg = editBtn.querySelector('svg[data-tablet-shape="diamond"]');
    assert.ok(svg, 'Rendered tablet SVG should reflect the saved shape');
    assert.equal(svg.getAttribute('data-tablet-size'), 'small');
    await act(async () => editBtn.click());

    assert.deepEqual(opened, ['rx-icon-1', 'rx-icon-1']);
  } finally {
    await act(() => root.unmount());
  }
});
