import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Timestamp } from 'firebase/firestore';
import type { Category, DoseLog, Prescription } from '../src/types.ts';
import {
  buildDeliveriesCsv,
  buildJsonExport,
  buildPrescriptionsCsv,
  buildPrintableHtml,
  csvCell,
  escapeHtml,
  exportDateStamp,
} from '../src/utils/exportData.ts';
import { storedDate } from './support/supplyFixtures.ts';

const ts = (iso: string) => ({ toDate: () => storedDate(iso) }) as unknown as Timestamp;
const instant = (iso: string) => ({ toDate: () => new Date(iso) }) as unknown as Timestamp;

const categories: Category[] = [
  { id: 'cat-1', name: 'Heart', color: '#2563EB', createdAt: instant('2026-01-01T00:00:00.000Z') },
];

const prescriptions: Prescription[] = [
  {
    id: 'rx-b',
    name: 'Zyrtec, 10mg',
    packSize: 30,
    dailyDose: 0,
    asNeeded: true,
    startDate: ts('2026-01-01'),
    startSupply: 15,
    supplyLog: [],
    notes: 'For allergies\nTake when needed',
    createdAt: instant('2026-01-01T00:00:00.000Z'),
  },
  {
    id: 'rx-a',
    name: 'Aspirin',
    packSize: 28,
    dailyDose: 1,
    startDate: ts('2026-01-01'),
    startSupply: 10,
    supplyLog: [
      { eventId: 'del-1', date: ts('2026-01-05'), quantity: 28 },
      { eventId: 'del-2', date: ts('2026-01-20'), quantity: 28 },
    ],
    supplyCorrections: [
      {
        correctionId: 'cor-1',
        deliveryId: 'del-1',
        date: ts('2026-01-06'),
        quantity: 30,
        correctedAt: instant('2026-01-07T09:00:00.000Z'),
      },
      {
        correctionId: 'cor-2',
        deliveryId: 'del-2',
        date: ts('2026-01-20'),
        quantity: 0,
        correctedAt: instant('2026-01-21T10:00:00.000Z'),
      },
    ],
    categoryId: 'cat-1',
    reorderBufferDays: 7,
    emailThresholds: [14, 7],
    medicationReminder: { enabled: true, times: ['08:00', '20:00'] },
    notes: '=SUM(A1:A2)',
    createdAt: instant('2026-01-01T00:00:00.000Z'),
  },
];

const doseLogs: DoseLog[] = [
  {
    id: 'dose-1',
    prescriptionId: 'rx-a',
    prescriptionName: 'Aspirin',
    date: '2026-01-10',
    scheduledTime: '08:00',
    status: 'taken',
    loggedAt: instant('2026-01-10T08:05:00.000Z'),
  },
];

const now = new Date(2026, 0, 10, 12, 0, 0);

test('csvCell escapes RFC 4180 characters and neutralises formula prefixes', () => {
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(undefined), '');
  assert.equal(csvCell(42), '42');
  assert.equal(csvCell(-5), '-5');
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('line1\nline2'), '"line1\nline2"');
  assert.equal(csvCell('=1+1'), "'=1+1");
  assert.equal(csvCell('+cmd'), "'+cmd");
  assert.equal(csvCell('-cmd'), "'-cmd");
  assert.equal(csvCell('@cmd'), "'@cmd");
});

test('escapeHtml escapes HTML special characters', () => {
  assert.equal(
    escapeHtml(`<script>alert("x" & 'y')</script>`),
    '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;'
  );
});

test('exportDateStamp returns local YYYY-MM-DD', () => {
  assert.equal(exportDateStamp(now), '2026-01-10');
});

