import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

interface ToastProps {
  message: string;
  isError?: boolean;
  action?: ToastAction;
  onClose: () => void;
}

export function Toast(props: ToastProps) {
  if (!props.message) return null;
  return <ToastMessage key={props.message} {...props} />;
}

function ToastMessage({ message, isError = false, action, onClose }: ToastProps) {
  const [isVisible, setIsVisible] = useState(true);
  const hasAction = action !== undefined;

  useEffect(() => {
    let fade: ReturnType<typeof setTimeout> | undefined;
    // Leave time to read the message and reach the action.
    const timer = setTimeout(() => {
      setIsVisible(false);
      fade = setTimeout(onClose, 300); // Wait for fade out animation
    }, hasAction ? 10000 : 3000);

    return () => {
      clearTimeout(timer);
      clearTimeout(fade);
    };
  }, [message, hasAction, onClose]);

  // Rendered in the body so it stays in view: inside the app's scaled wrapper,
  // `fixed` is relative to the page. It sits above the mobile tab bar.
  return createPortal(
    <div
      role={isError ? 'alert' : 'status'}
      className={`fixed bottom-24 left-4 right-4 sm:left-auto sm:right-8 lg:bottom-8 z-[60] flex items-center justify-between gap-4 ${
        isError ? 'bg-red-600' : 'bg-gray-900'
      } text-white py-3 px-6 rounded-lg shadow-lg transition-all duration-300 transform ${
        isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'
      }`}
    >
      <span>{message}</span>
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="-my-2 -mr-3 py-2 px-3 font-bold text-blue-300 rounded-lg hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-300 transition-colors"
        >
          {action.label}
        </button>
      )}
    </div>,
    document.body
  );
}
