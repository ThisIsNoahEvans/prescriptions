import { initializeApp, FirebaseApp } from 'firebase/app';
import { getAuth, Auth, setPersistence, browserLocalPersistence } from 'firebase/auth';
import { getFirestore, Firestore } from 'firebase/firestore';
import { getStorage, FirebaseStorage } from 'firebase/storage';
import { logSafeError } from '../utils/safeLog';

// Firebase configuration - these should be set via environment variables
// For now, we'll use a placeholder that needs to be configured
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || '',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || '',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '',
};

let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let db: Firestore | null = null;
let storage: FirebaseStorage | null = null;

export function initializeFirebase(): { app: FirebaseApp; auth: Auth; db: Firestore; storage: FirebaseStorage } {
  if (app && auth && db && storage) {
    return { app, auth, db, storage };
  }

  if (!firebaseConfig.apiKey) {
    throw new Error('Firebase configuration is missing. Please set environment variables.');
  }

  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  // Use the 'prescriptions' named database
  db = getFirestore(app, 'prescriptions');
  storage = getStorage(app);

  // Set persistence to browserLocalPersistence to preserve auth across page refreshes
  setPersistence(auth, browserLocalPersistence).catch((error) => {
    logSafeError('Error setting auth persistence', error);
  });

  return { app, auth, db, storage };
}

export function getFirebaseAuth(): Auth {
  if (!auth) {
    throw new Error('Firebase not initialized. Call initializeFirebase() first.');
  }
  return auth;
}

export function getFirebaseDb(): Firestore {
  if (!db) {
    throw new Error('Firebase not initialized. Call initializeFirebase() first.');
  }
  return db;
}

export function getFirebaseStorage(): FirebaseStorage {
  if (!storage) {
    throw new Error('Firebase not initialized. Call initializeFirebase() first.');
  }
  return storage;
}

