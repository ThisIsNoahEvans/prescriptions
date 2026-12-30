import { isPaused } from './supplyMath';
import type { Category, DoseLog, Prescription } from '../types';
import {
  civilDayFromLocalDate,
  civilDayFromStoredDate,
  formatCivilDay,
} from './civilDay';
import { resolveDeliveries } from './deliveryCorrections';
import { formatDailyDose } from './dosage';
import { calculateSupplyInfo } from './supplyCalculator';

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

/**
 * Escapes a single CSV cell according to RFC 4180 and neutralises spreadsheet
 * formula injection for string values starting with =, +, -, @, tab, or CR.
 */
export function csvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && FORMULA_PREFIX.test(text)) {
    text = `'${text}`;
  }
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function csvRow(cells: Array<string | number | boolean | null | undefined>): string {
  return cells.map(csvCell).join(',');
}

/** Escapes text for safe insertion into generated HTML. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Local calendar date stamp in YYYY-MM-DD format for export filenames. */
export function exportDateStamp(now: Date = new Date()): string {
  return formatCivilDay(civilDayFromLocalDate(now));
}

function safeTimestampIso(value: unknown): string {
  if (value && typeof (value as { toDate?: () => Date }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  return '';
}

function safeStoredDay(value: unknown): string {
  if (value && typeof (value as { toDate?: () => Date }).toDate === 'function') {
    return formatCivilDay(civilDayFromStoredDate((value as { toDate: () => Date }).toDate()));
  }
  return '';
}

function categoryNameMap(categories: readonly Category[]): Map<string, string> {
  return new Map(categories.map((cat) => [cat.id, cat.name]));
}

function sortedPrescriptions(prescriptions: readonly Prescription[]): Prescription[] {
  return [...prescriptions].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  );
}

export function buildPrescriptionsCsv(
  prescriptions: readonly Prescription[],
  categories: readonly Category[],
  now: Date = new Date()
): string {
  const names = categoryNameMap(categories);
  const header = csvRow([
    'Name',
    'Category',
    'Type',
    'Daily Dose',
    'Current Supply',
    'Days Remaining',
    'Run Out Date',
    'Reorder Date',
    'Reorder Lead Time (Days)',
    'Pack Size',
    'Start Date',
    'Start Supply',
    'Active Deliveries',
    'Last Delivery Date',
    'Reminder Thresholds (Days)',
    'Daily Reminders',
    'Notes',
  ]);

  const rows = sortedPrescriptions(prescriptions).map((prescription) => {
    const paused = isPaused(prescription);
    const stock = calculateSupplyInfo(prescription, now);
    const supply = paused ? null : stock;
    const activeDeliveries = resolveDeliveries(
      prescription.supplyLog,
      prescription.supplyCorrections
    ).filter((d) => !d.removed);

    const deliveryDays = activeDeliveries
      .map((d) => safeStoredDay(d.date))
      .filter(Boolean)
      .sort();
    const lastDeliveryDay = deliveryDays.length > 0 ? deliveryDays[deliveryDays.length - 1] : '';

    const category = prescription.categoryId ? names.get(prescription.categoryId) ?? '' : '';
    const isAsNeeded = Boolean(prescription.asNeeded);
    const dailyDose = isAsNeeded
      ? '0'
      : formatDailyDose(stock ? stock.currentDailyDose : prescription.dailyDose);

    const reminders = prescription.medicationReminder?.enabled
      ? prescription.medicationReminder.times.join('; ')
      : '';

    const thresholds = prescription.emailThresholds?.length
      ? prescription.emailThresholds.join('; ')
      : '';

    return csvRow([
      prescription.name,
      category,
      paused ? 'Paused' : isAsNeeded ? 'As needed' : 'Daily',
      dailyDose,
      stock ? formatDailyDose(stock.currentSupply) : '',
      supply ? supply.daysRemaining : '',
      supply && supply.hasCoverage ? formatCivilDay(civilDayFromLocalDate(supply.runOutDate)) : '',
      supply ? formatCivilDay(civilDayFromLocalDate(supply.reorderDate)) : '',
      prescription.reorderBufferDays ?? 10,
      prescription.packSize,
      safeStoredDay(prescription.startDate),
      prescription.startSupply,
      activeDeliveries.length,
      lastDeliveryDay,
      thresholds,
      reminders,
      prescription.notes ?? '',
    ]);
  });

  return [header, ...rows].join('\r\n') + '\r\n';
}

export function buildDeliveriesCsv(prescriptions: readonly Prescription[]): string {
  const header = csvRow([
    'Prescription',
    'Status',
    'Date',
    'Quantity',
    'Original Date',
    'Original Quantity',
    'Corrected At',
  ]);

  interface DeliveryExportRow {
    prescriptionName: string;
    status: string;
    date: string;
    quantity: number;
    originalDate: string;
    originalQuantity: number;
    correctedAt: string;
  }

  const allRows: DeliveryExportRow[] = [];
  for (const prescription of prescriptions) {
    const resolved = resolveDeliveries(prescription.supplyLog, prescription.supplyCorrections);
    for (const delivery of resolved) {
      const status = delivery.removed
        ? 'Removed'
        : delivery.correctedAt
          ? 'Corrected'
          : 'Active';
      allRows.push({
        prescriptionName: prescription.name,
        status,
        date: safeStoredDay(delivery.date),
        quantity: delivery.quantity,
        originalDate: safeStoredDay(delivery.original.date),
        originalQuantity: delivery.original.quantity,
        correctedAt: safeTimestampIso(delivery.correctedAt),
      });
    }
  }

  allRows.sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return a.prescriptionName.localeCompare(b.prescriptionName, undefined, {
      sensitivity: 'base',
    });
  });

  const rows = allRows.map((row) =>
    csvRow([
      row.prescriptionName,
      row.status,
      row.date,
      row.quantity,
      row.originalDate,
      row.originalQuantity,
      row.correctedAt,
    ])
  );

  return [header, ...rows].join('\r\n') + '\r\n';
}

