import L from 'leaflet';
import { useEffect, useRef, useState } from 'react';
import { MapContext } from '../map/context.ts';
import { TracksLayer } from '../map/layers/tracks.ts';
import { TrailsLayer } from '../map/layers/trails.ts';
import { FollowTool } from '../map/tools/follow.ts';
import { selectAsset, toggleFollow } from '../stores/selection.ts';
import { applyTracks } from '../stores/tracks.ts';
import type { TrackAsset } from '../types/tracking.ts';

// Dev-only (main.tsx, import.meta.env.DEV): `/?bench=1[&n=2000][&hz=1][&pan=1][&follow=1]`.
// Synthetic tracks moving in the Gulf of Thailand; shows fps and p95 frame time from rAF deltas.
const params = new URLSearchParams(location.search);
const N = Number(params.get('n') ?? 2000);
const HZ = Number(params.get('hz') ?? 1);
const PAN = params.get('pan') === '1';
const FOLLOW = params.get('follow') === '1';
const TYPES = ['PSV', 'AHTS', 'Crew Boat', 'Tanker', 'Patrol'] as const;

function synthetic(i: number): TrackAsset {
  const heli = i % 10 === 0;
  return {
    id: `bench-${i}`,
    domain: heli ? 'helicopter' : 'vessel',
    identifier: String(100000000 + i),
    callsign: `B${i}`,
    name: `Bench ${i}`,
    assetType: heli ? 'S-92A' : TYPES[i % TYPES.length],
    lat: 6.5 + Math.random() * 6,
    lon: 99.5 + Math.random() * 5,
    speedKts: 10,
    headingDeg: Math.random() * 360,
    altitudeFt: heli ? 1500 : 0,
    navStatus: 'Underway',
    destination: 'BENCH',
    sourceAdapter: 'bench',
    stale: i % 25 === 0,
    trail: [],
  };
}

function step(a: TrackAsset): TrackAsset {
  const headingDeg = (a.headingDeg + (Math.random() - 0.5) * 20 + 360) % 360;
  const rad = (headingDeg * Math.PI) / 180;
  return {
    ...a,
    headingDeg,
    lat: a.lat + Math.cos(rad) * 0.01,
    lon: a.lon + Math.sin(rad) * 0.01,
    ts: Date.now(),
  };
}

const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length * 0.95)] ?? 0;

export default function TrackBench() {
  const ref = useRef<HTMLDivElement | null>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  const [stats, setStats] = useState('measuring…');

  useEffect(() => {
    if (!ref.current) return;
    const m = L.map(ref.current, { center: [9.5, 102], zoom: 6, zoomControl: false });
    setMap(m);
    let tracks = Array.from({ length: N }, (_, i) => synthetic(i));
    applyTracks(tracks, [], [], true);
    selectAsset(tracks[1].id);
    if (FOLLOW) toggleFollow(tracks[1].id);
    const tick = setInterval(() => {
      tracks = tracks.map(step);
      applyTracks(tracks, [], []);
    }, 1000 / HZ);

    const deltas: number[] = [];
    let last = performance.now();
    let frame = 0;
    let dir = 1;
    const loop = (now: number) => {
      deltas.push(now - last);
      if (deltas.length > 600) deltas.shift();
      last = now;
      if (PAN) {
        if (++frame % 120 === 0) dir = -dir;
        m.panBy([dir * 3, 0], { animate: false });
      }
      raf = requestAnimationFrame(loop);
    };
    let raf = requestAnimationFrame(loop);
    const report = setInterval(() => {
      const recent = deltas.slice(-120);
      const fps = (1000 * recent.length) / recent.reduce((s, d) => s + d, 0);
      setStats(
        `n=${N} hz=${HZ} pan=${PAN ? 1 : 0} · fps ${fps.toFixed(1)} · p95 frame ${p95(deltas).toFixed(1)} ms`,
      );
    }, 1000);
    return () => {
      clearInterval(tick);
      clearInterval(report);
      cancelAnimationFrame(raf);
      m.remove();
    };
  }, []);

  return (
    <div className="dark relative h-full">
      <div ref={ref} className="h-full" />
      <div
        id="bench-stats"
        className="absolute top-2 left-2 z-[1000] rounded bg-black/80 px-2 py-1 font-mono text-xs text-white"
      >
        {stats}
      </div>
      {map && (
        <MapContext.Provider value={map}>
          <TrailsLayer />
          <TracksLayer />
          <FollowTool />
        </MapContext.Provider>
      )}
    </div>
  );
}
