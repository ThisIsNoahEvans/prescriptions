import React from 'react'
import ReactDOM from 'react-dom/client'
import { initializeFirebase } from './firebase/config'
import App from './App.tsx'
import { UpdatePrompt } from './components/UpdatePrompt.tsx'
import './index.css'
import { logSafeError } from './utils/safeLog'

// Register service worker for PWA. Only a build has one: see service-worker/.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js')
      .then(() => {
        console.log('Service Worker registered');
      })
      .catch((error) => {
        logSafeError('Service Worker registration', error);
      });
  });
}

let firebaseReady = false;
try {
  initializeFirebase();
  firebaseReady = true;
} catch (error) {
  logSafeError('Error initializing Firebase', error);
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App firebaseReady={firebaseReady} />
    <UpdatePrompt />
  </React.StrictMode>,
)

