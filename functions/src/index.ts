import * as scheduler from 'firebase-functions/v2/scheduler';
import * as admin from 'firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';
import type { PrescriptionData } from './utils/supplyCalculator';
import { runReminderCheck } from './reminderJob';
import sgMail from '@sendgrid/mail';
import { logSafeError, safeErrorCode } from './utils/safeLog';

admin.initializeApp()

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
    timeZone: 'UTC',
    secrets: ['SENDGRID_API_KEY', 'SENDGRID_FROM_EMAIL'],
  },
  async () => {
    // Initialize SendGrid with secret value
    // Secrets are automatically available in process.env when declared in secrets array
    const sendgridApiKey = process.env.SENDGRID_API_KEY;
    if (!sendgridApiKey) {
      throw new Error('SENDGRID_API_KEY secret is not set');
    }
    sgMail.setApiKey(sendgridApiKey);
    console.log('Starting reorder date check...');

    try {
      // Use collection group query to find all prescriptions across all users
      // This works even if user documents don't exist (only subcollections exist)
      console.log('Querying prescriptions collection group...');
      const prescriptionsGroupSnapshot = await db
        .collectionGroup('prescriptions')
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

      const summary = await runReminderCheck(userIds, {
        getAccount: (userId) => admin.auth().getUser(userId),
        getDefaultThresholds: async (userId) => {
          const settingsDoc = await db
            .collection('users')
            .doc(userId)
            .collection('settings')
            .doc('email')
            .get();
          const thresholds = settingsDoc.data()?.defaultEmailThresholds;
          return Array.isArray(thresholds) ? thresholds : null;
        },
        getPrescriptions: async (userId) => {
          const snapshot = await db
            .collection('users')
            .doc(userId)
            .collection('prescriptions')
            .get();
          // Documents do not store their own ID; take it from the snapshot.
          return snapshot.docs.map((doc) => ({ ...(doc.data() as PrescriptionData), id: doc.id }));
        },
        send: async ({ to, subject, html }) => {
          await sgMail.send({
            to,
            from: 'noreply@itsnoahevans.co.uk', // Verified sender
            subject,
            text: subject,
            html,
          });
        },
      });

      // Aggregate counts only. Never log user IDs, emails, names, document
      // paths or prescription details from this job.
      console.log(
        `Reorder check completed. Users: ${summary.users}, emails sent: ${summary.emailsSent}, ` +
        `skipped unverified: ${summary.skippedUnverified}, skipped without email: ${summary.skippedNoEmail}, ` +
        `skipped disabled: ${summary.skippedDisabled}, errors: ${summary.errors}`
      );
    } catch (error) {
      // Rethrow a sanitised error: the runtime logs thrown errors in full, and
      // Firestore or Auth messages can include paths and identifiers.
      logSafeError('Reorder check', error);
      throw new Error(`Reorder check failed (code: ${safeErrorCode(error)})`);
    }
  });

