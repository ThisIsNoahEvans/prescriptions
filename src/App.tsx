import { useCallback, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { EmailVerificationScreen } from './components/EmailVerificationScreen';
import { onAuthStateChange, signOutAuth, type Session } from './services/authService';
import {
  subscribeToPrescriptions,
  logDelivery,
  correctDelivery,
  deletePrescription,
  updatePrescriptionDoseChanges,
  updatePrescriptionReminder,
  togglePrescriptionPause,
  updatePrescriptionOrder,
  updatePrescriptionExpiry,
  updatePrescriptionTabletIcon,
} from './services/prescriptionService';
import {
  subscribeToDoseLogs,
  recordDose,
  deleteDoseLog,
} from './services/doseLogService';
import { subscribeToCategories } from './services/categoryService';
import { type DeliveryEvent, type DeliveryValues, toSupplyLogEntry } from './services/deliveryLog';
import { Category, DoseChange, DoseLog, DoseStatus, MedicationReminder, Prescription, PurchaseOrder, TabletIcon } from './types';
import { Timestamp } from 'firebase/firestore';
import { civilDayToUtcDate, type CivilDay } from './utils/civilDay';
import { AddPrescriptionForm } from './components/AddPrescriptionForm';
import { PrescriptionList } from './components/PrescriptionList';
import { isPaused } from './utils/supplyMath';
import { DEFAULT_VIEW } from './utils/prescriptionView';
import { CalendarView } from './components/CalendarView';
import { SignInForm } from './components/SignInForm';
import { AccountSettings } from './components/AccountSettings';
import { LogDeliveryModal } from './components/LogDeliveryModal';
import { LogPharmacyDeliveryModal } from './components/LogPharmacyDeliveryModal';
import type { BatchDelivery } from './services/deliveryBatch';
import { DeliveryLogsModal } from './components/DeliveryLogsModal';
import { DosageModal } from './components/DosageModal';
import { TabletIconModal } from './components/TabletIconModal';
import { DeleteConfirmationModal } from './components/DeleteConfirmationModal';
import { SignOutConfirmationModal } from './components/SignOutConfirmationModal';
import { CategoryManager } from './components/CategoryManager';
import { TodayRemindersPanel } from './components/TodayRemindersPanel';
import { MedicationReminderModal } from './components/MedicationReminderModal';
import { DoseHistoryModal } from './components/DoseHistoryModal';
import { ExportDataModal } from './components/ExportDataModal';
import { Toast, type ToastAction } from './components/Toast';
import { LoadingScreen } from './components/LoadingScreen';
import { useDarkMode } from './hooks/useDarkMode';
import { useMedicationReminders } from './hooks/useMedicationReminders';
import { UserMenu } from './components/UserMenu';
import { formatReminderTime, type ScheduledDose } from './utils/medicationReminders';
import { logSafeError } from './utils/safeLog';

interface PrescriptionLoad {
  userId: string;
  status: 'loading' | 'ready' | 'error';
  prescriptions: Prescription[];
}

const EMPTY_PRESCRIPTIONS: Prescription[] = [];

function App({ firebaseReady }: { firebaseReady: boolean }) {
  // Initialize dark mode detection
  useDarkMode();
  const [session, setSession] = useState<Session | null>(null);
  useEffect(() => {
    if (firebaseReady) return onAuthStateChange(setSession);
  }, [firebaseReady]);

  // Discard all account-specific UI (including open dialogs) when access changes.
  // A token refresh for the same verified UID leaves listeners and edits intact.
  return <SessionView
    key={session?.verified ? session.user?.uid : undefined}
    session={session}
    firebaseReady={firebaseReady}
    onVerified={() => setSession(current =>
      current && current.user === session?.user ? { ...current, verified: true } : current
    )}
  />;
}

function SessionView({ session, firebaseReady, onVerified }: {
  session: Session | null;
  firebaseReady: boolean;
  onVerified: () => void;
}) {
  const user = session?.verified ? session.user : null;
  const [prescriptionLoad, setPrescriptionLoad] = useState<PrescriptionLoad | null>(null);
  const [prescriptionAttempt, setPrescriptionAttempt] = useState(0);
  const [categories, setCategories] = useState<Category[]>([]);
  const [doseLogs, setDoseLogs] = useState<DoseLog[]>([]);
  const isLoading = firebaseReady && !session;
  const [showLoadingScreen, setShowLoadingScreen] = useState(true);
  const [selectedPrescription, setSelectedPrescription] = useState<Prescription | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isPharmacyModalOpen, setIsPharmacyModalOpen] = useState(false);
  const [prescriptionIdForLogs, setPrescriptionIdForLogs] = useState<string | null>(null);
  const [isLogsModalOpen, setIsLogsModalOpen] = useState(false);
  const [selectedPrescriptionForDosage, setSelectedPrescriptionForDosage] = useState<Prescription | null>(null);
  const [isDosageModalOpen, setIsDosageModalOpen] = useState(false);
  const [selectedPrescriptionForIcon, setSelectedPrescriptionForIcon] = useState<Prescription | null>(null);
  const [isTabletIconModalOpen, setIsTabletIconModalOpen] = useState(false);
  const [selectedPrescriptionForDelete, setSelectedPrescriptionForDelete] = useState<Prescription | null>(null);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [reminderPrescriptionId, setReminderPrescriptionId] = useState<string | null>(null);
  const [reminderInitialTab, setReminderInitialTab] = useState<'schedule' | 'history'>('schedule');
  const [isDoseHistoryOpen, setIsDoseHistoryOpen] = useState(false);
  const [showExportData, setShowExportData] = useState(false);
  const [isSignOutModalOpen, setIsSignOutModalOpen] = useState(false);
  const [showAccountSettings, setShowAccountSettings] = useState(false);
  const [showCategoryManager, setShowCategoryManager] = useState(false);
  const [showAddPrescriptionForm, setShowAddPrescriptionForm] = useState(false);
  const [toastMessage, setToastMessage] = useState(
    firebaseReady ? '' : 'Error initializing app. Please check your Firebase configuration.'
  );
  const [isToastError, setIsToastError] = useState(!firebaseReady);
  const [toastAction, setToastAction] = useState<ToastAction | undefined>();
  const [activeView, setActiveView] = useState<'prescriptions' | 'calendar'>('prescriptions');
  const [listView, setListView] = useState(DEFAULT_VIEW);
  const userId = user?.uid;
  const currentLoad = prescriptionLoad?.userId === userId ? prescriptionLoad : null;
  const prescriptions = currentLoad?.prescriptions ?? EMPTY_PRESCRIPTIONS;
  const prescriptionStatus = currentLoad?.status ?? 'loading';
  const isLoadingPrescriptions = prescriptionStatus === 'loading' && prescriptions.length === 0;

  useEffect(() => {
    if (!userId) return;
    return subscribeToPrescriptions(
      userId,
      (prescriptions) => setPrescriptionLoad({ userId, status: 'ready', prescriptions }),
      () => setPrescriptionLoad((previous) => ({
        userId,
        status: 'error',
        prescriptions: previous?.userId === userId ? previous.prescriptions : EMPTY_PRESCRIPTIONS,
      }))
    );
  }, [userId, prescriptionAttempt]);

  const retryPrescriptions = () => {
    setPrescriptionLoad(previous => previous && { ...previous, status: 'loading' });
    setPrescriptionAttempt(attempt => attempt + 1);
  };

  useEffect(() => {
    if (!userId) return;

    const unsubscribeCategories = subscribeToCategories(userId, (categoriesList) => {
      setCategories(categoriesList);
    });
    const unsubscribeDoseLogs = subscribeToDoseLogs(userId, (logs) => {
      setDoseLogs(logs);
    });

    return () => {
      unsubscribeCategories();
      unsubscribeDoseLogs();
    };
  }, [userId]);

  const {
    todayDoses,
    dueCount,
    permission: notificationPermission,
    browserAlertsEnabled,
    enableBrowserAlerts,
    disableBrowserAlerts,
  } = useMedicationReminders(prescriptions, doseLogs);

  const selectedPrescriptionForReminder = reminderPrescriptionId
    ? prescriptions.find((item) => item.id === reminderPrescriptionId) ?? null
    : null;

  const showToast = (message: string, isError = false, action?: ToastAction) => {
    setToastMessage(message);
    setIsToastError(isError);
    setToastAction(action);
  };

  // Stable, so re-rendering the app does not restart the toast's timer.
  const closeToast = useCallback(() => setToastMessage(''), []);

  const handleLogDelivery = (prescription: Prescription) => {
    setSelectedPrescription(prescription);
    setIsModalOpen(true);
  };

  const handleViewLogs = (prescription: Prescription) => {
    setPrescriptionIdForLogs(prescription.id);
    setIsLogsModalOpen(true);
  };

  const handleManageDosage = (prescription: Prescription) => {
    setSelectedPrescriptionForDosage(prescription);
    setIsDosageModalOpen(true);
  };

  const handleManageTabletIcon = (prescription: Prescription) => {
    setSelectedPrescriptionForIcon(prescription);
    setIsTabletIconModalOpen(true);
  };

  const handleSaveExpiry = async (id: string, date: string) => {
    if (!user) throw new Error('User not authenticated');
    await updatePrescriptionExpiry(user.uid, id, date);
  };

  const handleSaveTabletIcon = async (prescriptionId: string, icon: TabletIcon | null) => {
    if (!user) {
      throw new Error('User not authenticated');
    }
    await updatePrescriptionTabletIcon(user.uid, prescriptionId, icon);
  };

  const handleSaveDoseChanges = async (prescriptionId: string, doseChanges: DoseChange[]) => {
    if (!user) {
      throw new Error('User not authenticated');
    }
    await updatePrescriptionDoseChanges(user.uid, prescriptionId, doseChanges);
  };

  const handleSaveDelivery = async (prescriptionId: string, event: DeliveryEvent) => {
    if (!user) {
      throw new Error('User not authenticated');
    }
    await logDelivery(user.uid, prescriptionId, event);
  };

  const handleCorrectDelivery = async (
    prescriptionId: string,
    deliveryId: string,
    seen: DeliveryValues,
    next: DeliveryValues
  ) => {
    if (!user) {
      throw new Error('User not authenticated');
    }
    await correctDelivery(user.uid, prescriptionId, deliveryId, seen, next);
  };

  const handleUndoDeliveries = async (
    deliveries: Pick<BatchDelivery, 'prescriptionId' | 'event'>[]
  ) => {
    const one = deliveries.length === 1;
    showToast(one ? 'Undoing delivery...' : 'Undoing deliveries...');
    const results = await Promise.allSettled(
      deliveries.map(async ({ prescriptionId, event }) => {
        const logged = toSupplyLogEntry(event);
        await handleCorrectDelivery(prescriptionId, event.eventId, logged, { ...logged, quantity: 0 });
      })
    );
    const failures = results.filter((result) => result.status === 'rejected');
    failures.forEach((failure) => logSafeError('Error undoing delivery', failure.reason));
    if (failures.length === 0) {
      showToast(
        one
          ? 'Delivery undone. It no longer counts towards your stock.'
          : 'Deliveries undone. They no longer count towards your stock.'
      );
    } else {
      showToast(
        one
          ? 'Could not undo the delivery. Open View Logs to check it and try again.'
          : `Could not undo ${failures.length} of ${deliveries.length} deliveries. Open View Logs to check them and try again.`,
        true
      );
    }
  };

  const handlePause = async (prescription: Prescription) => {
    if (!user) return;
    try {
      await togglePrescriptionPause(user.uid, prescription);
      showToast(isPaused(prescription)
        ? 'Tracking resumed. Daily deductions restart tomorrow.'
        : 'Tracking paused. Stock deductions and reminders are off.');
    } catch (error) {
      logSafeError('Error changing prescription tracking', error);
      showToast('Could not change tracking. Check the current status and try again.', true);
    }
  };

  const saveOrder = async (
    prescription: Prescription,
    order: PurchaseOrder | null,
    message: string,
    undo?: () => void
  ) => {
    if (!user) {
      showToast('You must be signed in.', true);
      return;
    }
    try {
      await updatePrescriptionOrder(user.uid, prescription.id, order);
      showToast(message, false, undo && { label: 'Undo', onClick: undo });
    } catch (error) {
      logSafeError('Error saving order', error);
      showToast('Error saving the order. Please try again.', true);
    }
  };

  const orderDate = (day: CivilDay) => Timestamp.fromDate(civilDayToUtcDate(day));

  const handleOrder = (prescription: Prescription, day: CivilDay | null) => {
    const order = day === null
      ? null
      : { date: orderDate(day), logCount: prescription.supplyLog?.length ?? 0 };
    return saveOrder(
      prescription,
      order,
      order ? `${prescription.name} marked as ordered.` : `Order for ${prescription.name} cancelled.`,
      () => void saveOrder(prescription, prescription.order ?? null, 'Order change undone.')
    );
  };

  const handleRedateOrder = async (prescription: Prescription, day: CivilDay) => {
    if (!prescription.order) return;
    await saveOrder(prescription, { ...prescription.order, date: orderDate(day) }, 'Order date changed.');
  };

  const handleManageReminders = (
    prescription: Prescription,
    initialTab: 'schedule' | 'history' = 'schedule'
  ) => {
    setReminderInitialTab(initialTab);
    setReminderPrescriptionId(prescription.id);
  };

  const handleSaveReminder = async (
    prescriptionId: string,
    reminder: MedicationReminder | null
  ) => {
    if (!user) {
      throw new Error('User not authenticated');
    }
    await updatePrescriptionReminder(user.uid, prescriptionId, reminder);
  };

  const handleMarkDose = async (dose: ScheduledDose, status: DoseStatus) => {
    if (!user) {
      showToast('You must be signed in.', true);
      return;
    }
    try {
      await recordDose(user.uid, {
        prescriptionId: dose.prescription.id,
        prescriptionName: dose.prescription.name,
        date: dose.date,
        scheduledTime: dose.scheduledTime,
        status,
      });
      showToast(
        status === 'taken'
          ? `Marked ${dose.prescription.name} (${formatReminderTime(dose.scheduledTime)}) as taken.`
          : `Marked ${dose.prescription.name} (${formatReminderTime(dose.scheduledTime)}) as skipped.`
      );
    } catch (error) {
      logSafeError('Error recording dose', error);
      showToast('Error saving dose history. Please try again.', true);
    }
  };

  const handleUndoDose = async (logId: string) => {
    if (!user) {
      showToast('You must be signed in.', true);
      return;
    }
    try {
      await deleteDoseLog(user.uid, logId);
      showToast('Dose log entry removed.');
    } catch (error) {
      logSafeError('Error removing dose log', error);
      showToast('Error updating dose history. Please try again.', true);
    }
  };

  const handleEnableBrowserAlerts = async () => {
    const result = await enableBrowserAlerts();
    if (result === 'granted') {
      showToast('Browser alerts enabled for daily medication reminders.');
    } else if (result === 'denied') {
      showToast(
        'Browser notifications are blocked. In-app reminders will still appear here.',
        true
      );
    } else if (result === 'unsupported') {
      showToast('This browser does not support desktop notifications.', true);
    }
    return result;
  };

  const handleDisableBrowserAlerts = () => {
    disableBrowserAlerts();
    showToast('Browser alerts turned off on this device.');
  };

  const handleDeletePrescription = (prescription: Prescription) => {
    setSelectedPrescriptionForDelete(prescription);
    setIsDeleteModalOpen(true);
  };

  const handleConfirmDelete = async (prescription: Prescription) => {
    if (!user) {
      showToast('You must be signed in.', true);
      return;
    }

    // Removes the linked photos before the record. On failure the record and
    // its photo references are kept, and the modal shows a retryable message.
    await deletePrescription(user.uid, prescription.id);
    showToast(`${prescription.name} deleted successfully.`);
  };


  const handleSignOut = () => {
    setIsSignOutModalOpen(true);
  };

  const handleConfirmSignOut = async () => {
    try {
      await signOutAuth();
      showToast('Signed out successfully.');
      setIsSignOutModalOpen(false);
    } catch (error) {
      logSafeError('Error signing out', error);
      showToast('Error signing out. Please try again.', true);
      throw error; // Re-throw so modal can handle it
    }
  };

  const handleLoadingComplete = useCallback(() => {
    setShowLoadingScreen(false);
  }, []);

  // Combined loading state: wait for both auth and prescriptions to load
  const isFullyLoading = isLoading || (user !== null && isLoadingPrescriptions);

  return (
    <>
      {showLoadingScreen && (
        <LoadingScreen isLoading={isFullyLoading} onLoaded={handleLoadingComplete} />
      )}
      <div
        className={`min-h-screen bg-gray-100 dark:bg-gray-900 transition-all duration-500 ${
          showLoadingScreen ? 'opacity-0 scale-[1.15]' : 'opacity-100 scale-100'
        }`}
        style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
      >
      <div className="w-full px-4 sm:px-6 md:px-8 lg:px-12 xl:px-16 py-6 sm:py-8 md:py-10 lg:py-12">
        <header className="mb-6 sm:mb-8">
          <div className="flex flex-row justify-between items-start gap-4 mb-4">
            <div className="flex-1 min-w-0">
              <h1 className="text-2xl sm:text-3xl md:text-4xl font-bold text-blue-800 dark:text-blue-400 mb-1 sm:mb-2">
                Prescription Tracker
              </h1>
            </div>
            {user && (
              <div className="flex-shrink-0">
                <UserMenu
                  user={user}
                  onShowCategories={() => setShowCategoryManager(true)}
                  onShowDoseHistory={() => setIsDoseHistoryOpen(true)}
                  onShowExportData={() => setShowExportData(true)}
                  onShowAccount={() => setShowAccountSettings(true)}
                  onSignOut={handleSignOut}
                />
              </div>
            )}
          </div>
        </header>

        {session?.user && !user ? (
          <EmailVerificationScreen
            key={session.user.uid}
            user={session.user}
            onVerified={onVerified}
            onError={(message) => showToast(message, true)}
            onSuccess={(message) => showToast(message)}
          />
        ) : !user ? (
          <SignInForm
            onError={(message) => showToast(message, true)}
            onSuccess={(message) => showToast(message)}
          />
        ) : (
          <>
            {prescriptionStatus === 'error' && (
              <div className="mb-6 rounded-lg bg-red-50 p-4 text-red-900 dark:bg-red-950 dark:text-red-100">
                <p role="alert">
                  Couldn’t load your prescriptions.
                  {prescriptions.length > 0 && ' Showing previously loaded prescriptions.'}
                </p>
                <button
                  type="button"
                  onClick={retryPrescriptions}
                  className="mt-2 rounded-md bg-red-700 px-4 py-2 font-semibold text-white hover:bg-red-800"
                >
                  Try again
                </button>
              </div>
            )}
            {prescriptionStatus === 'loading' && prescriptions.length > 0 && (
              <p role="status" className="mb-6 text-gray-600 dark:text-gray-300">Retrying prescription load…</p>
            )}

            <div className="mb-6 sm:mb-8 lg:mb-6 flex flex-col sm:flex-row gap-3">
              <button
                onClick={() => setShowAddPrescriptionForm(true)}
                className="w-full sm:w-auto bg-blue-600 dark:bg-blue-500 text-white font-bold py-3 px-6 rounded-lg shadow-md hover:bg-blue-700 dark:hover:bg-blue-600 transition-all duration-200 flex items-center justify-center gap-2"
              >
                <svg
                  className="w-5 h-5"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 4v16m8-8H4"
                  />
                </svg>
                Add New Prescription
              </button>
              {prescriptions.length > 1 && (
                <button
                  onClick={() => setIsPharmacyModalOpen(true)}
                  className="w-full sm:w-auto bg-green-600 text-white font-bold py-3 px-6 rounded-lg shadow-md hover:bg-green-700 transition-all duration-200"
                >
                  Log pharmacy delivery
                </button>
              )}
            </div>

            {showAddPrescriptionForm && (
              <AddPrescriptionForm
                userId={user.uid}
                onPrescriptionAdded={() => {
                  // Don't close here - let handleClose handle it with animation
                }}
                onClose={() => {
                  // Component handles animation timing, just close immediately
                  setShowAddPrescriptionForm(false);
                }}
                onError={(message) => showToast(message, true)}
                onSuccess={(message) => {
                  showToast(message);
                  // Don't close here - let handleClose handle it with animation
                }}
              />
            )}

            {/* Desktop Layout: Prescriptions on left, Calendar on right (sticky) */}
            <div className="hidden lg:grid lg:grid-cols-[1.5fr_1fr] xl:grid-cols-[2fr_1fr] lg:gap-8 xl:gap-12 lg:items-start">
              <div className="space-y-6">
                <TodayRemindersPanel
                  todayDoses={todayDoses}
                  dueCount={dueCount}
                  permission={notificationPermission}
                  browserAlertsEnabled={browserAlertsEnabled}
                  onEnableBrowserAlerts={handleEnableBrowserAlerts}
                  onDisableBrowserAlerts={handleDisableBrowserAlerts}
                  onMarkDose={handleMarkDose}
                  onUndoDose={handleUndoDose}
                  onOpenHistory={() => setIsDoseHistoryOpen(true)}
                />
                <div>
                  <PrescriptionList
                    userId={user.uid}
                    prescriptions={prescriptions}
                    todayDoses={todayDoses}
                    doseLogs={doseLogs}
                    isLoading={isLoadingPrescriptions}
                    hasLoadError={prescriptionStatus === 'error'}
                    view={listView}
                    onViewChange={setListView}
                    onLogDelivery={handleLogDelivery}
                    onViewLogs={handleViewLogs}
                    onManageDosage={handleManageDosage}
                    onSaveExpiry={handleSaveExpiry}
                    onManageTabletIcon={handleManageTabletIcon}
                    onManageReminders={handleManageReminders}
                    onMarkDose={handleMarkDose}
                    onDelete={handleDeletePrescription}
                    onPause={handlePause}
                    onOrder={handleOrder}
                    onRedateOrder={handleRedateOrder}
                  />
                </div>
              </div>

              {prescriptions.length > 0 && (
                <div className="sticky top-4">
                  <CalendarView prescriptions={prescriptions} />
                </div>
              )}
            </div>

            {/* Mobile Layout: Tab bar at bottom to switch views */}
            <div className="lg:hidden pb-20">
              {activeView === 'prescriptions' && (
                <div className="space-y-6">
                  <TodayRemindersPanel
                    todayDoses={todayDoses}
                    dueCount={dueCount}
                    permission={notificationPermission}
                    browserAlertsEnabled={browserAlertsEnabled}
                    onEnableBrowserAlerts={handleEnableBrowserAlerts}
                    onDisableBrowserAlerts={handleDisableBrowserAlerts}
                    onMarkDose={handleMarkDose}
                    onUndoDose={handleUndoDose}
                    onOpenHistory={() => setIsDoseHistoryOpen(true)}
                  />
                  <div>
                    <h2 className="text-2xl sm:text-3xl font-semibold text-gray-900 dark:text-white mb-4 sm:mb-6">
                      My Medications
                    </h2>
                    <PrescriptionList
                      userId={user.uid}
                      prescriptions={prescriptions}
                      todayDoses={todayDoses}
                      doseLogs={doseLogs}
                      isLoading={isLoadingPrescriptions}
                      hasLoadError={prescriptionStatus === 'error'}
                      view={listView}
                      onViewChange={setListView}
                      onLogDelivery={handleLogDelivery}
                      onViewLogs={handleViewLogs}
                      onManageDosage={handleManageDosage}
                      onSaveExpiry={handleSaveExpiry}
                      onManageTabletIcon={handleManageTabletIcon}
                      onManageReminders={handleManageReminders}
                      onMarkDose={handleMarkDose}
                      onDelete={handleDeletePrescription}
                      onPause={handlePause}
                      onOrder={handleOrder}
                      onRedateOrder={handleRedateOrder}
                    />
                  </div>
                </div>
              )}

              {activeView === 'calendar' && prescriptions.length > 0 && (
                <div>
                  <CalendarView prescriptions={prescriptions} />
                </div>
              )}
            </div>

            {/* Mobile Tab Bar - rendered via portal to avoid transform issues */}
            {user && typeof document !== 'undefined' && document.body && (
              createPortal(
                <div 
                  className="lg:hidden fixed bottom-0 left-0 right-0 border-t border-gray-200 dark:border-gray-700 shadow-lg z-50 backdrop-blur-md" 
                  style={{ 
                    paddingBottom: 'env(safe-area-inset-bottom, 0px)',
                    backgroundColor: document.documentElement.classList.contains('dark') 
                      ? 'rgb(31, 41, 55)' // dark:bg-gray-800 fully opaque
                      : 'rgb(255, 255, 255)', // bg-white fully opaque
                  }}
                >
                  <div className="flex">
                    <button
                      onClick={() => setActiveView('prescriptions')}
                      className={`flex-1 flex flex-col items-center justify-center py-3 px-4 transition-colors ${
                        activeView === 'prescriptions'
                          ? 'text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/20'
                          : 'text-gray-600 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200'
                      }`}
                    >
                      <svg className="w-6 h-6 mb-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
                      </svg>
                      <span className="text-xs font-medium">Prescriptions</span>
                    </button>
                    <button
                      onClick={() => setActiveView('calendar')}
                      disabled={prescriptions.length === 0}
                      className={`flex-1 flex flex-col items-center justify-center py-3 px-4 transition-colors ${
                        activeView === 'calendar'
                          ? 'text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/20'
                          : 'text-gray-600 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200'
                      } ${prescriptions.length === 0 ? 'opacity-50 cursor-not-allowed' : ''}`}
                    >
                      <svg className="w-6 h-6 mb-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                      </svg>
                      <span className="text-xs font-medium">Calendar</span>
                    </button>
                  </div>
                </div>,
                document.body
              )
            )}
          </>
        )}

        <LogDeliveryModal
          prescription={selectedPrescription}
          isOpen={isModalOpen}
          onClose={() => {
            setIsModalOpen(false);
            setSelectedPrescription(null);
          }}
          onSave={handleSaveDelivery}
          onError={(message) => showToast(message, true)}
          onSuccess={(message, prescriptionId, event) => showToast(message, false, {
            label: 'Undo',
            onClick: () => void handleUndoDeliveries([{ prescriptionId, event }]),
          })}
        />

        {user && (
          <LogPharmacyDeliveryModal
            key={user.uid}
            prescriptions={prescriptions}
            isOpen={isPharmacyModalOpen}
            onClose={() => setIsPharmacyModalOpen(false)}
            onSave={handleSaveDelivery}
            onError={(message) => showToast(message, true)}
            onSuccess={(message, saved) => showToast(message, false, {
              label: 'Undo',
              onClick: () => void handleUndoDeliveries(saved),
            })}
          />
        )}

        <DeliveryLogsModal
          key={prescriptionIdForLogs}
          prescription={prescriptions.find(({ id }) => id === prescriptionIdForLogs) ?? null}
          isOpen={isLogsModalOpen}
          onClose={() => {
            setIsLogsModalOpen(false);
            setPrescriptionIdForLogs(null);
          }}
          onCorrect={handleCorrectDelivery}
          onError={(message) => showToast(message, true)}
          onSuccess={(message) => showToast(message)}
        />

        <DosageModal
          prescription={selectedPrescriptionForDosage}
          isOpen={isDosageModalOpen}
          onClose={() => {
            setIsDosageModalOpen(false);
            setSelectedPrescriptionForDosage(null);
          }}
          onSave={handleSaveDoseChanges}
          onError={(message) => showToast(message, true)}
          onSuccess={(message) => showToast(message)}
        />

        <TabletIconModal
          prescription={selectedPrescriptionForIcon}
          isOpen={isTabletIconModalOpen}
          onClose={() => {
            setIsTabletIconModalOpen(false);
            setSelectedPrescriptionForIcon(null);
          }}
          onSave={handleSaveTabletIcon}
          onError={(message) => showToast(message, true)}
          onSuccess={(message) => showToast(message)}
        />

        <MedicationReminderModal
          prescription={selectedPrescriptionForReminder}
          doseLogs={doseLogs}
          isOpen={selectedPrescriptionForReminder !== null}
          initialTab={reminderInitialTab}
          onClose={() => {
            setReminderPrescriptionId(null);
          }}
          onSaveReminder={handleSaveReminder}
          onUndoDose={handleUndoDose}
          onError={(message) => showToast(message, true)}
          onSuccess={(message) => showToast(message)}
        />

        <DoseHistoryModal
          doseLogs={doseLogs}
          isOpen={isDoseHistoryOpen}
          onClose={() => setIsDoseHistoryOpen(false)}
          onUndoDose={handleUndoDose}
        />
        <ExportDataModal
          isOpen={showExportData}
          onClose={() => setShowExportData(false)}
          prescriptions={prescriptions}
          categories={categories}
          doseLogs={doseLogs}
          onSuccess={(message) => showToast(message)}
          onError={(message) => showToast(message, true)}
        />
        <DeleteConfirmationModal
          prescription={selectedPrescriptionForDelete}
          isOpen={isDeleteModalOpen}
          onClose={() => {
            setIsDeleteModalOpen(false);
            setSelectedPrescriptionForDelete(null);
          }}
          onConfirm={handleConfirmDelete}
          onError={(message) => showToast(message, true)}
        />

        <SignOutConfirmationModal
          isOpen={isSignOutModalOpen}
          onClose={() => {
            setIsSignOutModalOpen(false);
          }}
          onConfirm={handleConfirmSignOut}
          onError={(message) => showToast(message, true)}
        />

        {user && (
          <>
            <CategoryManager
              userId={user.uid}
              isOpen={showCategoryManager}
              onClose={() => {
                setShowCategoryManager(false);
              }}
              onError={(message) => showToast(message, true)}
              onSuccess={(message) => showToast(message)}
            />
            <AccountSettings
              user={user}
              isOpen={showAccountSettings}
              onClose={() => {
                setShowAccountSettings(false);
              }}
              onError={(message) => showToast(message, true)}
              onSuccess={(message) => showToast(message)}
              onAccountDeleted={() => {
                setShowAccountSettings(false);
              }}
            />
          </>
        )}

        <Toast
          message={toastMessage}
          isError={isToastError}
          action={toastAction}
          onClose={closeToast}
        />
      </div>
      </div>
    </>
  );
}

export default App;

