import type { ReactNode } from 'react';
import type { WeatherKind } from '../../features/weather/forecast.ts';

const SUN = '#fbbf24';
const MOON = '#93c5fd';
const CLOUD = '#94a3b8';
const RAIN = '#38bdf8';

const Sun = ({ x, y, r }: { x: number; y: number; r: number }) => (
  <g>
    <circle cx={x} cy={y} r={r} fill={SUN} />
    {Array.from({ length: 8 }, (_, i) => (
      <line
        key={i}
        x1={x}
        y1={y - r - 2}
        x2={x}
        y2={y - r - 4.5}
        stroke={SUN}
        strokeWidth={1.8}
        strokeLinecap="round"
        transform={`rotate(${i * 45} ${x} ${y})`}
      />
    ))}
  </g>
);

// Crescent: a disc with a bite taken out of its upper right.
const Moon = ({ x, y, r }: { x: number; y: number; r: number }) => (
  <path
    d={`M${x + r * 0.6} ${y - r * 0.8}A${r} ${r} 0 1 0 ${x + r * 0.9} ${y + r * 0.5}A${r * 0.8} ${r * 0.8} 0 0 1 ${x + r * 0.6} ${y - r * 0.8}Z`}
    fill={MOON}
  />
);

const Cloud = ({ y = 0 }: { y?: number }) => (
  <path
    transform={`translate(0 ${y})`}
    d="M9 25a5 5 0 0 1-.4-10A7 7 0 0 1 22 13.6 5.7 5.7 0 0 1 23 25z"
    fill={CLOUD}
  />
);

const Drops = ({ n }: { n: number }) => (
  <g stroke={RAIN} strokeWidth={2} strokeLinecap="round">
    {Array.from({ length: n }, (_, i) => {
      const x = (n === 2 ? 12 : 9.5) + i * (n === 2 ? 7 : 6.5);
      return <line key={i} x1={x + 1} y1={26} x2={x - 1} y2={30} />;
    })}
  </g>
);

const Bolt = () => <path d="M17 22l-4 6h3.4l-1.4 5 6-8h-3.6l1.6-3z" fill="#facc15" />;

const Fog = () => (
  <g stroke={CLOUD} strokeWidth={2} strokeLinecap="round">
    <line x1={7} y1={27.5} x2={25} y2={27.5} />
    <line x1={11} y1={31} x2={27} y2={31} />
  </g>
);

export function WeatherIcon({
  kind,
  night,
  label,
}: {
  kind: WeatherKind;
  night: boolean;
  label: string;
}) {
  const body: Record<WeatherKind, ReactNode> = {
    clear: night ? <Moon x={16} y={16} r={9} /> : <Sun x={16} y={16} r={6} />,
    partly: (
      <>
        {night ? <Moon x={11} y={11} r={7} /> : <Sun x={11} y={11} r={4.5} />}
        <g transform="translate(5 2) scale(.8)">
          <Cloud />
        </g>
      </>
    ),
    cloudy: <Cloud />,
    fog: (
      <>
        <g transform="translate(0 -3)">
          <Cloud />
        </g>
        <Fog />
      </>
    ),
    drizzle: (
      <>
        <g transform="translate(0 -4)">
          <Cloud />
        </g>
        <g transform="translate(0 -1)">
          <Drops n={2} />
        </g>
      </>
    ),
    rain: (
      <>
        <g transform="translate(0 -4)">
          <Cloud />
        </g>
        <g transform="translate(0 -1)">
          <Drops n={3} />
        </g>
      </>
    ),
    showers: (
      <>
        {night ? <Moon x={11} y={9} r={6} /> : <Sun x={11} y={9} r={4} />}
        <g transform="translate(5 -1) scale(.8)">
          <Cloud />
        </g>
        <g transform="translate(3 -1)">
          <Drops n={2} />
        </g>
      </>
    ),
    thunder: (
      <>
        <g transform="translate(0 -5)">
          <Cloud />
        </g>
        <g transform="translate(0 -3)">
          <Bolt />
        </g>
      </>
    ),
  };
  return (
    <svg role="img" aria-label={label} viewBox="0 0 32 32" className="w-8 h-8 mx-auto">
      {body[kind]}
    </svg>
  );
}
