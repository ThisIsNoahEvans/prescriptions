import { useState, useEffect } from 'react';
import { Prescription, Category, DoseLog, DoseStatus } from '../types';
import { calculateSupplyInfo } from '../utils/supplyCalculator';
import type { ScheduledDose } from '../utils/medicationReminders';
import { subscribeToCategories } from '../services/categoryService';
import { PrescriptionCard } from './PrescriptionCard';
import { civilDayFromLocalDate, type CivilDay } from '../utils/civilDay';
import { openOrder } from '../utils/purchaseOrder';

interface PrescriptionListProps {
  userId: string;
  prescriptions: Prescription[];
  todayDoses?: ScheduledDose[];
  doseLogs?: DoseLog[];
  isLoading: boolean;
  onLogDelivery: (prescription: Prescription) => void;
  onViewLogs: (prescription: Prescription) => void;
  onManageDosage: (prescription: Prescription) => void;
  onManageReminders?: (prescription: Prescription, initialTab?: 'schedule' | 'history') => void;
  onMarkDose?: (dose: ScheduledDose, status: DoseStatus) => Promise<void>;
  onDelete: (prescription: Prescription) => void;
  onOrder: (prescription: Prescription, day: CivilDay | null) => Promise<void>;
  onRedateOrder: (prescription: Prescription, day: CivilDay) => Promise<void>;
}

export function PrescriptionList({
  userId,
  prescriptions,
  todayDoses = [],
  doseLogs = [],
  isLoading,
  onLogDelivery,
  onViewLogs,
  onManageDosage,
  onManageReminders,
  onMarkDose,
  onDelete,
  onOrder,
  onRedateOrder,
}: PrescriptionListProps) {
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
    return (
      <div className="text-center p-8 bg-white rounded-lg shadow-sm text-gray-500">
        You haven't added any prescriptions yet. Use the form above to get started.
      </div>
    );
  }

  // Sort prescriptions by re-order date (most urgent first). With an order on
  // its way, the next date to watch is the run-out date instead.
  const today = civilDayFromLocalDate(new Date());
  const nextDate = (prescription: Prescription, info: NonNullable<ReturnType<typeof calculateSupplyInfo>>) => {
    const order = openOrder(prescription, today);
    return (order && !order.late ? info.runOutDate : info.reorderDate).getTime();
  };
  const sortedPrescriptions = [...prescriptions].sort((a, b) => {
    const infoA = calculateSupplyInfo(a);
    const infoB = calculateSupplyInfo(b);
    if (!infoA) return infoB ? 1 : a.name.localeCompare(b.name);
    if (!infoB) return -1;
    return nextDate(a, infoA) - nextDate(b, infoB);
  });

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 xl:gap-8 items-stretch">
      {sortedPrescriptions.map((prescription) => {
        const supplyInfo = calculateSupplyInfo(prescription);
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
            onManageReminders={onManageReminders}
            onMarkDose={onMarkDose}
            onDelete={onDelete}
            onOrder={onOrder}
            onRedateOrder={onRedateOrder}
          />
        );
      })}
    </div>
  );
}

