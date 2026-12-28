import { useEffect, useState } from 'react';

// Mount for the lifetime of the write. Firestore resumes it on reconnect,
// so connectivity changes should only update the message.
export function DeliverySaveNotice({ floating = false }: { floating?: boolean }) {
  const [offline, setOffline] = useState(() => !window.navigator.onLine);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 3000);
    const disconnected = () => setOffline(true);
    const connected = () => {
      setOffline(false);
      setSlow(true);
    };
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    window.addEventListener('offline', disconnected);
    window.addEventListener('online', connected);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('beforeunload', warnBeforeLeaving);
      window.removeEventListener('offline', disconnected);
      window.removeEventListener('online', connected);
    };
  }, []);

  if (!offline && !slow && !floating) return null;

  return (
    <p role="status" className={`rounded-lg bg-amber-100 p-3 text-amber-950 dark:bg-amber-950 dark:text-amber-100 ${
      floating ? 'pointer-events-none fixed bottom-24 inset-x-4 z-40 mx-auto max-w-lg shadow-lg' : 'mb-4'
    }`}>
      {offline ? 'You’re offline. Reconnect to finish saving.' : 'Still saving your delivery.'}
      {' '}Keep this page open. Saving hasn’t been confirmed yet.
    </p>
  );
}
