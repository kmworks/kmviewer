import { batch, computed, pixelRatio, signal, untracked, View } from "nsh";
import type { MouseEvent, PinchEvent, PressEvent, WheelEvent } from "nsh";
import { MAX_ZOOM, MIN_ZOOM, useReader } from "../reader";
import { preferences } from "../store";
import { rotatedAspect, rotatedSize, visualOrder } from "../spread";
import { normalizeRect } from "../text";
import { motion } from "../ui/tokens";
import { PageImage } from "./PageImage";
import { PageTextLayer } from "./PageTextLayer";

const DEFAULT_ASPECT = 2 / 3;
const DRAG_SLOP = 5;
const SWIPE_THRESHOLD = 60;
const EDGE_TURN_THRESHOLD = 90;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Single and double page viewport with fit modes, pinch/wheel zoom around the
 * pointer, drag panning, double-click zoom and direction-aware click zones.
 * Only a center click toggles the HUD; turning, panning and zooming leave it be. */
export function PagedViewport(props: { onToggleHud: () => void }) {
  const r = useReader();
  const viewport = signal({ width: 0, height: 0 });
  const rawPan = signal({ x: 0, y: 0 });
  const panOwner = signal("");
  const animate = signal(false);
  const pointer = signal<{ x: number; y: number } | null>(null);
  const dragging = signal(false);
  const overText = signal(false);

  let drag: { x: number; y: number; panX: number; panY: number; moved: boolean } | null = null;
  let textDrag: { page: number; nx: number; ny: number; moved: boolean } | null = null;
  let suppressClick = false;
  let linkActivated = false;

  const reportEpubSheet = (width: number, height: number) => {
    if (!r.isEpub() || width <= 0 || height <= 0) return;
    const double = untracked(r.settings).layout === "double";
    r.scheduleEpubRetypeset({ width: double ? width / 2 : width, height });
  };
  let wheelAccum = 0;
  let edgeAccum = 0;
  let lastWheelAt = 0;
  let lastTurnAt = 0;

  const geometry = () => {
    const { width: vw, height: vh } = viewport();
    const spread = r.currentSpread();
    const s = r.settings();
    const sizes = r.pageSizes();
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
    const z = r.zoom();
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

  const ownerKey = () => `${r.currentSpreadIndex()}:${r.settings().fit}:${r.settings().rotation}`;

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
      r.setZoom(z2);
      setPan(nextPan);
    });
  };

  const turnByWheel = (delta: 1 | -1) => {
    const now = Date.now();
    if (now - lastTurnAt < 220) return;
    lastTurnAt = now;
    r.stepReading(delta);
  };

  const onWheel = (e: WheelEvent) => {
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
        const rtl = untracked(r.settings).direction === "rtl";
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
    const g = untracked(geometry);
    zoomAround(g.z * (1 + e.delta), e.position.x, e.position.y, false);
  };

  /** Maps a viewport point to normalized coordinates of `target` page (or the
   * page under the point when `target` is omitted). */
  const pagePointAt = (
    px: number,
    py: number,
    target?: number,
  ): { page: number; nx: number; ny: number } | null => {
    const g = untracked(geometry);
    if (g.vw <= 0 || g.vh <= 0 || g.baseW <= 0 || g.baseH <= 0) return null;
    const p = untracked(pan);
    const lx = (px - g.vw / 2 - p.x) / g.z + g.baseW / 2;
    const ly = (py - g.vh / 2 - p.y) / g.z + g.baseH / 2;
    let x = 0;
    for (let i = 0; i < g.order.length; i++) {
      const w = g.baseH * (g.aspects[i] ?? DEFAULT_ASPECT);
      if (g.order[i] === target || (target === undefined && lx >= x && lx <= x + w)) {
        return { page: g.order[i], nx: (lx - x) / w, ny: ly / g.baseH };
      }
      x += w;
    }
    return null;
  };

  const onPressDown = (e: PressEvent) => {
    linkActivated = false;
    if (r.isEpub() && e.clickCount <= 1) {
      const hit = pagePointAt(e.position.x, e.position.y);
      const link = hit ? r.epubLinkAt(hit.page, hit.nx, hit.ny) : null;
      if (link) {
        linkActivated = true;
        r.activateEpubLink(link);
        return;
      }
    }
    if (r.ocrEnabled() && e.clickCount <= 1) {
      const hit = pagePointAt(e.position.x, e.position.y);
      const rot = untracked(r.settings).rotation;
      const block = hit ? r.blockAtPoint(hit.page, rot, hit.nx, hit.ny) : null;
      if (hit && block !== null) {
        textDrag = { page: hit.page, nx: hit.nx, ny: hit.ny, moved: false };
        r.setTextDragging(true);
        r.selectBlock(hit.page, block);
        return;
      }
    }
    const p = untracked(pan);
    drag = { x: e.pagePosition.x, y: e.pagePosition.y, panX: p.x, panY: p.y, moved: false };
  };

  const onMouseMove = (e: MouseEvent) => {
    pointer.set({ x: e.position.x, y: e.position.y });
    if (textDrag) {
      const hit = pagePointAt(e.position.x, e.position.y, textDrag.page);
      if (!hit) return;
      if (!textDrag.moved && Math.hypot(hit.nx - textDrag.nx, hit.ny - textDrag.ny) > 0.006) {
        textDrag.moved = true;
      }
      if (textDrag.moved) {
        const rect = normalizeRect(textDrag.nx, textDrag.ny, hit.nx, hit.ny);
        r.setTextMarquee({ page: textDrag.page, rect });
        r.selectBlocksInRect(textDrag.page, untracked(r.settings).rotation, rect);
      }
      return;
    }
    if (!drag && r.ocrEnabled()) {
      const hit = pagePointAt(e.position.x, e.position.y);
      const next = hit !== null && r.blockAtPoint(hit.page, untracked(r.settings).rotation, hit.nx, hit.ny) !== null;
      if (next !== untracked(overText)) overText.set(next);
    }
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
    if (textDrag) {
      textDrag = null;
      r.setTextMarquee(null);
      suppressClick = true;
      setTimeout(() => {
        suppressClick = false;
        r.setTextDragging(false);
      }, 50);
      return;
    }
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
      const rtl = untracked(r.settings).direction === "rtl";
      const forward = rtl ? dx > 0 : dx < 0;
      r.stepReading(forward ? 1 : -1);
    }
  };

  const onPress = (e: PressEvent) => {
    if (linkActivated) {
      linkActivated = false;
      return;
    }
    if (suppressClick) return;
    if (untracked(r.textSelection) && e.clickCount <= 1) {
      r.clearTextSelection();
      return;
    }
    const g = untracked(geometry);
    if (e.clickCount >= 2) {
      if (Math.abs(g.z - 1) > 0.05) {
        batch(() => {
          animate.set(true);
          r.setZoom(1);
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
    const rtl = untracked(r.settings).direction === "rtl";
    if (ratio < 0.25) {
      r.stepReading(rtl ? 1 : -1);
    } else if (ratio > 0.75) {
      r.stepReading(rtl ? -1 : 1);
    } else {
      props.onToggleHud();
    }
  };

  const rowSize = () => {
    const g = geometry();
    return { width: Math.max(1, g.baseW), height: Math.max(1, g.baseH) };
  };

  const spreadPages = (withText: boolean) => (
    <Each of={geometry().order} key={(index) => `${r.currentSpreadIndex()}:${index}`}>
      {(index, i) => (
        <View
          style={{
            width: Math.max(1, rowSize().height * (geometry().aspects[i()] ?? DEFAULT_ASPECT)),
            height: "100%",
          }}
        >
          <PageImage index={index()} rotation={r.settings().rotation} fade={false} interactive={true} class="size-full" />
          {withText ? <PageTextLayer index={index()} rotation={r.settings().rotation} /> : null}
        </View>
      )}
    </Each>
  );

  // Circular magnifier centered on the pointer: renders the same spread row
  // scaled by `loupeZoom` around the page point under the cursor.
  const loupe = () => {
    const pt = pointer();
    if (!r.isLoupeActive() || !pt || dragging()) return null;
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
      style={{ cursor: overText() && !dragging() ? "text" : undefined }}
      onLayout={(e) => {
        const { width, height } = e.bounds.size;
        viewport.set({ width, height });
        reportEpubSheet(width, height);
      }}
      onWheel={onWheel}
      onPinch={onPinch}
      onPressDown={onPressDown}
      onMouseMove={onMouseMove}
      onMouseLeave={() => pointer.set(null)}
      onPressUp={onPressUp}
      onPress={onPress}
      accessibilityLabel={`Page ${r.currentPage() + 1}`}
    >
      {/* Wait for layout so images never decode into a 1×1 placeholder box. */}
      <If when={viewport().width > 0 && viewport().height > 0}>
        <View
          class="flex-row items-stretch justify-center"
          style={{
            width: rowSize().width,
            height: rowSize().height,
            transform: [{ translateX: pan().x }, { translateY: pan().y }, { scale: r.zoom() }],
            transitionProperty: animate() ? "transform" : "none",
            transitionDuration: motion.zoom,
            transitionTimingFunction: "ease-out",
          }}
        >
          {spreadPages(true)}
        </View>
      </If>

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
              {spreadPages(false)}
            </View>
          </View>
        )}
      </If>
    </View>
  );
}
