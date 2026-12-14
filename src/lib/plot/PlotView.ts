/**
 * PlotView: the owner of one canvas plot.
 *
 * The split follows PathFinder's canvas core. A plot is described by a
 * PlotSpec of pure functions: `layout` turns a size into a scene of marks
 * with geometry, `paint` draws exactly one frame from that scene. This class
 * owns everything that is not pure: the backing store and devicePixelRatio,
 * the one animation loop, the springs, hover and focus state, pointer and
 * keyboard input, and the tooltip's position. It holds listeners and
 * observers, so it exposes destroy().
 *
 * All geometry is in CSS pixels. This is the only place devicePixelRatio is
 * applied.
 */

import { ticker } from "../AnimationTicker";
import { getPlotTokens, subscribePlotTokens, type PlotTokens } from "./tokens";

/** Anything a plot draws that can be pointed at. The box is the hit target. */
export interface Mark {
  /** Stable across frames: identifies the mark for hover and focus tweens. */
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlotSize {
  width: number;
  height: number;
}

export interface PaintContext<S> {
  ctx: CanvasRenderingContext2D;
  size: PlotSize;
  scene: S;
  tokens: PlotTokens;
  /** Spring positions, one per value returned by `spec.targets`. */
  values: Float64Array;
  /** How far a mark is into its hover highlight, 0 to 1. */
  wash: (key: string) => number;
  /** The mark under the pointer or the keyboard focus, if any. */
  activeKey: string | null;
  /** True when the active mark was reached by keyboard, which draws a focus ring. */
  keyboard: boolean;
}

/** Horizontal drag and zoom, for a plot whose x axis can be navigated. */
export interface PlotGestures {
  /** `dx` is the pointer's travel since the previous event, in CSS pixels. */
  onPan: (dx: number, size: PlotSize) => void;
  /** `factor` above 1 zooms out, below 1 zooms in, about the plot x `at`. */
  onZoom: (factor: number, at: number, size: PlotSize) => void;
  /** The gesture ended; the plot may now fetch for the settled window. */
  onSettle: () => void;
}

export interface PlotSpec<S, M extends Mark> {
  /** The plot's height for a given width. The width is the container's. */
  height: (width: number) => number;
  /** Pure: geometry for this size. Runs when the size, the data or the theme changes. */
  layout: (size: PlotSize, tokens: PlotTokens) => S;
  /** Pure: draw one frame. */
  paint: (context: PaintContext<S>) => void;
  /** The marks that can be hovered, focused and selected, in reading order. */
  marks: (scene: S) => readonly M[];
  /**
   * The animated channel: one number per sprung value, usually a bar length
   * or a cell's position on a colour ramp. Omit for a plot that does not animate.
   */
  targets?: (scene: S) => ArrayLike<number>;
  /** A faster hit test than the default scan, for plots with many marks. */
  hitTest?: (scene: S, x: number, y: number) => M | null;
  gestures?: PlotGestures;
}

export interface PlotCallbacks<M extends Mark> {
  /** The hovered or focused mark changed. `keyboard` is true for arrow-key focus. */
  onActive: (mark: M | null, keyboard: boolean) => void;
  onSelect: (mark: M) => void;
  tooltip: () => HTMLElement | null;
}

// A spring with a hint of life and no wobble: damping ratio about 0.67.
const TENSION = 180;
const FRICTION = 18;
const VELOCITY_EPSILON = 0.0005;
const POSITION_EPSILON = 0.0008;
const MAX_DT = 0.064;

/** Matches --t-fast: how long a hover highlight takes to arrive or leave. */
const WASH_MS = 99;
/** Pointer travel, in CSS pixels, before a press counts as a drag and not a click. */
const DRAG_THRESHOLD = 4;
/** The gap between the pointer and the tooltip. */
const TOOLTIP_OFFSET = 14;

interface Tween {
  from: number;
  to: number;
  start: number;
}

export class PlotView<S, M extends Mark> {
  private spec: PlotSpec<S, M>;
  private readonly callbacks: PlotCallbacks<M>;
  private readonly canvas: HTMLCanvasElement;
  private readonly host: HTMLElement;
  private readonly ctx: CanvasRenderingContext2D;

  private readonly resizeObserver: ResizeObserver;
  private readonly reducedMotion: MediaQueryList;
  private dprQuery: MediaQueryList | null = null;
  private readonly unsubscribeTokens: () => void;

  private tokens: PlotTokens;
  private size: PlotSize = { width: 0, height: 0 };
  private dpr = 1;
  private scene: S | null = null;
  private marks: readonly M[] = [];

