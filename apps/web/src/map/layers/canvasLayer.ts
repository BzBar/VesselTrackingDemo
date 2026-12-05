import L from 'leaflet';

// Coalesces any number of requests in one animation frame into one call.
export function frameBatcher(fn: () => void) {
  let id = 0;
  return {
    request: () => {
      if (!id)
        id = requestAnimationFrame(() => {
          id = 0;
          fn();
        });
    },
    cancel: () => {
      cancelAnimationFrame(id);
      id = 0;
    },
  };
}

export type CanvasDraw = (
  ctx: CanvasRenderingContext2D,
  map: L.Map,
  size: L.Point,
  dpr: number,
) => void;

// A viewport-sized canvas in its own pane, redrawn at most once per frame: on `redraw()` and on
// every view change (pan, flyTo frames, zoom end, resize). Hidden during the zoom animation
// (leaflet-zoom-hide). No pointer events, so layers below stay clickable; owners hit-test.
export class CanvasLayer extends L.Layer {
  private canvas = L.DomUtil.create('canvas', 'leaflet-zoom-hide');
  private frame = frameBatcher(() => this.draw());
  private target: L.Map | null = null;
  private paneName: string;
  private zIndex: number;
  private drawFn: CanvasDraw;

  constructor(paneName: string, zIndex: number, drawFn: CanvasDraw) {
    super();
    this.paneName = paneName;
    this.zIndex = zIndex;
    this.drawFn = drawFn;
  }

  redraw = () => this.frame.request();

  onAdd(map: L.Map): this {
    const pane = map.getPane(this.paneName) ?? map.createPane(this.paneName);
    pane.style.zIndex = String(this.zIndex);
    this.canvas.style.pointerEvents = 'none';
    pane.appendChild(this.canvas);
    this.target = map;
    map.on('move zoomend resize viewreset', this.redraw);
    this.redraw();
    return this;
  }

  onRemove(map: L.Map): this {
    map.off('move zoomend resize viewreset', this.redraw);
    this.frame.cancel();
    this.canvas.remove();
    this.target = null;
    return this;
  }

  private draw() {
    const map = this.target;
    if (!map) return;
    const size = map.getSize();
    const dpr = window.devicePixelRatio || 1;
    const { canvas } = this;
    const w = Math.round(size.x * dpr);
    const h = Math.round(size.y * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      canvas.style.width = `${size.x}px`;
      canvas.style.height = `${size.y}px`;
    }
    // Pinned to the container's top-left so draw callbacks use container points.
    L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.x, size.y);
    this.drawFn(ctx, map, size, dpr);
  }
}
