import { useEffect, useRef } from 'react';
import type L from 'leaflet';
import type { WindGridPayload } from '../types/tracking.ts';
import { sampleWindAt } from '../utils/spatialMath.ts';

interface WindParticleCanvasProps {
  map: L.Map | null;
  windGrid: WindGridPayload | null;
  visible: boolean;
  altitudeMode: '10m' | '80m';
  isDark: boolean;
  // Particle colour by flow speed; waves pass their own scale. Keep the reference stable.
  colorFor?: (speed: number, isDark: boolean) => string;
}

interface Particle {
  x: number;
  y: number;
  age: number;
  maxAge: number;
}

function getWindColor(speedKts: number, isDark: boolean): string {
  if (speedKts < 8) {
    return isDark ? 'rgba(56, 189, 248, 0.72)' : 'rgba(2, 132, 199, 0.75)';
  }
  if (speedKts < 14) {
    return isDark ? 'rgba(52, 211, 153, 0.78)' : 'rgba(5, 150, 105, 0.78)';
  }
  if (speedKts < 20) {
    return isDark ? 'rgba(251, 191, 36, 0.84)' : 'rgba(217, 119, 6, 0.85)';
  }
  return isDark ? 'rgba(248, 113, 113, 0.9)' : 'rgba(220, 38, 38, 0.88)';
}

export function WindParticleCanvas({
  map,
  windGrid,
  visible,
  altitudeMode,
  isDark,
  colorFor = getWindColor,
}: WindParticleCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !map) return;

    if (!visible || !windGrid) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
      return;
    }

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const resizeCanvas = () => {
      const size = map.getSize();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(size.x * dpr));
      canvas.height = Math.max(1, Math.floor(size.y * dpr));
      canvas.style.width = `${size.x}px`;
      canvas.style.height = `${size.y}px`;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    };

    resizeCanvas();

    const particleCount = 950;
    const size = map.getSize();
    const particles: Particle[] = Array.from({ length: particleCount }, () => ({
      x: Math.random() * size.x,
      y: Math.random() * size.y,
      age: Math.floor(Math.random() * 75),
      maxAge: 55 + Math.floor(Math.random() * 45),
    }));

    const respawn = (p: Particle, width: number, height: number) => {
      p.x = Math.random() * width;
      p.y = Math.random() * height;
      p.age = 0;
      p.maxAge = 55 + Math.floor(Math.random() * 45);
    };

    const drawStaticVectors = () => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const s = map.getSize();
      ctx.clearRect(0, 0, s.x, s.y);
      const step = 48;
      for (let y = 24; y < s.y; y += step) {
        for (let x = 24; x < s.x; x += step) {
          const ll = map.containerPointToLatLng([x, y]);
          const w = sampleWindAt(windGrid, ll.lat, ll.lng, altitudeMode);
          if (!w) continue;
          const len = Math.min(24, Math.max(8, w.speedKts * 1.1));
          const mag = Math.max(0.1, Math.hypot(w.u, w.v));
          const dx = (w.u / mag) * len;
          const dy = (-w.v / mag) * len;
          ctx.strokeStyle = colorFor(w.speedKts, isDark);
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(x - dx * 0.4, y - dy * 0.4);
          ctx.lineTo(x + dx * 0.6, y + dy * 0.6);
          ctx.stroke();
        }
      }
    };

    let rafId = 0;
    let isMoving = false;

    const handleMoveStart = () => {
      isMoving = true;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const s = map.getSize();
        ctx.clearRect(0, 0, s.x, s.y);
      }
    };

    const handleMoveEnd = () => {
      isMoving = false;
      resizeCanvas();
      const s = map.getSize();
      for (const p of particles) {
        respawn(p, s.x, s.y);
      }
      if (prefersReducedMotion) {
        drawStaticVectors();
      }
    };

    map.on('movestart zoomstart', handleMoveStart);
    map.on('moveend zoomend resize', handleMoveEnd);

    if (prefersReducedMotion) {
      drawStaticVectors();
      return () => {
        map.off('movestart zoomstart', handleMoveStart);
        map.off('moveend zoomend resize', handleMoveEnd);
      };
    }

    const renderFrame = () => {
      const ctx = canvas.getContext('2d');
      if (ctx && !isMoving) {
        const s = map.getSize();
        // Fade previous trail gently without muddying the basemap
        ctx.globalCompositeOperation = 'destination-in';
        ctx.fillStyle = 'rgba(0, 0, 0, 0.91)';
        ctx.fillRect(0, 0, s.x, s.y);
        ctx.globalCompositeOperation = 'source-over';

        const zoom = map.getZoom();
        const speedFactor = 0.085 * Math.pow(1.12, Math.max(0, zoom - 6));
        ctx.lineWidth = isDark ? 1.5 : 1.75;

        for (const p of particles) {
          if (p.age >= p.maxAge || p.x < 0 || p.x > s.x || p.y < 0 || p.y > s.y) {
            respawn(p, s.x, s.y);
            continue;
          }

          const ll = map.containerPointToLatLng([p.x, p.y]);
          const wind = sampleWindAt(windGrid, ll.lat, ll.lng, altitudeMode);
          if (!wind) {
            respawn(p, s.x, s.y);
            continue;
          }

          const nx = p.x + wind.u * speedFactor;
          const ny = p.y - wind.v * speedFactor;

          ctx.strokeStyle = colorFor(wind.speedKts, isDark);
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(nx, ny);
          ctx.stroke();

          p.x = nx;
          p.y = ny;
          p.age += 1;
        }
      }
      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);

    return () => {
      cancelAnimationFrame(rafId);
      map.off('movestart zoomstart', handleMoveStart);
      map.off('moveend zoomend resize', handleMoveEnd);
    };
  }, [map, windGrid, visible, altitudeMode, isDark, colorFor]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-[410]"
    />
  );
}
