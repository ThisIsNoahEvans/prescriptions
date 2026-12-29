import { useEffect, useRef, useState } from 'react';
import { lockBodyScroll, unlockBodyScroll } from '../utils/scrollLock';

// The caller mounts only while open. Keep the content mounted during the exit
// transition and cancel both callbacks if the parent dismisses it first.
export function useModalTransition(onClose: () => void) {
  const [isVisible, setIsVisible] = useState(false);
  const closing = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    lockBodyScroll();
    const frame = requestAnimationFrame(() => {
      if (!closing.current) setIsVisible(true);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      clearTimeout(closing.current);
      unlockBodyScroll();
    };
  }, []);

  const handleClose = () => {
    if (closing.current) return;
    setIsVisible(false);
    closing.current = setTimeout(onClose, 300);
  };

  return { isVisible, handleClose };
}
