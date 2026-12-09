interface HelicopterIconProps {
  className?: string;
}

export function HelicopterIcon({ className = 'w-4 h-4' }: HelicopterIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {/* Top main rotor blade & mast */}
      <path d="M3 6h18" />
      <path d="M12 6v3" />
      {/* Cabin fuselage & windshield */}
      <path d="M7 9h7a5 5 0 0 1 5 5v1a2 2 0 0 1-2 2H9a3 3 0 0 1-3-3v-3a2 2 0 0 1 1-2Z" />
      <path d="M13 9v5h5" />
      {/* Tail boom & tail rotor */}
      <path d="M6 13H2.5" />
      <path d="M2.5 10.5v5" />
      {/* Landing skids */}
      <path d="M9 17v2.5M15 17v2.5" />
      <path d="M7 19.5h10.5" />
    </svg>
  );
}
