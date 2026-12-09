import type { ReactNode } from 'react';
import { useId, useState } from 'react';
import { MENU_BUTTON_ACTIVE, useDropdown } from './useDropdown.ts';

// Hover / keyboard-focus tooltip that opens to the left (the rail hugs the right edge).
// The child gets the id for aria-describedby; Escape dismisses it.
export function Tooltip({
  label,
  suppress = false,
  children,
}: {
  label: string;
  suppress?: boolean;
  children: (describedBy: string | undefined) => ReactNode;
}) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const visible = shown && !suppress;
  return (
    <span
      className="relative inline-flex"
      onMouseEnter={() => setShown(true)}
      onMouseLeave={() => setShown(false)}
      onFocus={() => setShown(true)}
      onBlur={() => setShown(false)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setShown(false);
      }}
    >
      {children(visible ? id : undefined)}
      {visible && (
        <span
          id={id}
          role="tooltip"
          className="pointer-events-none absolute right-full top-1/2 -translate-y-1/2 mr-2 z-[520] whitespace-nowrap rounded-md bg-slate-900 dark:bg-slate-100 px-2 py-1 text-[11px] font-medium text-white dark:text-slate-900 shadow-lg"
        >
          {label}
        </span>
      )}
    </span>
  );
}

// Rail width: one w-9 button plus the p-0.5 padding on both sides. Popovers anchored in the same
// right column (the Weather widget) offset by this plus a gap so they never cover the rail.
export const RAIL_WIDTH_REM = 2.5;

export const RAIL_BUTTON =
  'inline-flex items-center justify-center w-9 h-9 rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-sky-500';
export const RAIL_IDLE =
  'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-sky-600 dark:hover:text-cyan-400';
export const RAIL_ACTIVE = MENU_BUTTON_ACTIVE;

export function RailButton({
  label,
  icon,
  onClick,
  pressed,
  activeClass = RAIL_ACTIVE,
}: {
  label: string;
  icon: ReactNode;
  onClick: () => void;
  pressed?: boolean;
  activeClass?: string;
}) {
  return (
    <Tooltip label={label}>
      {(describedBy) => (
        <button
          type="button"
          aria-label={label}
          aria-describedby={describedBy}
          aria-pressed={pressed}
          onClick={onClick}
          className={`${RAIL_BUTTON} ${pressed ? activeClass : RAIL_IDLE}`}
        >
          {icon}
        </button>
      )}
    </Tooltip>
  );
}

// Rail button that opens a panel to its left (disclosure pattern, see useDropdown).
export function RailPopover({
  label,
  icon,
  widthClass,
  children,
}: {
  label: string;
  icon: ReactNode;
  widthClass: string;
  children: (close: () => void) => ReactNode;
}) {
  const { open, setOpen, ref } = useDropdown();
  return (
    <div ref={ref} className="relative">
      <Tooltip label={label} suppress={open}>
        {(describedBy) => (
          <button
            type="button"
            aria-label={label}
            aria-describedby={describedBy}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className={`${RAIL_BUTTON} ${open ? RAIL_ACTIVE : RAIL_IDLE}`}
          >
            {icon}
          </button>
        )}
      </Tooltip>
      {open && (
        <div
          className={`absolute right-full top-0 mr-2 ${widthClass} max-h-[min(28rem,70vh)] overflow-y-auto ops-scroll glass rounded-xl py-1 z-[500]`}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}
