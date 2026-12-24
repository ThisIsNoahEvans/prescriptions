import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { watchForNewVersion } from '../utils/appUpdate';

/** Offers a reload once a newer release is ready. It never reloads by itself. */
export function UpdatePrompt({ onRefresh = () => window.location.reload() }: { onRefresh?: () => void }) {
  const [isReady, setIsReady] = useState(false);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    return watchForNewVersion({ container: navigator.serviceWorker, document }, () => setIsReady(true));
  }, []);

  if (!isReady) return null;

  // At the top, clear of the toast and tab bar, and above open dialogs.
  return createPortal(
    <div
      role="status"
      className="fixed left-4 right-4 sm:left-auto sm:right-8 z-[55] flex items-center gap-2 bg-gray-900 text-white py-2 pl-5 pr-2 rounded-lg shadow-lg"
      style={{ top: 'calc(env(safe-area-inset-top, 0px) + 0.75rem)' }}
    >
      <span className="flex-1">New version ready.</span>
      <button
        type="button"
        onClick={onRefresh}
        className="py-2 px-3 font-bold text-blue-300 rounded-lg hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-300 transition-colors"
      >
        Refresh
      </button>
      <button
        type="button"
        onClick={() => setIsReady(false)}
        aria-label="Dismiss"
        className="py-2 px-3 text-gray-300 rounded-lg hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-300 transition-colors"
      >
        ✕
      </button>
    </div>,
    document.body
  );
}
