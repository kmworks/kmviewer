import { batch, cleanup, computed, createAnimatedValue, effect, pixelRatio, signal, untracked, View } from "nsh";
import type { MouseEvent, PanEvent, PinchEvent, PressEvent, ViewStyle, WheelEvent } from "nsh";
import type { EpubLink, PageTransitionStyle, ReadingDirection } from "kmviewer-native";
import { DOUBLE_CLICK_ZOOM, MAX_ZOOM, MIN_ZOOM, useReader } from "../reader";
import { preferences } from "../store";
import { rotatedAspect, rotatedSize, type Spread, visualOrder } from "../spread";
import { type NormRect, normalizeRect, type TextPosition } from "../text";
import { deckSlotRole, deckSlotSpread, fullDragRatio, nextCenterSlot, panSlotSpecs, transitionFrame } from "../transition";
import { motion } from "../ui/tokens";
import { PageBadge } from "./PageBadge";
import { PageImage } from "./PageImage";
import { PageTextLayer } from "./PageTextLayer";
import { readerCanvasClass } from "./ReaderBackdrop";

const DEFAULT_ASPECT = 2 / 3;
const DRAG_SLOP = 5;
const SWIPE_THRESHOLD = 60;
const EDGE_TURN_THRESHOLD = 90;
const COMMIT_DISTANCE_RATIO = 0.18;
const COMMIT_VELOCITY = 500;

interface ActiveTransition {
  from: number;
  to: number;
  delta: 1 | -1;
  progress: number;
  animated: boolean;
  duration: number;
  style: PageTransitionStyle;
  direction: ReadingDirection;
  epoch: number;
  /** False while a cancelled drag settles back; finishing then keeps `centerSlot`. */
  committed: boolean;
}

