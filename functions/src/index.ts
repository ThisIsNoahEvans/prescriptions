import { processReminderAccount } from './reminderAccount';
import { runReminderCheck } from './reminderDiagnostics';
import { logSafeError } from './utils/safeLog';
import * as scheduler from 'firebase-functions/v2/scheduler';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { bankHolidays } from './utils/workingDays';
import { sendUserReminders } from './reminderSelection';
import sgMail from '@sendgrid/mail';

initializeApp()

// Access the prescriptions database
const db = getFirestore("prescriptions")

/**
 * Scheduled function that runs daily at 9 AM to check for prescriptions that need reordering
 * 
 * To set secrets, run:
 * firebase functions:secrets:set SENDGRID_API_KEY
 * firebase functions:secrets:set SENDGRID_FROM_EMAIL
 */
export const checkReorderDates = scheduler.onSchedule(
  {
    schedule: '0 9 * * *', // Runs daily at 9:00 AM UTC
    // The account day ("today" for reminders) is the UTC date of this run.
    // Keep in step with ACCOUNT_TIME_ZONE in utils/dateUtils.ts.
    timeZone: 'UTC',
    secrets: ['SENDGRID_API_KEY', 'SENDGRID_FROM_EMAIL'],
  },
  () =>
    runReminderCheck(async () => {
      const sendgridApiKey = process.env.SENDGRID_API_KEY;
      if (!sendgridApiKey) {
        throw new Error('SENDGRID_API_KEY secret is not set');
      }
      sgMail.setApiKey(sendgridApiKey);

      // Use collection group query to find all prescriptions across all users
      // This works even if user documents don't exist (only subcollections exist)
      console.log('Querying prescriptions collection group...');
      const prescriptionsGroupSnapshot = await db
        .collectionGroup('prescriptions')
        .select() // Discover owner paths without loading prescription fields.
        .get();

      console.log(`Found ${prescriptionsGroupSnapshot.size} prescriptions total`);

      if (prescriptionsGroupSnapshot.empty) {
        console.log('No prescriptions found');
        return;
      }

      // Extract unique user IDs from prescription paths
      // Path format: users/{userId}/prescriptions/{prescriptionId}
      const userIds = new Set<string>();
      for (const doc of prescriptionsGroupSnapshot.docs) {
        const pathParts = doc.ref.path.split('/');
        // Path should be: users/{userId}/prescriptions/{prescriptionId}
        if (pathParts.length >= 2 && pathParts[0] === 'users') {
          userIds.add(pathParts[1]);
        }
      }

      console.log(`Found ${userIds.size} unique users with prescriptions`);

      if (userIds.size === 0) {
        console.log('No users found');
        return;
      }

      let emailsSent = 0;
      let errors = 0;
      let skipped = 0;
      const holidays = await bankHolidays();

      for (const userId of userIds) {
        const result = await processReminderAccount(
          () => getAuth().getUser(userId),
          async (recipient) => {
            // Get user settings for default thresholds
            let defaultThresholds: number[] = [10]; // Default to 10 days
            try {
              const settingsDoc = await db
                .collection('users')
                .doc(userId)
                .collection('settings')
                .doc('email')
                .get();
              if (settingsDoc.exists) {
                const settings = settingsDoc.data();
                if (settings?.defaultEmailThresholds && Array.isArray(settings.defaultEmailThresholds)) {
                  defaultThresholds = settings.defaultEmailThresholds;
                }
              }
            } catch (error) {
              logSafeError('Reminder settings lookup', error);
            }

            // Get all prescriptions for this user
            const prescriptionsRef = db
              .collection('users')
              .doc(userId)
              .collection('prescriptions');
            const prescriptionsSnapshot = await prescriptionsRef.get();

            if (prescriptionsSnapshot.empty) {
              return { emailsSent: 0, errors: 0 };
            }

            // Identity comes from each document ID, not from the stored data (#52).
            return sendUserReminders(
              prescriptionsSnapshot.docs,
              defaultThresholds,
              recipient,
              (message) => sgMail.send({
                to: message.to,
                from: 'noreply@itsnoahevans.co.uk', // Change to your verified sender
                subject: message.subject,
                text: message.subject, // Plain text version (you can enhance this)
                html: message.html,
              }),
              // Updates this one field, and fails if the record was just deleted.
              (prescriptionId, sent) => prescriptionsRef.doc(prescriptionId).update({ ...sent }),
              new Date(),
              holidays
            );
          }
        );
        skipped += result.skipped;
        emailsSent += result.emailsSent;
        errors += result.errors;
      }

      console.log(`Reorder check completed. Emails sent: ${emailsSent}, Accounts skipped: ${skipped}, Errors: ${errors}`);
    })
);

export { clearUnverifiedPrescriptions } from './unverifiedCleanup';
