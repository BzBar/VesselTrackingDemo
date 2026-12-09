const STATIC_ANGLE = 0.4; // rad: the rotor at rest (reduced motion, or before the first tick)
const STEP = 0.5; // rad per tick: about 1.6 turns a second at 20 fps
const TICK_MS = 50;

// Spins the helicopter rotors: calls `draw` about 20 times a second, only while `setActive(true)`
// (helicopters on screen), the tab is visible and the user has not asked for reduced motion.
export function createRotorLoop(draw: () => void) {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let angle = STATIC_ANGLE;
  let active = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const sync = () => {
    const run = active && !document.hidden && !reduced.matches;
    if (run && timer === undefined) {
      timer = setInterval(() => {
        angle = (angle + STEP) % (Math.PI * 2);
        draw();
      }, TICK_MS);
    } else if (!run && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    if (reduced.matches) angle = STATIC_ANGLE;
  };
  document.addEventListener('visibilitychange', sync);
  reduced.addEventListener('change', sync);
  return {
    angle: () => angle,
    setActive: (on: boolean) => {
      active = on;
      sync();
    },
    dispose: () => {
      active = false;
      sync();
      document.removeEventListener('visibilitychange', sync);
      reduced.removeEventListener('change', sync);
    },
  };
}