  private positions = new Float64Array(0);
  private velocities = new Float64Array(0);
  private targets = new Float64Array(0);
  private settled = true;
  private hasPainted = false;

  private readonly washes = new Map<string, Tween>();
  private active: M | null = null;
  private keyboard = false;
  private pointer: { x: number; y: number } | null = null;

  private drag: { id: number; lastX: number; travelled: number } | null = null;
  private suppressClick = false;

  private layoutDirty = true;
  private paintDirty = true;
  private scheduled = false;
  private lastTime = 0;
  private destroyed = false;

  constructor(canvas: HTMLCanvasElement, host: HTMLElement, spec: PlotSpec<S, M>, callbacks: PlotCallbacks<M>) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("PlotView: this browser cannot create a 2D canvas context");
    this.canvas = canvas;
    this.host = host;
    this.ctx = ctx;
    this.spec = spec;
    this.callbacks = callbacks;
    this.tokens = getPlotTokens();
    this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    this.resizeObserver = new ResizeObserver(() => this.relayout());
    this.resizeObserver.observe(host);
    this.watchDpr();

    this.unsubscribeTokens = subscribePlotTokens(() => {
      this.tokens = getPlotTokens();
      this.relayout();
    });
    // Canvas text is measured and drawn with whatever face is loaded. When a
    // web font arrives the labels have to be laid out again.
    document.fonts.addEventListener("loadingdone", this.onFontsLoaded);

    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerleave", this.onPointerLeave);
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerUp);
    canvas.addEventListener("click", this.onClick);
    canvas.addEventListener("keydown", this.onKeyDown);
    canvas.addEventListener("focus", this.onFocus);
    canvas.addEventListener("blur", this.onBlur);
    // Non-passive, so a zoom can stop the page from scrolling. Only a plot
    // with gestures pays for that: on every other plot the wheel stays the
    // compositor's.
    if (spec.gestures) canvas.addEventListener("wheel", this.onWheel, { passive: false });

