import { useEffect, useRef, useState } from 'react';

// Toolbar dropdown (disclosure pattern: trigger with aria-expanded, panel of plain controls):
// closes on a pointer-down outside it or on Escape, which returns focus to the trigger.
// Opening one dropdown closes the others, since its click is outside theirs.
export function useDropdown() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      if (ref.current?.contains(document.activeElement))
        ref.current.querySelector('button')?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);
  return { open, setOpen, ref };
}

export const MENU_BUTTON_ACTIVE = 'bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950';