interface DragSession {
  x0: number;
  y0: number;
  panX: number;
  panY: number;
  moved: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function isBlend(style: PageTransitionStyle): boolean {
  return style === "fade" || style === "refresh";
}

function tapDuration(style: PageTransitionStyle): number {
  return isBlend(style) ? motion.pageBlend : motion.pageTurn;
}

/** Single, Auto and Double page viewport with a 3-slot pre-mounted page deck
 * (Cover / Scroll / Refresh / Fade / None transitions), interactive drag turns,
 * desktop-standard pinch / modifier-wheel / double-click zoom around the
 * pointer, grab-to-pan when zoomed, and direction-aware edge click paging. */
export function PagedViewport() {
  const r = useReader();
  const viewport = signal({ width: 0, height: 0 });
  const rawPan = signal({ x: 0, y: 0 });
  const panOwner = signal("");
  const animate = signal(false);
  const pointer = signal<{ x: number; y: number } | null>(null);
  const dragging = signal<"pan" | "turn" | null>(null);
  const overText = signal(false);
  const transition = signal<ActiveTransition | null>(null);
  const panning = signal(false);
  // Physical slot (0–2) holding the front spread. Rotating it when a turn
  // commits promotes the already-drawn incoming slot in place instead of
  // shifting every slot to a new spread, which would remount its page view.
  const centerSlot = signal(0);
  // Driven on the UI thread by NSH's horizontal pan gesture (`pan={{ x }}`).
  const turnDragX = createAnimatedValue(0);

  let drag: DragSession | null = null;
  let textDrag: { page: number; nx: number; ny: number; moved: boolean; anchor: TextPosition | null } | null = null;
  const overLink = signal(false);
  let hoverLink: EpubLink | null = null;
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;

  const clearLinkHover = () => {
    if (hoverTimer) clearTimeout(hoverTimer);
    hoverTimer = null;
    hoverLink = null;
    if (untracked(r.linkPreview) !== null) r.showLinkPreview(null);
  };

  /** After a short rest on an internal link, preview where it goes. */
  const updateLinkHover = (link: EpubLink | null, x: number, y: number) => {
    if (link === hoverLink) return;
    clearLinkHover();
    hoverLink = link;
    if (!link || link.kind !== "page" || link.targetPage < 0) return;
    const target = link.targetPage;
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      r.showLinkPreview({ targetPage: target, x, y });
    }, 400);
  };

  cleanup(clearLinkHover);
  let suppressClick = false;
  let linkActivated = false;
  let gestureCommitting = false;
  let transitionTimer: ReturnType<typeof setTimeout> | null = null;
  let frameTimer: ReturnType<typeof setTimeout> | null = null;
  let wheelAccum = 0;
  let edgeAccum = 0;
  let lastWheelAt = 0;
  let lastTurnAt = 0;

  const clearTimers = () => {
    if (transitionTimer) clearTimeout(transitionTimer);
    if (frameTimer) clearTimeout(frameTimer);
    transitionTimer = null;
    frameTimer = null;
  };

  const liveTransition = () => {
    const t = transition();
    return t && t.epoch === r.reloadEpoch() ? t : null;
  };
  const frontIndex = () => liveTransition()?.from ?? r.currentSpreadIndex();
  const spreads = () => r.spreads();
  const spreadAt = (i: number): Spread | undefined => spreads()[i];

  const geometryFor = (spreadIdx: number) => {
    const { width: vw, height: vh } = viewport();
    const spread = spreadAt(spreadIdx);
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
        const naturalH = Math.max(...order.map((i) => rotatedSize(sizes[i], s.rotation).height), 0);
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

  const geometry = () => geometryFor(frontIndex());

  const clampPan = (x: number, y: number, g = untracked(geometry)) => ({
    x: clamp(x, -g.maxX, g.maxX),
    y: clamp(y, -g.maxY, g.maxY),
  });

  const ownerKey = () => `${frontIndex()}:${r.settings().fit}:${r.settings().rotation}`;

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

  const finishTransition = () => {
    clearTimers();
    const cur = untracked(liveTransition);
    batch(() => {
      if (cur?.committed) centerSlot.update((s) => nextCenterSlot(s, cur.delta));
      transition.set(null);
      panning.set(false);
    });
    turnDragX.set(0);
  };

  const runTransitionTo = (targetProgress: 0 | 1, duration: number, onDone: () => void) => {
    clearTimers();
    if (duration <= 0) {
      const cur = untracked(transition);
      if (cur) transition.set({ ...cur, progress: targetProgress, animated: false, duration: 0 });
      onDone();
      return;
    }
    frameTimer = setTimeout(() => {
      frameTimer = null;
      const cur = untracked(transition);
      if (!cur) return;
      transition.set({ ...cur, progress: targetProgress, animated: true, duration });
      transitionTimer = setTimeout(() => {
        transitionTimer = null;
        onDone();
      }, duration + 24);
    }, 16);
  };

  const startProgrammaticTurn = (from: number, to: number) => {
    if (gestureCommitting) return;
    clearTimers();
    const prefs = untracked(preferences);
    const style = prefs.pageTransition;
    const list = untracked(spreads);
    if (Math.abs(to - from) !== 1 || !list[from] || !list[to]) {
      finishTransition();
      return;
    }
    const delta: 1 | -1 = to > from ? 1 : -1;
    // Land an interrupted committed turn first so the slot already showing
    // `from` remains the outgoing slot.
    const prev = untracked(liveTransition);
    const settled = prev?.committed ? nextCenterSlot(untracked(centerSlot), prev.delta) : untracked(centerSlot);
    if (!prefs.animatePageTurns || style === "none") {
      batch(() => {
        centerSlot.set(nextCenterSlot(settled, delta));
        transition.set(null);
        panning.set(false);
      });
      turnDragX.set(0);
      return;
    }
    batch(() => {
      centerSlot.set(settled);
      transition.set({
        from,
        to,
        delta,
        progress: 0,
        animated: false,
        duration: 0,
        style,
        direction: untracked(r.settings).direction,
        epoch: untracked(r.reloadEpoch),
        committed: true,
      });
    });
    runTransitionTo(1, tapDuration(style), finishTransition);
  };

  effect(() => {
    const stop = r.onNavigate(({ from, to }) => startProgrammaticTurn(from, to));
    cleanup(() => {
      stop();
      clearTimers();
    });
  });

  const zoomAround = (nextZoom: number, px: number, py: number, animatedZoom: boolean) => {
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
        : clampPan(cx - (cx - p.x) * ratio, cy - (cy - p.y) * ratio, { ...g, maxX: nextMaxX, maxY: nextMaxY });
    batch(() => {
      animate.set(animatedZoom);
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
    // Desktop convention: Ctrl (or ⌘) + wheel / trackpad scroll zooms at pointer.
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
      // At the bottom/top edge of a vertically overflowing page (Fit Width or
      // zoomed), scrolling further turns the page.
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

    // At 1× Fit Page: horizontal two-finger swipe or vertical wheel turns pages.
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
  const pagePointAt = (px: number, py: number, target?: number): { page: number; nx: number; ny: number } | null => {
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

  /** Visible portion of `page` in normalized page space (padded slightly so
   * PDF tiles just off-screen are ready while panning). `null` at 1× zoom,
   * where the whole page is visible. */
  const visibleRectFor = (page: number): NormRect | null => {
    const g = geometry();
    if (g.vw <= 0 || g.vh <= 0 || g.baseW <= 0 || g.baseH <= 0 || g.z <= 1.01) return null;
    const p = pan();
    const lx0 = (0 - g.vw / 2 - p.x) / g.z + g.baseW / 2;
    const lx1 = (g.vw - g.vw / 2 - p.x) / g.z + g.baseW / 2;
    const ly0 = (0 - g.vh / 2 - p.y) / g.z + g.baseH / 2;
    const ly1 = (g.vh - g.vh / 2 - p.y) / g.z + g.baseH / 2;
    let x = 0;
    for (let i = 0; i < g.order.length; i++) {
      const w = g.baseH * (g.aspects[i] ?? DEFAULT_ASPECT);
      if (g.order[i] === page) {
        const nx0 = Math.max(0, (lx0 - x) / w);
        const nx1 = Math.min(1, (lx1 - x) / w);
        const ny0 = Math.max(0, ly0 / g.baseH);
        const ny1 = Math.min(1, ly1 / g.baseH);
        if (nx1 <= nx0 || ny1 <= ny0) return { x: 0, y: 0, width: 0, height: 0 };
        const padX = (nx1 - nx0) * 0.15;
        const padY = (ny1 - ny0) * 0.15;
        return normalizeRect(nx0 - padX, ny0 - padY, nx1 + padX, ny1 + padY);
      }
      x += w;
    }
    return null;
  };

  // Never arm the native horizontal page-turn pan while the pointer rests on
  // selectable text: it would claim the drag past its 8pt slop and cancel the
  // mouse stream mid-selection. Dragging from the margins still turns pages.
  const canPanTurn = () => {
    const g = geometry();
    return (
      g.vw > 0 &&
      !liveTransition() &&
      g.z <= 1.01 &&
      g.maxX <= 0.5 &&
      g.maxY <= 0.5 &&
      !r.isTextDragging() &&
      !overText() &&
      spreads().length > 1
    );
  };

  const onPanStart = () => {
    if (!untracked(canPanTurn)) return;
    clearTimers();
    turnDragX.set(0);
    panning.set(true);
  };

  const onPanEnd = (e: PanEvent) => {
    if (!untracked(panning)) return;
    const dx = e.translation.x;
    const vx = e.velocity.x;
    const idx = untracked(frontIndex);
    const list = untracked(spreads);
    const rtl = untracked(r.settings).direction === "rtl";
    const prefs = untracked(preferences);
    const style = prefs.pageTransition === "none" ? "cover" : prefs.pageTransition;
    const delta: 1 | -1 = (dx < 0) !== rtl ? 1 : -1;
    const target = idx + delta;
    const hasTarget = Math.abs(dx) > 4 && list[target] !== undefined;
    const g = untracked(geometry);
    const sameDir = Math.sign(vx) === Math.sign(dx);
    const commit =
      !e.cancelled &&
      hasTarget &&
      (Math.abs(dx) > g.vw * COMMIT_DISTANCE_RATIO || (sameDir && Math.abs(vx) > COMMIT_VELOCITY && Math.abs(dx) > 12));

    if (!hasTarget) {
      finishTransition();
      return;
    }
    const progress = clamp(Math.abs(dx) / Math.max(0.2, g.vw * fullDragRatio(style)), 0, 1);
    const remaining = commit ? 1 - progress : progress;
    const duration = clamp(Math.round(motion.pageGesture * (0.4 + remaining * 0.6)), 90, motion.pageGesture);
    // Hand off from the UI-thread drag value to the CSS settle transition in
    // one commit so there is no frame jump at release.
    batch(() => {
      transition.set({
        from: idx,
        to: target,
        delta,
        progress,
        animated: false,
        duration: 0,
        style,
        direction: untracked(r.settings).direction,
        epoch: untracked(r.reloadEpoch),
        committed: commit,
      });
      panning.set(false);
    });
    turnDragX.set(0);
    if (commit) {
      gestureCommitting = true;
      try {
        r.goToSpread(target, delta);
      } finally {
        gestureCommitting = false;
      }
      runTransitionTo(1, duration, finishTransition);
    } else {
      runTransitionTo(0, duration, finishTransition);
    }
  };

  const onPressDown = (e: PressEvent) => {
    linkActivated = false;
    const rot = untracked(r.settings).rotation;
    clearLinkHover();
    if (r.isGpuBook() && e.clickCount <= 1) {
      const hit = pagePointAt(e.position.x, e.position.y);
      const link = hit ? r.epubLinkAt(hit.page, hit.nx, hit.ny) : null;
      if (link) {
        linkActivated = true;
        r.activateEpubLink(link, { x: e.pagePosition.x, y: e.pagePosition.y });
        return;
      }
    }
    // Clicking an EPUB illustration opens it full size.
    if (r.isEpub() && e.clickCount <= 1 && untracked(r.zoom) <= 1.05) {
      const hit = pagePointAt(e.position.x, e.position.y);
      const onText = hit !== null && r.blockAtPoint(hit.page, untracked(r.settings).rotation, hit.nx, hit.ny) !== null;
      if (hit && !onText) {
        void r.openEpubPictureAt(hit.page, hit.nx, hit.ny).then((opened) => {
          if (!opened) return;
          linkActivated = true;
        });
      }
    }
    // Browser-like gestures on real text: double-click selects the word,
    // triple-click the paragraph; both suppress double-click zoom.
    if (r.ocrEnabled() && e.clickCount >= 2) {
      const hit = pagePointAt(e.position.x, e.position.y);
      const picked =
        hit !== null &&
        (e.clickCount >= 3
          ? r.selectParagraphAt(hit.page, rot, hit.nx, hit.ny)
          : r.selectWordAt(hit.page, rot, hit.nx, hit.ny));
      if (picked) {
        suppressClick = true;
        setTimeout(() => {
          suppressClick = false;
        }, 50);
        return;
      }
    }
    if (r.ocrEnabled() && e.clickCount <= 1) {
      const hit = pagePointAt(e.position.x, e.position.y);
      const block = hit ? r.blockAtPoint(hit.page, rot, hit.nx, hit.ny) : null;
      if (hit && block !== null) {
        const anchor = r.caretAtPoint(hit.page, rot, hit.nx, hit.ny);
        textDrag = { page: hit.page, nx: hit.nx, ny: hit.ny, moved: false, anchor };
        r.setTextDragging(true);
        if (!anchor) r.selectBlock(hit.page, block);
        return;
      }
    }
    const p = untracked(pan);
    drag = {
      x0: e.pagePosition.x,
      y0: e.pagePosition.y,
      panX: p.x,
      panY: p.y,
      moved: false,
    };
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
        const rot = untracked(r.settings).rotation;
        const focus = textDrag.anchor ? r.caretAtPoint(textDrag.page, rot, hit.nx, hit.ny, true) : null;
        if (textDrag.anchor && focus) {
          r.setTextMarquee(null);
          r.selectTextRange(textDrag.page, textDrag.anchor, focus);
        } else {
          const rect = normalizeRect(textDrag.nx, textDrag.ny, hit.nx, hit.ny);
          r.setTextMarquee({ page: textDrag.page, rect });
          r.selectBlocksInRect(textDrag.page, rot, rect);
        }
      }
      return;
    }
    if (!drag && r.ocrEnabled()) {
      const hit = pagePointAt(e.position.x, e.position.y);
      const next = hit !== null && r.blockAtPoint(hit.page, untracked(r.settings).rotation, hit.nx, hit.ny) !== null;
      if (next !== untracked(overText)) overText.set(next);
    }
    if (!drag && r.isGpuBook()) {
      const hit = pagePointAt(e.position.x, e.position.y);
      const link = hit ? r.epubLinkAt(hit.page, hit.nx, hit.ny) : null;
      if ((link !== null) !== untracked(overLink)) overLink.set(link !== null);
      updateLinkHover(link, e.pagePosition.x, e.pagePosition.y);
    }
    if (!drag || e.pressedButton !== "left") return;
    const dx = e.pagePosition.x - drag.x0;
    const dy = e.pagePosition.y - drag.y0;
    const g = untracked(geometry);
    if (!drag.moved) {
      if (Math.hypot(dx, dy) <= DRAG_SLOP) return;
      drag.moved = true;
      if (g.maxX > 0.5 || g.maxY > 0.5) dragging.set("pan");
    }
    if (g.maxX > 0.5 || g.maxY > 0.5) {
      animate.set(false);
      setPan(clampPan(drag.panX + dx, drag.panY + dy, g));
    }
  };

  const onPressUp = () => {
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
    const moved = drag.moved;
    drag = null;
    dragging.set(null);
    if (!moved) return;
    suppressClick = true;
    setTimeout(() => {
      suppressClick = false;
    }, 50);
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
    const prefs = untracked(preferences);
    // Desktop double-click toggles between Fit and 2× zoom centered on the pointer.
    if (e.clickCount >= 2) {
      if (!prefs.doubleClickZoom) return;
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
        zoomAround(DOUBLE_CLICK_ZOOM, e.position.x, e.position.y, true);
      }
      return;
    }
    if (g.vw <= 0) return;
    // While zoomed in, a click should not unexpectedly flip pages. Controls are
    // revealed by hovering the window edges, never by clicking the page.
    if (!prefs.edgeClickPaging || g.z > 1.05) return;
    const ratio = e.position.x / g.vw;
    const rtl = untracked(r.settings).direction === "rtl";
    if (ratio < 0.25) {
      r.stepReading(rtl ? 1 : -1);
    } else if (ratio > 0.75) {
      r.stepReading(rtl ? -1 : 1);
    }
  };

  const rowSize = (g: ReturnType<typeof geometry>) => ({
    width: Math.max(1, g.baseW),
    height: Math.max(1, g.baseH),
  });

  const multiply = () => !r.isEpub() && preferences().backgroundStyle === "sepia";
  const showShadow = () => preferences().showPageShadow && !r.isEpub();

  /** One spread's page row. A component (not a render helper) so deck slots
   * and the loupe update its props in place instead of remounting images. */
  const SpreadRow = (rowProps: {
    spreadIdx: number;
    zoomed: boolean;
    elevated: boolean;
    withText: boolean;
    withBadge: boolean;
  }) => (
    <View
      class="flex-row items-stretch justify-center"
      testID={rowProps.zoomed ? "reader-spread" : undefined}
      style={{
        width: rowSize(geometryFor(rowProps.spreadIdx)).width,
        height: rowSize(geometryFor(rowProps.spreadIdx)).height,
        transform: [
          { translateX: rowProps.zoomed ? pan().x : 0 },
          { translateY: rowProps.zoomed ? pan().y : 0 },
          { scale: rowProps.zoomed ? r.zoom() : 1 },
        ],
        transitionProperty: rowProps.zoomed && animate() ? "transform" : "none",
        transitionDuration: motion.zoom,
        transitionTimingFunction: "ease-out",
      }}
    >
      <Each of={geometryFor(rowProps.spreadIdx).order} key={(index) => `${rowProps.spreadIdx}:${index}`}>
        {(index, i) => (
          <View
            style={{
              position: "relative",
              width: Math.max(
                1,
                rowSize(geometryFor(rowProps.spreadIdx)).height *
                  (geometryFor(rowProps.spreadIdx).aspects[i()] ?? DEFAULT_ASPECT),
              ),
              height: "100%",
            }}
            class={rowProps.elevated && showShadow() ? "shadow-2xl" : showShadow() ? "shadow-md" : ""}
          >
            <PageImage
              index={index()}
              rotation={r.settings().rotation}
              fade={false}
              interactive={rowProps.zoomed}
              multiply={multiply()}
              displayHeight={rowSize(geometryFor(rowProps.spreadIdx)).height}
              zoom={rowProps.zoomed ? r.zoom() : 1}
              visibleRect={rowProps.zoomed ? visibleRectFor(index()) : null}
              class="size-full"
            />
            {rowProps.withText ? <PageTextLayer index={index()} rotation={r.settings().rotation} /> : null}
            {rowProps.withBadge && preferences().showPageNumber && !r.isEpub() ? (
              <PageBadge
                page={index() + 1}
                side={
                  geometryFor(rowProps.spreadIdx).order.length > 1
                    ? i() === 0
                      ? "left"
                      : "right"
                    : r.settings().direction === "rtl"
                      ? "left"
                      : "right"
                }
                testID={rowProps.zoomed && i() === 0 ? "reader-page-indicator" : undefined}
              />
            ) : null}
          </View>
        )}
      </Each>
    </View>
  );

  /** One persistent physical slot of the 3-page deck. Slots must stay the same
   * native views across turns: NSH's transition engine animates style changes on
   * an existing view, and rotating `centerSlot` keeps the incoming page mounted. */
  const DeckSlot = (slotProps: { slot: 0 | 1 | 2 }) => {
    const slot = slotProps.slot;

    const deck = () => {
      const t = liveTransition();
      const isPanning = panning();
      const center = centerSlot();
      const role = deckSlotRole(slot, center);
      const idx = frontIndex();
      const list = spreads();
      const spreadIdx = deckSlotSpread(slot, center, r.currentSpreadIndex(), t);
      const { width: vw, height: vh } = viewport();
      const extent = Math.max(1, vw);
      const band = Math.max(extent * 0.16, 48);
      const prefs = preferences();
      return {
        t,
        isPanning,
        role,
        idx,
        list,
        spreadIdx,
        exists: list[spreadIdx] !== undefined,
        vh,
        extent,
        band,
        bandPercent: clamp((band / extent) * 100, 4, 40),
        prefs,
        panStyle: (prefs.pageTransition === "none" ? "cover" : prefs.pageTransition) as PageTransitionStyle,
      };
    };

    // UI-thread drag bindings, built once when a drag starts (deck signals hold still mid-drag).
    const drag = computed(() => {
      const d = deck();
      if (!d.isPanning || d.t) return null;
      const spec = panSlotSpecs(
        d.panStyle,
        r.settings().direction,
        d.extent,
        d.band,
        d.idx > 0,
        d.idx < d.list.length - 1,
      )[d.role];
      return {
        spec,
        x: turnDragX.interpolate({ inputRange: [-spec.range, 0, spec.range], outputRange: spec.x, extrapolate: "clamp" }),
        opacity: turnDragX.interpolate({
          inputRange: [-spec.range, 0, spec.range],
          outputRange: spec.opacity,
          extrapolate: "clamp",
        }),
      };
    });

    const pose = () => {
      const d = deck();
      const t = d.t;
      const isIncoming = t !== null && ((t.delta === 1 && d.role === "next") || (t.delta === -1 && d.role === "prev"));
      const isOutgoing = t !== null && d.role === "front";
      const frame = t ? transitionFrame(t.style, t.delta, t.direction, t.progress, d.extent, d.bandPercent) : null;
      let x = 0;
      let opacity = 0;
      let zIndex = 0;
      let elevated = false;
      let mask: string | undefined;
      let active = false;
      if (frame && isOutgoing) {
        x = frame.fromX;
        opacity = frame.fromOpacity;
        zIndex = frame.fromZ;
        elevated = frame.fromElevated;
        active = true;
      } else if (frame && isIncoming) {
        x = frame.toX;
        opacity = frame.toOpacity;
        zIndex = frame.toZ;
        elevated = frame.toElevated;
        mask = frame.toMask;
      } else if (d.role === "front" && !t) {
        opacity = 1;
        zIndex = 1;
        active = true;
      }
      const animating = t !== null && t.animated && (isIncoming || isOutgoing);
      return { t, x, opacity, zIndex, elevated, mask, active, animating };
    };

    const slotClass = () => {
      const d = deck();
      const dr = drag();
      const p = pose();
      const opaque = dr
        ? (dr.spec.elevated || d.panStyle === "scroll" || d.panStyle === "cover") && d.role === "front" && !r.isEpub()
        : p.elevated && p.t?.style === "cover" && !r.isEpub();
      return `items-center justify-center overflow-hidden ${opaque ? readerCanvasClass(d.prefs.backgroundStyle) : "bg-transparent"}`;
    };

    const slotStyle = (): ViewStyle => {
      const d = deck();
      const dr = drag();
      if (dr) {
        return {
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: dr.spec.zIndex,
          opacity: d.exists ? dr.opacity : 0,
          pointerEvents: "none",
          transform: [{ translateX: dr.x }],
          transitionProperty: "none",
        };
      }
      const p = pose();
      const active = p.animating ? p.t : null;
      return {
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: p.zIndex,
        opacity: d.exists ? p.opacity : 0,
        pointerEvents: p.active ? "auto" : "none",
        transform: [{ translateX: p.x }],
        maskImage: p.mask,
        transitionProperty: active
          ? active.style === "refresh"
            ? "mask-image"
            : active.style === "fade"
              ? "opacity"
              : "transform"
          : "none",
        transitionDuration: active ? active.duration : 0,
        transitionTimingFunction: active && isBlend(active.style) ? "ease-in-out" : "ease-out",
      };
    };

    // Refresh drags reveal a neighbor through a masked wrapper pinned to one
    // edge. Keeping both wrappers mounted and only restyling them avoids
    // remounting the neighbor's page when the drag hands off to the settle.
    const refreshWrap = () => drag()?.spec.refresh ?? null;

    const outerWrapStyle = (): ViewStyle => {
      const rw = refreshWrap();
      if (!rw) return { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 };
      return {
        position: "absolute",
        top: 0,
        bottom: 0,
        ...(rw.anchor === "right" ? { right: 0 } : { left: 0 }),
        width: rw.width,
        maskImage: rw.mask,
      };
    };

    const innerWrapStyle = (): ViewStyle => {
      const rw = refreshWrap();
      if (!rw) return { width: "100%", height: "100%" };
      return {
        position: "absolute",
        top: 0,
        bottom: 0,
        ...(rw.anchor === "right" ? { right: 0 } : { left: 0 }),
        width: deck().extent,
      };
    };

    return (
      <View
        testID={`deck-slot-${deck().role}`}
        accessibilityElementsHidden={drag() ? deck().role !== "front" : !pose().active}
        class={slotClass()}
        style={slotStyle()}
      >
        <If when={deck().exists && deck().vh > 0}>
          <View style={outerWrapStyle()} class="overflow-hidden">
            <View class="items-center justify-center" style={innerWrapStyle()}>
              <SpreadRow
                spreadIdx={deck().spreadIdx}
                zoomed={deck().role === "front" && !deck().t && !drag()}
                elevated={drag() ? drag()!.spec.elevated : pose().elevated}
                withText={deck().role === "front"}
                withBadge={true}
              />
            </View>
          </View>
        </If>
      </View>
    );
  };

  // Circular magnifier centered on the pointer: renders the same spread row
  // scaled by `loupeZoom` around the page point under the cursor.
  const loupe = () => {
    const pt = pointer();
    if (!r.isLoupeActive() || !pt || dragging() || panning() || liveTransition()) return null;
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
    const size = rowSize(g);
    return { d, scale, lx, ly, left, top, w: size.width, h: size.height, idx: frontIndex() };
  };

  const cursor = () => {
    const d = dragging();
    if (d === "pan") return "grabbing" as const;
    if (overLink() && !d) return "pointer" as const;
    if (overText() && !d) return "text" as const;
    const g = geometry();
    if (!d && (g.maxX > 0.5 || g.maxY > 0.5)) return "grab" as const;
    return undefined;
  };

  return (
    <View
      testID="reader-viewport"
      class="flex-1 items-center justify-center overflow-hidden bg-transparent"
      style={{ cursor: cursor() }}
      onLayout={(e) => {
        const { width, height } = e.bounds.size;
        viewport.set({ width, height });
      }}
      onWheel={onWheel}
      onPinch={onPinch}
      pan={canPanTurn() ? { x: turnDragX } : undefined}
      panActivation={canPanTurn() ? { activeOffsetX: 8, failOffsetY: 16 } : undefined}
      onPanStart={canPanTurn() ? onPanStart : undefined}
      onPanEnd={canPanTurn() ? onPanEnd : undefined}
      onPressDown={onPressDown}
      onMouseMove={onMouseMove}
      onMouseLeave={() => {
        pointer.set(null);
        clearLinkHover();
      }}
      onPressUp={onPressUp}
      onPress={onPress}
      accessibilityLabel={`Page ${r.currentPage() + 1}`}
    >
      {/* Wait for layout so images never decode into a 1×1 placeholder box. */}
      <If when={viewport().width > 0 && viewport().height > 0}>
        <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
          <DeckSlot slot={2} />
          <DeckSlot slot={1} />
          <DeckSlot slot={0} />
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
                transform: [{ translateX: -l().lx * l().scale }, { translateY: -l().ly * l().scale }, { scale: l().scale }],
              }}
            >
              <SpreadRow spreadIdx={l().idx} zoomed={false} elevated={false} withText={false} withBadge={false} />
            </View>
          </View>
        )}
      </If>
    </View>
  );
}
