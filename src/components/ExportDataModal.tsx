import { useMemo, useState } from 'react';
import { Modal } from './Modal';
import type { Category, DoseLog, Prescription } from '../types';
import { resolveDeliveries } from '../utils/deliveryCorrections';
import {
  buildDeliveriesCsv,
  buildJsonExport,
  buildPrescriptionsCsv,
  buildPrintableHtml,
  exportDateStamp,
  printExportHtml,
  triggerDownload,
} from '../utils/exportData';
import { logSafeError } from '../utils/safeLog';

interface ExportDataModalProps {
  isOpen: boolean;
  onClose: () => void;
  prescriptions: readonly Prescription[];
  categories: readonly Category[];
  doseLogs: readonly DoseLog[];
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

export function ExportDataModal({
  isOpen,
  onClose,
  prescriptions,
  categories,
  doseLogs,
  onSuccess,
  onError,
}: ExportDataModalProps) {
  const [busyFormat, setBusyFormat] = useState<string | null>(null);

  const deliveryCount = useMemo(
    () =>
      prescriptions.reduce(
        (sum, p) => sum + resolveDeliveries(p.supplyLog, p.supplyCorrections).length,
        0
      ),
    [prescriptions]
  );

  const hasAnyData = prescriptions.length > 0 || categories.length > 0 || doseLogs.length > 0;

  const runExport = (format: string, action: () => void, message: string) => {
    setBusyFormat(format);
    try {
      action();
      onSuccess(message);
    } catch (error) {
      logSafeError('Error exporting data', error);
      onError('Could not export your data. Please try again.');
    } finally {
      setBusyFormat(null);
    }
  };

  const handlePrintPdf = () => {
    runExport(
      'pdf',
      () => {
        const html = buildPrintableHtml(prescriptions, categories);
        printExportHtml(html);
      },
      'Opened print dialog. Choose Save as PDF to export a PDF.'
    );
  };

  const handlePrescriptionsCsv = () => {
    const stamp = exportDateStamp();
    runExport(
      'prescriptions-csv',
      () => {
        const csv = buildPrescriptionsCsv(prescriptions, categories);
        triggerDownload(csv, `prescriptions-${stamp}.csv`, 'text/csv;charset=utf-8');
      },
      'Downloaded prescriptions CSV.'
    );
  };

  const handleDeliveriesCsv = () => {
    const stamp = exportDateStamp();
    runExport(
      'deliveries-csv',
      () => {
        const csv = buildDeliveriesCsv(prescriptions);
        triggerDownload(csv, `deliveries-${stamp}.csv`, 'text/csv;charset=utf-8');
      },
      'Downloaded deliveries CSV.'
    );
  };

  const handleJsonBackup = () => {
    const stamp = exportDateStamp();
    runExport(
      'json',
      () => {
        const json = buildJsonExport(prescriptions, categories, doseLogs);
        triggerDownload(json, `prescriptions-backup-${stamp}.json`, 'application/json;charset=utf-8');
      },
      'Downloaded JSON backup.'
    );
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} maxWidth="2xl" contentClassName="p-6 sm:p-8">
      <div className="flex justify-between items-start mb-6">
        <div>
          <h2 className="text-2xl font-semibold text-gray-900 dark:text-white">Export Data</h2>
          <p className="text-sm text-gray-600 dark:text-gray-300 mt-1">
            Download your prescriptions and history for records or sharing.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 transition-colors"
          aria-label="Close"
        >
          <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
        <div className="p-3 bg-gray-50 dark:bg-gray-700 rounded-lg border border-gray-200 dark:border-gray-600">
          <p className="text-xs font-medium text-gray-500 dark:text-gray-400">Prescriptions</p>
          <p className="text-lg font-bold text-gray-900 dark:text-white">{prescriptions.length}</p>
        </div>
        <div className="p-3 bg-gray-50 dark:bg-gray-700 rounded-lg border border-gray-200 dark:border-gray-600">
          <p className="text-xs font-medium text-gray-500 dark:text-gray-400">Categories</p>
          <p className="text-lg font-bold text-gray-900 dark:text-white">{categories.length}</p>
        </div>
        <div className="p-3 bg-gray-50 dark:bg-gray-700 rounded-lg border border-gray-200 dark:border-gray-600">
          <p className="text-xs font-medium text-gray-500 dark:text-gray-400">Deliveries</p>
          <p className="text-lg font-bold text-gray-900 dark:text-white">{deliveryCount}</p>
        </div>
        <div className="p-3 bg-gray-50 dark:bg-gray-700 rounded-lg border border-gray-200 dark:border-gray-600">
          <p className="text-xs font-medium text-gray-500 dark:text-gray-400">Dose logs</p>
          <p className="text-lg font-bold text-gray-900 dark:text-white">{doseLogs.length}</p>
        </div>
      </div>

      <div className="space-y-3">
        <button
          type="button"
          onClick={handlePrintPdf}
          disabled={prescriptions.length === 0 || busyFormat !== null}
          className="w-full text-left p-4 rounded-lg border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 hover:bg-gray-100 dark:hover:bg-gray-600 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-between gap-4"
        >
          <div>
            <p className="text-sm font-semibold text-gray-900 dark:text-white">PDF / Print Report</p>
            <p className="text-xs text-gray-600 dark:text-gray-300 mt-0.5">
              Formatted summary of current stock, reorder dates, and deliveries.
            </p>
          </div>
          <span className="text-xs font-semibold text-blue-700 dark:text-blue-300 flex-shrink-0">
            Save PDF
          </span>
        </button>

        <button
          type="button"
          onClick={handlePrescriptionsCsv}
          disabled={prescriptions.length === 0 || busyFormat !== null}
          className="w-full text-left p-4 rounded-lg border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 hover:bg-gray-100 dark:hover:bg-gray-600 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-between gap-4"
        >
          <div>
            <p className="text-sm font-semibold text-gray-900 dark:text-white">Prescriptions CSV</p>
            <p className="text-xs text-gray-600 dark:text-gray-300 mt-0.5">
              Spreadsheet of medications, doses, supply estimates, dates, and notes.
            </p>
          </div>
          <span className="text-xs font-semibold text-blue-700 dark:text-blue-300 flex-shrink-0">
            Download CSV
          </span>
        </button>

        <button
          type="button"
          onClick={handleDeliveriesCsv}
          disabled={deliveryCount === 0 || busyFormat !== null}
          className="w-full text-left p-4 rounded-lg border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 hover:bg-gray-100 dark:hover:bg-gray-600 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-between gap-4"
        >
          <div>
            <p className="text-sm font-semibold text-gray-900 dark:text-white">Deliveries CSV</p>
            <p className="text-xs text-gray-600 dark:text-gray-300 mt-0.5">
              Full delivery log including corrected and removed entries.
            </p>
          </div>
          <span className="text-xs font-semibold text-blue-700 dark:text-blue-300 flex-shrink-0">
            Download CSV
          </span>
        </button>

        <button
          type="button"
          onClick={handleJsonBackup}
          disabled={!hasAnyData || busyFormat !== null}
          className="w-full text-left p-4 rounded-lg border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 hover:bg-gray-100 dark:hover:bg-gray-600 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-between gap-4"
        >
          <div>
            <p className="text-sm font-semibold text-gray-900 dark:text-white">JSON Backup</p>
            <p className="text-xs text-gray-600 dark:text-gray-300 mt-0.5">
              Complete structured export of prescriptions, categories, deliveries, and dose history.
            </p>
          </div>
          <span className="text-xs font-semibold text-blue-700 dark:text-blue-300 flex-shrink-0">
            Download JSON
          </span>
        </button>
      </div>

      <p className="text-xs text-gray-500 dark:text-gray-400 mt-5">
        Pack photos are not included in exports.
      </p>

      <div className="mt-6 flex justify-end">
        <button
          type="button"
          onClick={onClose}
          className="bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-200 font-bold py-2 px-6 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors"
        >
          Close
        </button>
      </div>
    </Modal>
  );
}