export interface JsonExportPayload {
  version: 1;
  exportedAt: string;
  categories: Array<{
    id: string;
    name: string;
    color: string;
    createdAt: string;
  }>;
  prescriptions: Array<{
    id: string;
    name: string;
    categoryId: string | null;
    categoryName: string | null;
    packSize: number;
    dailyDose: number;
    asNeeded: boolean;
    pauseLog: string[];
    doseChanges: Array<{ effectiveDate: string; dailyDose: number }>;
    startDate: string;
    startSupply: number;
    reorderBufferDays: number;
    emailThresholds: number[] | null;
    medicationReminder: { enabled: boolean; times: string[] } | null;
    notes: string;
    supplyLog: Array<{ eventId: string | null; date: string; quantity: number }>;
    supplyCorrections: Array<{
      correctionId: string;
      deliveryId: string;
      date: string;
      quantity: number;
      correctedAt: string;
    }>;
    createdAt: string;
  }>;
  doseLogs: Array<{
    id: string;
    prescriptionId: string;
    prescriptionName: string;
    date: string;
    scheduledTime: string;
    status: string;
    loggedAt: string;
  }>;
}

export function buildJsonExport(
  prescriptions: readonly Prescription[],
  categories: readonly Category[],
  doseLogs: readonly DoseLog[],
  now: Date = new Date()
): string {
  const names = categoryNameMap(categories);
  const payload: JsonExportPayload = {
    version: 1,
    exportedAt: now.toISOString(),
    categories: [...categories]
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
      .map((cat) => ({
        id: cat.id,
        name: cat.name,
        color: cat.color,
        createdAt: safeTimestampIso(cat.createdAt),
      })),
    prescriptions: sortedPrescriptions(prescriptions).map((p) => ({
      id: p.id,
      name: p.name,
      categoryId: p.categoryId ?? null,
      categoryName: p.categoryId ? names.get(p.categoryId) ?? null : null,
      packSize: p.packSize,
      dailyDose: p.dailyDose,
      asNeeded: Boolean(p.asNeeded),
      pauseLog: (p.pauseLog ?? []).map(safeStoredDay),
      doseChanges: (p.doseChanges ?? []).map((change) => ({
        effectiveDate: safeStoredDay(change.effectiveDate),
        dailyDose: change.dailyDose,
      })),
      startDate: safeStoredDay(p.startDate),
      startSupply: p.startSupply,
      reorderBufferDays: p.reorderBufferDays ?? 10,
      emailThresholds: p.emailThresholds ?? null,
      medicationReminder: p.medicationReminder ?? null,
      notes: p.notes ?? '',
      supplyLog: (p.supplyLog ?? []).map((entry) => ({
        eventId: entry.eventId ?? null,
        date: safeStoredDay(entry.date),
        quantity: entry.quantity,
      })),
      supplyCorrections: (p.supplyCorrections ?? []).map((correction) => ({
        correctionId: correction.correctionId,
        deliveryId: correction.deliveryId,
        date: safeStoredDay(correction.date),
        quantity: correction.quantity,
        correctedAt: safeTimestampIso(correction.correctedAt),
      })),
      createdAt: safeTimestampIso(p.createdAt),
    })),
    doseLogs: [...doseLogs]
      .sort((a, b) => (a.date !== b.date ? b.date.localeCompare(a.date) : b.scheduledTime.localeCompare(a.scheduledTime)))
      .map((log) => ({
        id: log.id,
        prescriptionId: log.prescriptionId,
        prescriptionName: log.prescriptionName,
        date: log.date,
        scheduledTime: log.scheduledTime,
        status: log.status,
        loggedAt: safeTimestampIso(log.loggedAt),
      })),
  };

  return JSON.stringify(payload, null, 2);
}

