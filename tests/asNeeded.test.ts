import { getScheduledDosesForDate } from '../src/utils/medicationReminders';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CalendarView } from '../src/components/CalendarView';
import { PrescriptionCard } from '../src/components/PrescriptionCard';
import { calculateSupplyInfo } from '../src/utils/supplyCalculator';

test('as-needed cards and calendar retain deliveries without estimating stock or order dates', () => {
  const now = new Date();
  const date = Timestamp.fromMillis(Date.UTC(now.getFullYear(), now.getMonth(), 12));
  const prescription = {
    id: 'prn', name: 'Example', packSize: 20, asNeeded: true, dailyDose: 0,
    startDate: date, createdAt: date, startSupply: 5, supplyLog: [{ date, quantity: 20 }],
  };
  assert.deepEqual(getScheduledDosesForDate([{ ...prescription,
    medicationReminder: { enabled: true, times: ["09:00"] },
  }], [], new Date(now.getFullYear(), now.getMonth(), 15)), []);
  const supplyInfo = calculateSupplyInfo(prescription);
  assert.equal(supplyInfo, null);
  assert.equal(calculateSupplyInfo({ ...prescription, dailyDose: 1 }), null);
  const card = renderToStaticMarkup(createElement(PrescriptionCard, {
    prescription, supplyInfo, categories: [],
    onManageDosage() {}, onManageReminders() {}, onLogDelivery() {}, onViewLogs() {}, onDelete() {},
  }));
  assert.match(card, /As needed/);
  assert.match(card, /Log Delivery/);
  assert.doesNotMatch(card, /tablets left|Order Today|Re-order Date|Run Out Date|Change Dose|daily reminder/);
  const calendar = renderToStaticMarkup(createElement(CalendarView, { prescriptions: [prescription] }));
  assert.match(calendar, /Example delivery \(20\)/);
  assert.doesNotMatch(calendar, /Reorder Example|Example runs out/);
});
