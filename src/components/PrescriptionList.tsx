import { useState, useEffect } from 'react';
import { Prescription, Category, DoseLog, DoseStatus } from '../types';
import { calculateSupplyInfo } from '../utils/supplyCalculator';
import type { ScheduledDose } from '../utils/medicationReminders';
import { subscribeToCategories } from '../services/categoryService';
import { EditPrescriptionModal } from './EditPrescriptionModal';
import { updatePrescriptionDetails, updateRenewalDate } from '../services/prescriptionService';
import { PrescriptionCard } from './PrescriptionCard';
import type { CivilDay } from '../utils/civilDay';
import { PrescriptionListControls } from './PrescriptionListControls';
import { isDueToOrder, visiblePrescriptions, type ListView } from '../utils/prescriptionView';

interface PrescriptionListProps {
  userId: string;
  prescriptions: Prescription[];
  todayDoses?: ScheduledDose[];
  doseLogs?: DoseLog[];
  isLoading: boolean;
  hasLoadError: boolean;
  /** Held by the parent so it survives layout and tab changes. */
  view: ListView;
  onViewChange: (view: ListView) => void;
  onLogDelivery: (prescription: Prescription) => void;
  onViewLogs: (prescription: Prescription) => void;
  onManageDosage: (prescription: Prescription) => void;
  onSaveExpiry?: import('./ExpiryDate').SaveExpiry;
  onManageTabletIcon?: (prescription: Prescription) => void;
  onManageReminders?: (prescription: Prescription, initialTab?: 'schedule' | 'history') => void;
  onMarkDose?: (dose: ScheduledDose, status: DoseStatus) => Promise<void>;
  onDelete: (prescription: Prescription) => void;
  onPause: (prescription: Prescription) => Promise<void>;
  onOrder: (prescription: Prescription, day: CivilDay | null) => Promise<void>;
  onRedateOrder: (prescription: Prescription, day: CivilDay) => Promise<void>;
}

export function PrescriptionList({
  userId,
  prescriptions,
  todayDoses = [],
  doseLogs = [],
  isLoading,
  hasLoadError,
  view,
  onViewChange,
  onLogDelivery,
  onViewLogs,
  onManageDosage,
  onSaveExpiry,
  onManageTabletIcon,
  onManageReminders,
  onMarkDose,
  onDelete,
  onPause,
  onOrder,
  onRedateOrder,
}: PrescriptionListProps) {
  const [editing, setEditing] = useState<Prescription | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);

  useEffect(() => {
    const unsubscribe = subscribeToCategories(userId, (categoriesList) => {
      setCategories(categoriesList);
    });

    return () => {
      unsubscribe();
    };
  }, [userId]);
  if (isLoading) {
    return (
      <div className="text-center p-8 bg-white rounded-lg shadow-sm">
        <div className="flex flex-col items-center justify-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mb-4"></div>
          <p className="text-gray-600 text-lg">Loading prescriptions...</p>
        </div>
      </div>
    );
  }

  if (prescriptions.length === 0) {
    if (hasLoadError) return null;

    return (
      <div className="text-center p-8 bg-white rounded-lg shadow-sm text-gray-500">
        You haven't added any prescriptions yet. Use the form above to get started.
      </div>
    );
  }

  const items = prescriptions.map((prescription) => ({
    prescription,
    supplyInfo: calculateSupplyInfo(prescription),
  }));
  const visible = visiblePrescriptions(items, categories, view);

  return (
    <div className="space-y-6">
      {editing && (
        <EditPrescriptionModal
          prescription={editing}
          categories={categories}
          onSave={details => updatePrescriptionDetails(userId, editing, details)}
          onClose={() => setEditing(null)}
        />
      )}
      <PrescriptionListControls
        view={view}
        onChange={onViewChange}
        categories={categories}
        dueCount={items.filter((item) => isDueToOrder(item)).length}
        shown={visible.length}
        total={items.length}
      />
      {visible.length === 0 && (
        <div className="text-center p-8 bg-white dark:bg-gray-800 rounded-lg shadow-sm text-gray-600 dark:text-gray-400">
          No matches. Try another name, note or category, or clear the filters.
        </div>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 xl:gap-8 items-stretch">
      {visible.map(({ prescription, supplyInfo }) => {
        const prescriptionTodayDoses = todayDoses.filter(
          (dose) => dose.prescription.id === prescription.id
        );
        const doseLogCount = doseLogs.filter(
          (log) => log.prescriptionId === prescription.id
        ).length;
        return (
          <PrescriptionCard
            key={prescription.id}
            prescription={prescription}
            supplyInfo={supplyInfo}
            categories={categories}
            todayDoses={prescriptionTodayDoses}
            doseLogCount={doseLogCount}
            onLogDelivery={onLogDelivery}
            onViewLogs={onViewLogs}
            onManageDosage={onManageDosage}
            onSaveExpiry={onSaveExpiry}
            onManageTabletIcon={onManageTabletIcon}
            onManageReminders={onManageReminders}
            onMarkDose={onMarkDose}
            onEdit={setEditing}
            onDelete={onDelete}
            onPause={onPause}
            onRenewal={date => updateRenewalDate(userId, prescription.id, date)}
            onOrder={onOrder}
            onRedateOrder={onRedateOrder}
          />
        );
      })}
      </div>
    </div>
  );
}