test('buildPrescriptionsCsv sorts by name, resolves categories, handles as-needed and corrections', () => {
  const csv = buildPrescriptionsCsv(prescriptions, categories, now);
  const lines = csv.trimEnd().split('\r\n');
  assert.equal(lines.length, 3); // header + 2 prescriptions (Zyrtec's embedded \n stays inside its quoted cell)
  assert.ok(lines[0].startsWith('Name,Category,Type,Daily Dose,Current Supply,Days Remaining,'));

  // First data row is Aspirin (alphabetically before Zyrtec)
  const aspirinRow = lines[1];
  assert.ok(aspirinRow.startsWith('Aspirin,Heart,Daily,1,'));
  assert.ok(aspirinRow.includes(',1,2026-01-06,')); // 1 active delivery after del-2 removed, corrected date 2026-01-06
  assert.ok(aspirinRow.includes(',14; 7,08:00; 20:00,'));
  assert.ok(aspirinRow.endsWith(",'=SUM(A1:A2)"));

  // Second data row is Zyrtec (quoted name and multiline quoted notes)
  const zyrtecCsv = lines.slice(2).join('\r\n');
  assert.ok(zyrtecCsv.startsWith('"Zyrtec, 10mg",,As needed,0,,,,'));
  assert.ok(zyrtecCsv.endsWith('"For allergies\nTake when needed"'));
});

test('buildDeliveriesCsv includes Active, Corrected, and Removed statuses with originals', () => {
  const csv = buildDeliveriesCsv(prescriptions);
  const lines = csv.trimEnd().split('\r\n');
  assert.equal(lines.length, 3);
  assert.equal(
    lines[0],
    'Prescription,Status,Date,Quantity,Original Date,Original Quantity,Corrected At'
  );
  // Sorted newest first: 2026-01-20 (removed) before 2026-01-06 (corrected)
  assert.equal(
    lines[1],
    'Aspirin,Removed,2026-01-20,0,2026-01-20,28,2026-01-21T10:00:00.000Z'
  );
  assert.equal(
    lines[2],
    'Aspirin,Corrected,2026-01-06,30,2026-01-05,28,2026-01-07T09:00:00.000Z'
  );
});

test('buildJsonExport outputs versioned structured backup', () => {
  const raw = buildJsonExport(prescriptions, categories, doseLogs, now);
  const parsed = JSON.parse(raw);

  assert.equal(parsed.version, 1);
  assert.equal(parsed.exportedAt, now.toISOString());
  assert.equal(parsed.categories.length, 1);
  assert.equal(parsed.categories[0].name, 'Heart');

  assert.equal(parsed.prescriptions.length, 2);
  const aspirin = parsed.prescriptions[0];
  assert.equal(aspirin.name, 'Aspirin');
  assert.equal(aspirin.categoryName, 'Heart');
  assert.equal(aspirin.startDate, '2026-01-01');
  assert.equal(aspirin.supplyLog.length, 2);
  assert.equal(aspirin.supplyCorrections.length, 2);
  assert.equal(aspirin.supplyCorrections[0].date, '2026-01-06');

  assert.equal(parsed.doseLogs.length, 1);
  assert.equal(parsed.doseLogs[0].status, 'taken');
});

test('buildPrintableHtml escapes user data and renders summary and deliveries', () => {
  const xssRx: Prescription = {
    id: 'rx-xss',
    name: '<img src=x onerror=alert(1)>',
    packSize: 10,
    dailyDose: 1,
    startDate: ts('2026-01-01'),
    startSupply: 5,
    supplyLog: [{ eventId: 'd1', date: ts('2026-01-02'), quantity: 10 }],
    notes: '<script>evil()</script>',
    createdAt: instant('2026-01-01T00:00:00.000Z'),
  };

  const html = buildPrintableHtml([xssRx], categories, now);
  assert.ok(html.includes('Prescription Tracker Summary'));
  assert.ok(html.includes('Exported 2026-01-10'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('&lt;script&gt;evil()&lt;/script&gt;'));
  assert.ok(!html.includes('<script>evil()</script>'));
  assert.ok(html.includes('Delivery History (1)'));
});

test('buildPrintableHtml handles empty list cleanly', () => {
  const html = buildPrintableHtml([], [], now);
  assert.ok(html.includes('No prescriptions to display.'));
  assert.ok(!html.includes('Delivery History'));
});

test('paused exports retain stock and history without predicting a reorder date', () => {
  const records = [{ ...prescriptions[1], pauseLog: [ts('2026-01-02')] }];
  assert.match(buildPrescriptionsCsv(records, categories, now), /,Paused,1,38,,,,7,/);
  const html = buildPrintableHtml(records, categories, now);
  assert.match(html, /Paused/);
  assert.doesNotMatch(html, /class="badge">Due/);
  const backup = JSON.parse(buildJsonExport(records, categories, doseLogs, now));
  assert.deepEqual(backup.prescriptions[0].pauseLog, ['2026-01-02']);
});