export function buildPrintableHtml(
  prescriptions: readonly Prescription[],
  categories: readonly Category[],
  now: Date = new Date()
): string {
  const names = categoryNameMap(categories);
  const stamp = exportDateStamp(now);
  const today = civilDayFromLocalDate(now);
  const items = sortedPrescriptions(prescriptions);

  let dueCount = 0;
  const prescriptionRows = items
    .map((p) => {
      const paused = isPaused(p);
      const stock = calculateSupplyInfo(p, now);
      const supply = paused ? null : stock;
      const isAsNeeded = Boolean(p.asNeeded);
      const category = p.categoryId ? names.get(p.categoryId) ?? '' : '';
      const runOutStr =
        supply && supply.hasCoverage ? formatCivilDay(civilDayFromLocalDate(supply.runOutDate)) : '—';
      const reorderDay = supply ? civilDayFromLocalDate(supply.reorderDate) : null;
      const reorderStr = reorderDay ? formatCivilDay(reorderDay) : '—';
      const isDue = supply && (!supply.hasCoverage || civilDayFromLocalDate(supply.reorderDate) <= today);
      if (isDue) dueCount += 1;

      const doseStr = paused ? 'Paused' : isAsNeeded
        ? 'As needed'
        : `${formatDailyDose(supply ? supply.currentDailyDose : p.dailyDose)} / day`;
      const supplyStr = paused && stock ? formatDailyDose(stock.currentSupply) : isAsNeeded
        ? '—'
        : supply
          ? `${formatDailyDose(supply.currentSupply)} (${supply.daysRemaining}d)`
          : '—';

      return `
        <tr>
          <td>
            <div class="med-name">${escapeHtml(p.name)}</div>
            ${category ? `<div class="muted">${escapeHtml(category)}</div>` : ''}
            ${p.notes ? `<div class="notes">${escapeHtml(p.notes)}</div>` : ''}
          </td>
          <td>${escapeHtml(doseStr)}</td>
          <td>${escapeHtml(supplyStr)}</td>
          <td>${escapeHtml(reorderStr)}${isDue ? ' <span class="badge">Due</span>' : ''}</td>
          <td>${escapeHtml(runOutStr)}</td>
          <td>${escapeHtml(String(p.reorderBufferDays ?? 10))}d</td>
        </tr>`;
    })
    .join('\n');

  const deliveryEntries: Array<{
    name: string;
    status: string;
    date: string;
    quantity: number;
  }> = [];

  for (const p of items) {
    for (const d of resolveDeliveries(p.supplyLog, p.supplyCorrections)) {
      deliveryEntries.push({
        name: p.name,
        status: d.removed ? 'Removed' : d.correctedAt ? 'Corrected' : 'Active',
        date: safeStoredDay(d.date),
        quantity: d.quantity,
      });
    }
  }
  deliveryEntries.sort((a, b) => (a.date !== b.date ? b.date.localeCompare(a.date) : a.name.localeCompare(b.name)));

  const deliverySection =
    deliveryEntries.length > 0
      ? `
        <h2>Delivery History (${deliveryEntries.length})</h2>
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Prescription</th>
              <th>Quantity</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${deliveryEntries
              .map(
                (entry) => `
              <tr>
                <td>${escapeHtml(entry.date)}</td>
                <td>${escapeHtml(entry.name)}</td>
                <td>${escapeHtml(String(entry.quantity))}</td>
                <td>${escapeHtml(entry.status)}</td>
              </tr>`
              )
              .join('\n')}
          </tbody>
        </table>`
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Prescription Tracker Export - ${escapeHtml(stamp)}</title>
  <style>
    @page { margin: 16mm; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      color: #111827;
      margin: 0;
      padding: 24px;
      font-size: 12px;
      line-height: 1.4;
    }
    header {
      border-bottom: 2px solid #1d4ed8;
      padding-bottom: 12px;
      margin-bottom: 18px;
    }
    h1 {
      margin: 0 0 4px 0;
      font-size: 20px;
      color: #1e3a8a;
    }
    h2 {
      margin: 24px 0 8px 0;
      font-size: 14px;
      color: #111827;
    }
    .meta {
      color: #4b5563;
      font-size: 11px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 8px;
    }
    th, td {
      border-bottom: 1px solid #d1d5db;
      padding: 8px 6px;
      text-align: left;
      vertical-align: top;
    }
    th {
      background: #f3f4f6;
      font-weight: 600;
      font-size: 11px;
      color: #374151;
    }
    tr { break-inside: avoid; }
    .med-name { font-weight: 600; }
    .muted { color: #6b7280; font-size: 11px; }
    .notes { color: #374151; font-size: 10.5px; margin-top: 2px; white-space: pre-wrap; }
    .badge {
      display: inline-block;
      padding: 1px 5px;
      font-size: 10px;
      font-weight: 600;
      border-radius: 4px;
      background: #fef3c7;
      color: #92400e;
    }
    footer {
      margin-top: 24px;
      padding-top: 8px;
      border-top: 1px solid #e5e7eb;
      font-size: 10px;
      color: #6b7280;
    }
  </style>
</head>
<body>
  <header>
    <h1>Prescription Tracker Summary</h1>
    <div class="meta">
      Exported ${escapeHtml(stamp)} &middot; ${items.length} ${items.length === 1 ? 'prescription' : 'prescriptions'}${dueCount > 0 ? ` &middot; ${dueCount} due to reorder` : ''}
    </div>
  </header>
  ${
    items.length === 0
      ? '<p>No prescriptions to display.</p>'
      : `<table>
          <thead>
            <tr>
              <th>Medication</th>
              <th>Daily Dose</th>
              <th>Current Supply</th>
              <th>Reorder By</th>
              <th>Last Covered Day</th>
              <th>Lead Time</th>
            </tr>
          </thead>
          <tbody>
            ${prescriptionRows}
          </tbody>
        </table>`
  }
  ${deliverySection}
  <footer>
    Supply is an estimate based on the quantities and deliveries recorded. Always check remaining tablets and follow your prescription label.
  </footer>
</body>
</html>`;
}

export function triggerDownload(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function printExportHtml(html: string): boolean {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.setAttribute('aria-hidden', 'true');

  const cleanup = () => {
    setTimeout(() => {
      if (iframe.parentNode) {
        iframe.parentNode.removeChild(iframe);
      }
    }, 1000);
  };

  iframe.onload = () => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      cleanup();
    }
  };

  iframe.srcdoc = html;
  document.body.appendChild(iframe);
  return true;
}