    this.schedule();
  }

  /** Swap in the latest spec. The caller says what changed with relayout() or repaint(). */
  setSpec(spec: PlotSpec<S, M>): void {
    this.spec = spec;
  }

  /** The data or the size changed: recompute geometry, retarget the springs, repaint. */
  relayout(): void {
    this.layoutDirty = true;
    this.schedule();
  }

  /** Only what is painted changed (a selection, an isolated series): geometry stands. */
  repaint(): void {
    this.paintDirty = true;
    this.schedule();
  }

  /** Re-place the tooltip, after React has rendered new content into it. */
  placeTooltip(): void {
    const tip = this.callbacks.tooltip();
    if (!tip || !this.active) return;
    const rect = this.canvas.getBoundingClientRect();
    let x: number;
    let y: number;
    if (this.keyboard || !this.pointer) {
      // Keyboard focus has no pointer, so the tooltip hangs off the mark.
      x = rect.left + this.active.x + this.active.w / 2 + TOOLTIP_OFFSET;
      y = rect.top + this.active.y + this.active.h / 2 + TOOLTIP_OFFSET;
    } else {
      x = this.pointer.x + TOOLTIP_OFFSET;
      y = this.pointer.y + TOOLTIP_OFFSET;
    }
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const margin = 8;
    // Flip to the other side of the anchor before clamping, so the tooltip
    // never covers the mark it describes.
    if (x + width + margin > window.innerWidth) x -= width + TOOLTIP_OFFSET * 2;
    if (y + height + margin > window.innerHeight) y -= height + TOOLTIP_OFFSET * 2;
    x = Math.max(margin, Math.min(x, window.innerWidth - width - margin));
    y = Math.max(margin, Math.min(y, window.innerHeight - height - margin));
    tip.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  }

  destroy(): void {
    this.destroyed = true;
    ticker.unsubscribe(this.tick);
    this.resizeObserver.disconnect();
    this.dprQuery?.removeEventListener("change", this.onDprChange);
    this.unsubscribeTokens();
    document.fonts.removeEventListener("loadingdone", this.onFontsLoaded);
    const canvas = this.canvas;
    canvas.removeEventListener("pointermove", this.onPointerMove);
    canvas.removeEventListener("pointerleave", this.onPointerLeave);
    canvas.removeEventListener("pointerdown", this.onPointerDown);
    canvas.removeEventListener("pointerup", this.onPointerUp);
    canvas.removeEventListener("pointercancel", this.onPointerUp);
    canvas.removeEventListener("click", this.onClick);
    canvas.removeEventListener("keydown", this.onKeyDown);
    canvas.removeEventListener("focus", this.onFocus);
    canvas.removeEventListener("blur", this.onBlur);
    canvas.removeEventListener("wheel", this.onWheel);
    this.washes.clear();
  }

  // ── Frame loop ────────────────────────────────────────────────────

  private schedule(): void {
    if (this.scheduled || this.destroyed) return;
    this.scheduled = true;
    this.lastTime = 0;
    ticker.subscribe(this.tick);
  }

  /** One frame. Returns true to keep ticking: a spring is moving or a wash is fading. */
  private readonly tick = (now: number): boolean => {
    if (this.destroyed) return false;

    if (this.layoutDirty) this.runLayout();
    const moving = this.stepSprings(now);
    const fading = this.sweepWashes(now);

    if (this.paintDirty || moving || fading) {
      this.paintDirty = false;
      this.runPaint(now);
    }

    if (moving || fading || this.layoutDirty || this.paintDirty) return true;
    this.scheduled = false;
    return false;
  };

  private runLayout(): void {
    this.layoutDirty = false;
    const width = Math.floor(this.host.clientWidth);
    if (width <= 0) return;

    const height = Math.max(1, Math.round(this.spec.height(width)));
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    if (width !== this.size.width || height !== this.size.height || dpr !== this.dpr) {
      this.size = { width, height };
      this.dpr = dpr;
      this.canvas.style.height = `${height}px`;
      this.canvas.width = Math.round(width * dpr);
      this.canvas.height = Math.round(height * dpr);
    }

    this.scene = this.spec.layout(this.size, this.tokens);
    this.marks = this.spec.marks(this.scene);
    this.retarget(this.spec.targets ? this.spec.targets(this.scene) : []);

    // Geometry moved under a stationary pointer: find what it is over now.
    if (this.active) {
      const key = this.active.key;
      const still = this.marks.find((mark) => mark.key === key) ?? null;
      if (still) this.active = still;
      else this.setActive(null, false);
    }
    this.paintDirty = true;
  }

  private retarget(next: ArrayLike<number>): void {
    const count = next.length;
    if (count !== this.targets.length) {
      const positions = new Float64Array(count);
      const velocities = new Float64Array(count);
      // A slot that existed keeps its motion; a new one starts where it belongs.
      const shared = Math.min(count, this.positions.length);
      positions.set(this.positions.subarray(0, shared));
      velocities.set(this.velocities.subarray(0, shared));
      for (let i = shared; i < count; i++) positions[i] = next[i];
      this.positions = positions;
      this.velocities = velocities;
      this.targets = new Float64Array(count);
    }
    for (let i = 0; i < count; i++) this.targets[i] = next[i];

    // The first frame shows the data where it is. So does every frame for a
    // reader who asked for less motion.
    if (!this.hasPainted || this.reducedMotion.matches) {
      this.positions.set(this.targets);
      this.velocities.fill(0);
      this.settled = true;
    } else {
      this.settled = false;
    }
  }

  private stepSprings(now: number): boolean {
    if (this.settled) return false;
    if (this.lastTime === 0) {
      this.lastTime = now;
      return true;
    }
    const dt = Math.min((now - this.lastTime) / 1000, MAX_DT);
    this.lastTime = now;

    let allSettled = true;
    const { positions, velocities, targets } = this;
    for (let i = 0; i < positions.length; i++) {
      const displacement = targets[i] - positions[i];
      let velocity = velocities[i] + (TENSION * displacement - FRICTION * velocities[i]) * dt;
      let position = positions[i] + velocity * dt;
      if (Math.abs(velocity) < VELOCITY_EPSILON && Math.abs(displacement) < POSITION_EPSILON) {
        position = targets[i];
        velocity = 0;
      } else {
        allSettled = false;
      }
      positions[i] = position;
      velocities[i] = velocity;
    }
    this.settled = allSettled;
    return true;
  }

  private runPaint(now: number): void {
    if (!this.scene || this.size.width === 0) return;
    const { ctx, dpr, size } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.width, size.height);
    this.spec.paint({
      ctx,
      size,
      scene: this.scene,
      tokens: this.tokens,
      values: this.positions,
      wash: (key) => this.sampleWash(key, now),
      activeKey: this.active ? this.active.key : null,
      keyboard: this.keyboard,
    });
    this.hasPainted = true;
  }

  // ── Hover washes ──────────────────────────────────────────────────

  private beginWash(key: string, to: number, now: number): void {
    if (this.reducedMotion.matches) {
      this.washes.delete(key);
      return;
    }
    const from = this.sampleWash(key, now, 1 - to);
    if (from === to) this.washes.delete(key);
    else this.washes.set(key, { from, to, start: now });
  }

  private sampleWash(key: string, now: number, base?: number): number {
    const tween = this.washes.get(key);
    const steady = base ?? (this.active && this.active.key === key ? 1 : 0);
    if (!tween) return steady;
    const progress = (now - tween.start) / WASH_MS;
    if (progress >= 1) return tween.to;
    const eased = 1 - Math.pow(1 - Math.max(0, progress), 3);
    return tween.from + (tween.to - tween.from) * eased;
  }

  /** Drops finished tweens. Returns true while any is still running. */
  private sweepWashes(now: number): boolean {
    let live = false;
    for (const [key, tween] of this.washes) {
      if (now - tween.start < WASH_MS) live = true;
      else this.washes.delete(key);
    }
    return live;
  }

  // ── Active mark ───────────────────────────────────────────────────

  private setActive(mark: M | null, keyboard: boolean): void {
    const previous = this.active;
    if (previous?.key === mark?.key && this.keyboard === keyboard) {
      if (mark) this.active = mark;
      return;
    }
    const now = performance.now();
    if (previous && previous.key !== mark?.key) this.beginWash(previous.key, 0, now);
    if (mark && mark.key !== previous?.key) this.beginWash(mark.key, 1, now);
    this.active = mark;
    this.keyboard = keyboard;
    this.callbacks.onActive(mark, keyboard);
    this.repaint();
  }

  private hit(x: number, y: number): M | null {
    if (!this.scene) return null;
    if (this.spec.hitTest) return this.spec.hitTest(this.scene, x, y);
    // Later marks are painted on top, so they win the hit.
    for (let i = this.marks.length - 1; i >= 0; i--) {
      const mark = this.marks[i];
      if (x >= mark.x && x <= mark.x + mark.w && y >= mark.y && y <= mark.y + mark.h) return mark;
    }
    return null;
  }

  private localPoint(event: PointerEvent | MouseEvent | WheelEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  // ── Pointer ───────────────────────────────────────────────────────

  private readonly onPointerMove = (event: PointerEvent): void => {
    this.pointer = { x: event.clientX, y: event.clientY };

    if (this.drag && this.drag.id === event.pointerId) {
      const dx = event.clientX - this.drag.lastX;
      this.drag.lastX = event.clientX;
      this.drag.travelled += Math.abs(dx);
      if (this.drag.travelled > DRAG_THRESHOLD) {
        this.canvas.dataset.cursor = "grabbing";
        this.setActive(null, false);
        this.spec.gestures?.onPan(dx, this.size);
      }
      return;
    }

    const { x, y } = this.localPoint(event);
    this.setActive(this.hit(x, y), false);
    this.placeTooltip();
  };

  private readonly onPointerLeave = (): void => {
    this.pointer = null;
    if (!this.drag) this.setActive(null, false);
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (!this.spec.gestures || event.button !== 0) return;
    this.drag = { id: event.pointerId, lastX: event.clientX, travelled: 0 };
    this.canvas.setPointerCapture(event.pointerId);
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (!this.drag || this.drag.id !== event.pointerId) return;
    const dragged = this.drag.travelled > DRAG_THRESHOLD;
    this.drag = null;
    if (this.canvas.hasPointerCapture(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId);
    if (dragged) {
      // The click that follows a drag is the end of the drag, not a selection.
      this.suppressClick = true;
      this.canvas.dataset.cursor = "grab";
      this.spec.gestures?.onSettle();
    }
  };

  private readonly onClick = (event: MouseEvent): void => {
    if (this.suppressClick) {
      this.suppressClick = false;
      return;
    }
    // A click reports whole pixels, while the move that put the tooltip up
    // reported fractions of one. Testing the click's own coordinates can land
    // on the other side of a mark's edge from the hover, so a mark that shows
    // its tooltip would not select. The pointer's last position is used when
    // the click happened on that same pixel.
    const at = this.pointerAt(event) ?? { x: event.clientX, y: event.clientY };
    const rect = this.canvas.getBoundingClientRect();
    const mark = this.hit(at.x - rect.left, at.y - rect.top);
    if (mark) this.callbacks.onSelect(mark);
  };

  /** The pointer's last reported position, when this event happened on the same pixel. */
  private pointerAt(event: MouseEvent): { x: number; y: number } | null {
    const pointer = this.pointer;
    if (!pointer) return null;
    if (Math.abs(pointer.x - event.clientX) >= 1 || Math.abs(pointer.y - event.clientY) >= 1) return null;
    return pointer;
  }

  private wheelSettle = 0;

  private readonly onWheel = (event: WheelEvent): void => {
    const gestures = this.spec.gestures;
    if (!gestures) return;
    // A plain vertical wheel belongs to the page. Zoom is a pinch (which
    // arrives as ctrl+wheel) or ctrl/cmd+wheel; pan is a horizontal wheel.
    const zooming = event.ctrlKey || event.metaKey;
    const panning = !zooming && Math.abs(event.deltaX) > Math.abs(event.deltaY);
    if (!zooming && !panning) return;
    event.preventDefault();
    if (zooming) gestures.onZoom(Math.exp(event.deltaY * 0.0025), this.localPoint(event).x, this.size);
    else gestures.onPan(-event.deltaX, this.size);
    this.setActive(null, false);
    window.clearTimeout(this.wheelSettle);
    this.wheelSettle = window.setTimeout(() => {
      if (!this.destroyed) gestures.onSettle();
    }, 140);
  };

  // ── Keyboard ──────────────────────────────────────────────────────

  private readonly onFocus = (): void => {
    // Only a keyboard arrival shows the first mark. A click also focuses the
    // canvas, and the pointer already says where the reader is looking.
    if (!this.active && this.marks.length > 0 && this.canvas.matches(":focus-visible")) {
      this.setActive(this.marks[0], true);
      this.placeTooltip();
    }
  };

  private readonly onBlur = (): void => {
    if (this.keyboard) this.setActive(null, false);
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const gestures = this.spec.gestures;
    if (gestures && (event.key === "+" || event.key === "=" || event.key === "-")) {
      event.preventDefault();
      gestures.onZoom(event.key === "-" ? 1.5 : 1 / 1.5, this.size.width / 2, this.size);
      gestures.onSettle();
      return;
    }

    if (event.key === "Escape") {
      this.setActive(null, false);
      return;
    }
    if (this.marks.length === 0) return;

    if (event.key === "Enter" || event.key === " ") {
      if (this.active) {
        event.preventDefault();
        this.callbacks.onSelect(this.active);
      }
      return;
    }

    let next: M | null = null;
    if (event.key === "Home") next = this.marks[0];
    else if (event.key === "End") next = this.marks[this.marks.length - 1];
    else if (event.key.startsWith("Arrow")) {
      next = this.active ? this.neighbour(this.active, event.key) : this.marks[0];
      // With a navigable x axis and nothing further that way, the arrow pans.
      if (!next && gestures && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault();
        gestures.onPan(event.key === "ArrowLeft" ? this.size.width * 0.2 : -this.size.width * 0.2, this.size);
        gestures.onSettle();
        return;
      }
    }
    if (!next) return;
    event.preventDefault();
    this.setActive(next, true);
    this.placeTooltip();
  };

  /**
   * The nearest mark in an arrow's direction. Distance along the axis of
   * travel counts once and drift across it counts triple, so an arrow walks
   * a row or a column before it jumps to another. That one rule serves a
   * grid, a bar list and a set of tracks alike.
   */
  private neighbour(from: M, key: string): M | null {
    const cx = from.x + from.w / 2;
    const cy = from.y + from.h / 2;
    let best: M | null = null;
    let bestCost = Infinity;
    for (const mark of this.marks) {
      if (mark.key === from.key) continue;
      const dx = mark.x + mark.w / 2 - cx;
      const dy = mark.y + mark.h / 2 - cy;
      let along: number;
      let across: number;
      if (key === "ArrowRight") { along = dx; across = Math.abs(dy); }
      else if (key === "ArrowLeft") { along = -dx; across = Math.abs(dy); }
      else if (key === "ArrowDown") { along = dy; across = Math.abs(dx); }
      else { along = -dy; across = Math.abs(dx); }
      if (along <= 0.5) continue;
      const cost = along + across * 3;
      if (cost < bestCost) {
        bestCost = cost;
        best = mark;
      }
    }
    return best;
  }

  // ── Environment ───────────────────────────────────────────────────

  private readonly onFontsLoaded = (): void => {
    this.relayout();
  };

  private readonly onDprChange = (): void => {
    this.watchDpr();
    this.relayout();
  };

  /** A resolution query matches one exact ratio, so it is re-armed on every change. */
  private watchDpr(): void {
    this.dprQuery?.removeEventListener("change", this.onDprChange);
    this.dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    this.dprQuery.addEventListener("change", this.onDprChange);
  }
}
