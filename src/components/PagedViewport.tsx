import { batch, computed, pixelRatio, signal, untracked, View } from "nsh";
import type { MouseEvent, PinchEvent, PressEvent, WheelEvent } from "nsh";
import {
  currentPage,
  currentSpread,
  currentSpreadIndex,
  isLoupeActive,
  MAX_ZOOM,
  MIN_ZOOM,
  pageSizes,
  preferences,
  settings,
  setZoom,
  stepReading,
  toggleHud,
  zoom,
} from "../store";
import { rotatedAspect, rotatedSize, visualOrder } from "../spread";
import { motion } from "../ui/tokens";
import { PageImage } from "./PageImage";

const DEFAULT_ASPECT = 2 / 3;
const DRAG_SLOP = 5;
const SWIPE_THRESHOLD = 60;
const EDGE_TURN_THRESHOLD = 90;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Single and double page viewport with fit modes, pinch/wheel zoom around the
 * pointer, drag panning, double-click zoom and direction-aware click zones. */
export function PagedViewport(props: { onInteract: () => void }) {
  const viewport = signal({ width: 0, height: 0 });
  const rawPan = signal({ x: 0, y: 0 });
  const panOwner = signal("");
  const animate = signal(false);
  const pointer = signal<{ x: number; y: number } | null>(null);
  const dragging = signal(false);

  let drag: { x: number; y: number; panX: number; panY: number; moved: boolean } | null = null;
  let suppressClick = false;
  let wheelAccum = 0;
  let edgeAccum = 0;
  let lastWheelAt = 0;
  let lastTurnAt = 0;

  const geometry = () => {
    const { width: vw, height: vh } = viewport();
    const spread = currentSpread();
    const s = settings();
    const sizes = pageSizes();
    const order = spread ? visualOrder(spread, s.direction) : [];
    const aspects = order.map((index) => rotatedAspect(sizes[index], s.rotation, DEFAULT_ASPECT));
    const sumAspect = aspects.reduce((a, b) => a + b, 0) || DEFAULT_ASPECT;
    let baseW = 0;
    let baseH = 0;
    if (vw > 0 && vh > 0) {
      switch (s.fit) {
        case "width":
          baseW = vw;
          baseH = vw / sumAspect;
          break;
        case "height":
          baseH = vh;
          baseW = vh * sumAspect;
          break;
        case "original": {
          const heights = order.map((i) => sizes[i]?.height || 0).filter((h) => h > 0);
          baseH = heights.length ? Math.max(...heights) : vh;
          baseW = baseH * sumAspect;
          break;
        }
        default:
          baseH = Math.min(vh, vw / sumAspect);
          baseW = baseH * sumAspect;
      }
      // Keep small pages at or below their pixel resolution when asked.
      if (s.fit !== "original" && preferences().constrainUpscale) {
        const naturalH = Math.max(
          ...order.map((i) => rotatedSize(sizes[i], s.rotation).height),
          0,
        );
        if (naturalH > 0) {
          const maxH = naturalH / Math.max(1, pixelRatio());
          if (baseH > maxH) {
            baseH = maxH;
            baseW = baseH * sumAspect;
          }
        }
      }
    }
    const z = zoom();
    const dispW = baseW * z;
    const dispH = baseH * z;
    const maxX = Math.max(0, (dispW - vw) / 2);
    const maxY = Math.max(0, (dispH - vh) / 2);
    return { vw, vh, order, aspects, baseW, baseH, z, maxX, maxY };
  };

  const clampPan = (x: number, y: number, g = untracked(geometry)) => ({
    x: clamp(x, -g.maxX, g.maxX),
    y: clamp(y, -g.maxY, g.maxY),
  });

  const ownerKey = () => `${currentSpreadIndex()}:${settings().fit}:${settings().rotation}`;

  // Pan belongs to the current spread + fit mode; changing either resets it,
  // and resizing or zooming clamps it without an effect writing state.
  const pan = computed(() => {
    const g = geometry();
    if (panOwner() !== ownerKey() || (g.maxX <= 0.5 && g.maxY <= 0.5)) return { x: 0, y: 0 };
    return clampPan(rawPan().x, rawPan().y, g);
  });

  const setPan = (next: { x: number; y: number }) => {
    batch(() => {
      panOwner.set(untracked(ownerKey));
      rawPan.set(next);
    });
  };

  const zoomAround = (nextZoom: number, px: number, py: number, animated: boolean) => {
    const g = untracked(geometry);
    const z1 = g.z;
    const z2 = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM);
    if (z2 === z1) return;
    const p = untracked(pan);
    const cx = px - g.vw / 2;
    const cy = py - g.vh / 2;
    const ratio = z2 / z1;
    const nextMaxX = Math.max(0, (g.baseW * z2 - g.vw) / 2);
    const nextMaxY = Math.max(0, (g.baseH * z2 - g.vh) / 2);
    const nextPan =
      nextMaxX <= 0.5 && nextMaxY <= 0.5
        ? { x: 0, y: 0 }
        : clampPan(cx - (cx - p.x) * ratio, cy - (cy - p.y) * ratio, {
            ...g,
            maxX: nextMaxX,
            maxY: nextMaxY,
          });
    batch(() => {
      animate.set(animated);
      setZoom(z2);
      setPan(nextPan);
    });
  };

  const turnByWheel = (delta: 1 | -1) => {
    const now = Date.now();
    if (now - lastTurnAt < 220) return;
    lastTurnAt = now;
    stepReading(delta);
  };

  const onWheel = (e: WheelEvent) => {
    props.onInteract();
    const g = untracked(geometry);
    if (g.vw <= 0) return;
    if (e.modifiers.control || e.modifiers.platform) {
      const speed = e.deltaMode === "lines" ? 0.15 : 0.008;
      zoomAround(g.z * Math.exp(-e.delta.y * speed), e.position.x, e.position.y, false);
      return;
    }
    const now = Date.now();
    if (now - lastWheelAt > 240) {
      wheelAccum = 0;
      edgeAccum = 0;
    }
    lastWheelAt = now;

    const { x: dx, y: dy } = e.delta;
    const overflowing = g.maxX > 0.5 || g.maxY > 0.5;
    if (overflowing) {
      const p = untracked(pan);
      const nx = clamp(p.x - dx, -g.maxX, g.maxX);
      const ny = clamp(p.y - dy, -g.maxY, g.maxY);
      batch(() => {
        animate.set(false);
        setPan({ x: nx, y: ny });
      });
      // At the bottom/top edge of a vertically overflowing page (e.g. Fit
      // Width), scrolling further turns the page.
      if (g.maxY > 0.5 && Math.abs(dy) > Math.abs(dx)) {
        const atBottom = ny <= -g.maxY + 0.5 && dy > 0;
        const atTop = ny >= g.maxY - 0.5 && dy < 0;
        if (atBottom || atTop) {
          edgeAccum += Math.abs(dy);
          if (edgeAccum >= EDGE_TURN_THRESHOLD) {
            edgeAccum = 0;
            turnByWheel(atBottom ? 1 : -1);
          }
        } else {
          edgeAccum = 0;
        }
      }
      return;
    }

    // At 1× Fit Page: horizontal trackpad swipe or vertical wheel notch turns pages.
    if (Math.abs(dx) > Math.abs(dy) * 1.2) {
      if (!untracked(preferences).swipePaging) return;
      wheelAccum += dx;
      if (Math.abs(wheelAccum) >= SWIPE_THRESHOLD) {
        const swipedLeft = wheelAccum < 0;
        wheelAccum = 0;
        const rtl = untracked(settings).direction === "rtl";
        const forward = rtl ? !swipedLeft : swipedLeft;
        turnByWheel(forward ? 1 : -1);
      }
      return;
    }
    if (e.deltaMode === "lines" && Math.abs(dy) > 0) {
      turnByWheel(dy > 0 ? 1 : -1);
    } else {
      wheelAccum += dy;
      if (Math.abs(wheelAccum) >= SWIPE_THRESHOLD * 2.5) {
        const forward = wheelAccum > 0;
        wheelAccum = 0;
        turnByWheel(forward ? 1 : -1);
      }
    }
  };

  const onPinch = (e: PinchEvent) => {
    props.onInteract();
    const g = untracked(geometry);
    zoomAround(g.z * (1 + e.delta), e.position.x, e.position.y, false);
  };

  const onPressDown = (e: PressEvent) => {
    props.onInteract();
    const p = untracked(pan);
    drag = { x: e.pagePosition.x, y: e.pagePosition.y, panX: p.x, panY: p.y, moved: false };
  };

  const onMouseMove = (e: MouseEvent) => {
    props.onInteract();
    pointer.set({ x: e.position.x, y: e.position.y });
    if (!drag || e.pressedButton !== "left") return;
    const dx = e.pagePosition.x - drag.x;
    const dy = e.pagePosition.y - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) > DRAG_SLOP) {
      drag.moved = true;
      dragging.set(true);
    }
    const g = untracked(geometry);
    if (drag.moved && (g.maxX > 0.5 || g.maxY > 0.5)) {
      animate.set(false);
      setPan(clampPan(drag.panX + dx, drag.panY + dy, g));
    }
  };

  const onPressUp = (e: PressEvent) => {
    if (!drag) return;
    const dx = e.pagePosition.x - drag.x;
    const dy = e.pagePosition.y - drag.y;
    const moved = drag.moved;
    drag = null;
    dragging.set(false);
    if (!moved) return;
    suppressClick = true;
    setTimeout(() => {
      suppressClick = false;
    }, 50);
    const g = untracked(geometry);
    if (g.maxX <= 0.5 && g.maxY <= 0.5 && Math.abs(dx) > 80 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      const rtl = untracked(settings).direction === "rtl";
      const forward = rtl ? dx > 0 : dx < 0;
      stepReading(forward ? 1 : -1);
    }
  };

  const onPress = (e: PressEvent) => {
    if (suppressClick) return;
    props.onInteract();
    const g = untracked(geometry);
    if (e.clickCount >= 2) {
      if (Math.abs(g.z - 1) > 0.05) {
        batch(() => {
          animate.set(true);
          setZoom(1);
        });
        const reset = clampPan(0, 0, {
          ...g,
          maxX: Math.max(0, (g.baseW - g.vw) / 2),
          maxY: Math.max(0, (g.baseH - g.vh) / 2),
        });
        setPan(reset);
      } else {
        zoomAround(2.5, e.position.x, e.position.y, true);
      }
      return;
    }
    if (g.vw <= 0) return;
    const ratio = e.position.x / g.vw;
    const rtl = untracked(settings).direction === "rtl";
    if (ratio < 0.25) {
      stepReading(rtl ? 1 : -1);
    } else if (ratio > 0.75) {
      stepReading(rtl ? -1 : 1);
    } else {
      toggleHud();
    }
  };

  const rowSize = () => {
    const g = geometry();
    return { width: Math.max(1, g.baseW), height: Math.max(1, g.baseH) };
  };

  const spreadPages = () => (
    <Each of={geometry().order} key={(index) => `${currentSpreadIndex()}:${index}`}>
      {(index, i) => (
        <View
          style={{
            width: Math.max(1, rowSize().height * (geometry().aspects[i()] ?? DEFAULT_ASPECT)),
            height: "100%",
          }}
        >
          <PageImage index={index()} rotation={settings().rotation} fade={false} class="size-full" />
        </View>
      )}
    </Each>
  );

  // Circular magnifier centered on the pointer: renders the same spread row
  // scaled by `loupeZoom` around the page point under the cursor.
  const loupe = () => {
    const pt = pointer();
    if (!isLoupeActive() || !pt || dragging()) return null;
    const g = geometry();
    if (g.vw <= 0 || g.vh <= 0) return null;
    const d = preferences().loupeDiameter;
    const m = preferences().loupeZoom;
    const p = pan();
    const lx = (pt.x - g.vw / 2 - p.x) / g.z;
    const ly = (pt.y - g.vh / 2 - p.y) / g.z;
    const scale = g.z * m;
    const left = clamp(pt.x - d / 2, 4, Math.max(4, g.vw - d - 4));
    const top = clamp(pt.y - d / 2, 4, Math.max(4, g.vh - d - 4));
    return { d, scale, lx, ly, left, top, w: rowSize().width, h: rowSize().height };
  };

  return (
    <View
      class="flex-1 items-center justify-center overflow-hidden bg-transparent"
      onLayout={(e) => viewport.set({ width: e.bounds.size.width, height: e.bounds.size.height })}
      onWheel={onWheel}
      onPinch={onPinch}
      onPressDown={onPressDown}
      onMouseMove={onMouseMove}
      onMouseLeave={() => pointer.set(null)}
      onPressUp={onPressUp}
      onPress={onPress}
      accessibilityLabel={`Page ${currentPage() + 1}`}
    >
      <View
        class="flex-row items-stretch justify-center"
        style={{
          width: rowSize().width,
          height: rowSize().height,
          transform: [{ translateX: pan().x }, { translateY: pan().y }, { scale: zoom() }],
          transitionProperty: animate() ? "transform" : "none",
          transitionDuration: motion.zoom,
          transitionTimingFunction: "ease-out",
        }}
      >
        {spreadPages()}
      </View>

      <If when={loupe()}>
        {(l) => (
          <View
            testID="reader-loupe"
            style={{
              position: "absolute",
              left: l().left,
              top: l().top,
              width: l().d,
              height: l().d,
              borderRadius: l().d / 2,
              pointerEvents: "none",
            }}
            class="overflow-hidden border-2 border-reader-hud-border bg-reader-canvas shadow-lg"
          >
            <View
              class="flex-row items-stretch justify-center"
              style={{
                position: "absolute",
                left: l().d / 2 - l().w / 2,
                top: l().d / 2 - l().h / 2,
                width: l().w,
                height: l().h,
                transform: [
                  { translateX: -l().lx * l().scale },
                  { translateY: -l().ly * l().scale },
                  { scale: l().scale },
                ],
              }}
            >
              {spreadPages()}
            </View>
          </View>
        )}
      </If>
    </View>
  );
}
