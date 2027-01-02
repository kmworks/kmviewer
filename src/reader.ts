// Per-window reader session: owns one window's open book, reader settings,
// page position, overlays, Live Text selection and Find state.

import { batch, Clipboard, context, Image, openUrl, signal, untracked } from "nsh";
import { pickSavePath } from "nsh/desktop";
import {
  Comic,
  type AppPreferences,
  type ComicBook,
  type BookInfo,
  type EpubBookmark,
  type EpubLink,
  type EpubTocItem,
  type MediaRect,
  type PageSize,
  type ReaderSettings,
  type TextBlock,
  type TextSearchHit,
} from "kmviewer-native";
import { createHudController } from "./hud";
import { type OpeningStatus, reduceOpenProgress } from "./openProgress";
import { keepPageSet, preloadWindow, prioritizedPageWindow } from "./preload";
import { buildSpreads, spreadIndexOf, visiblePageIndices } from "./spread";
import {
  caretInLine,
  comparePositions,
  joinCopiedLines,
  type NormRect,
  type PositionedChar,
  rectsIntersect,
  rotateNormRect,
  type TextPosition,
  wordRangeAt,
} from "./text";
import { animatePresence } from "./ui/Motion";
import { motion } from "./ui/tokens";

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 5;
/** Desktop double-click zoom factor (toggles between Fit and 2× at pointer). */
export const DOUBLE_CLICK_ZOOM = 2;
export const ocrAvailable = Comic.ocrAvailable();

export const DEFAULT_SETTINGS: ReaderSettings = {
  direction: "rtl",
  layout: "auto",
  fit: "page",
  coverAlone: true,
  rotation: 0,
  spreadOffset: false,
  hiddenPages: [],
};

export interface TextSelection {
  page: number;
  /** Line indices touched by the selection. */
  indices: number[];
  /** Per-line `[start, end)` character offsets for character-level sources;
   * empty for OCR lines, which highlight whole lines. */
  spans: Record<number, [number, number]>;
  text: string;
}

/** An open EPUB footnote, anchored at the mark the reader clicked. */
export interface EpubFootnote {
  text: string;
  /** Page holding the note body (`-1` when unknown). */
  targetPage: number;
  /** Anchor point in root-view coordinates. */
  x: number;
  y: number;
}

/** Hover preview of where an internal link goes. */
export interface LinkPreview {
  targetPage: number;
  x: number;
  y: number;
}

export interface ReaderHost {
  /** Called after a book opens or closes so the app can persist the session. */
  onSessionChange: () => void;
  refreshRecent: () => Promise<void>;
  /** Archive passwords remembered for this app run, shared across windows. */
  sessionPasswords: Map<string, string>;
  /** App-wide preferences (read reactively). */
  preferences: () => AppPreferences;
  /** Whether text recognition is enabled in app preferences. */
  liveTextEnabled: () => boolean;
  /** Whether this store's window is currently in full screen. */
  isFullScreen: () => boolean;
}

/** Reference-equality memo over signal reads. Used instead of `computed` in
 * long-lived stores: a `computed` belongs to whichever component or effect
 * created the store and silently freezes once that owner is disposed. */
function memoize<A extends readonly unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  let lastArgs: A | null = null;
  let lastResult: R;
  return (...args: A) => {
    if (lastArgs && args.every((a, i) => Object.is(a, lastArgs![i]))) return lastResult;
    lastArgs = args;
    lastResult = fn(...args);
    return lastResult;
  };
}

function emptySizes(count: number): PageSize[] {
  return Array.from({ length: count }, () => ({ width: 0, height: 0 }));
}

function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

function fileNameOf(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function directoryOf(path: string): string {
  const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return idx > 0 ? path.slice(0, idx) : "";
}

/** Nearest visible page to `index`, preferring the `direction` side (`1`
 * forward, `-1` backward) on ties. */
function nearestVisiblePage(index: number, visible: readonly number[], direction: 1 | -1): number {
  if (visible.length === 0) return index;
  if (visible.includes(index)) return index;
  const after = visible.find((p) => p > index);
  const before = [...visible].reverse().find((p) => p < index);
  if (after === undefined) return before ?? visible[0];
  if (before === undefined) return after;
  return direction > 0 ? after : before;
}

export function createReaderStore(host: ReaderHost) {
  const bookSignal = signal<ComicBook | null>(null);
  const infoSignal = signal<BookInfo | null>(null);
  const loadingSignal = signal(false);
  const openingPathSignal = signal<string | null>(null);
  const openingProgressSignal = signal<OpeningStatus | null>(null);
  const errorSignal = signal<string | null>(null);
  const pageSignal = signal(0);
  const sizesSignal = signal<PageSize[]>([]);
  const pathsSignal = signal<Record<number, string>>({});
  const settingsSignal = signal<ReaderSettings>(DEFAULT_SETTINGS);
  const viewportSignal = signal({ width: 0, height: 0 });
  const zoomSignal = signal(1);
  const hud = createHudController({ isFullScreen: host.isFullScreen, preferences: host.preferences });
  const goToOpenSignal = signal(false);
  const dragOverSignal = signal(false);
  const scrollRequestSignal = signal(0);
  const thumbnailsOpenSignal = signal(false);
  const loupeActiveSignal = signal(false);
  const notesOpenSignal = signal(false);
  const displayOpenSignal = signal(false);
  const moreOpenSignal = signal(false);
  const shortcutsOpenSignal = signal(false);
  const epubFootnoteSignal = signal<EpubFootnote | null>(null);
  const epubBandsSignal = signal<MediaRect[]>([]);
  const linkPreviewSignal = signal<LinkPreview | null>(null);
  const imageViewerSignal = signal<{ path: string; width: number; height: number } | null>(null);
  const epubChapterSignal = signal("");
  const epubBookmarksSignal = signal<EpubBookmark[]>([]);
  const epubTocSignal = signal<EpubTocItem[]>([]);
  /** Bumped whenever an EPUB is re-typeset so GPU page views re-rasterize. */
  const epubGenerationSignal = signal(1);
  const passwordPromptSignal = signal<{ path: string; name: string; error: string | null } | null>(null);
  const noticeSignal = signal<string | null>(null);
  // Bumped when cached page paths become invalid (e.g. filename encoding change).
  const reloadEpochSignal = signal(0);

  const selectionSignal = signal<TextSelection | null>(null);
  const textDragSignal = signal(false);
  const findOpenSignal = signal(false);
  const findQuerySignal = signal("");
  const findHitsSignal = signal<TextSearchHit[]>([]);
  const findIndexSignal = signal(0);
  const findProgressSignal = signal<{ scanned: number; total: number } | null>(null);
  const marqueeSignal = signal<{ page: number; rect: NormRect } | null>(null);

  let openToken = 0;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  let pageTextBook: ComicBook | null = null;
  let pageTextCache = new Map<number, Promise<TextBlock[]>>();
  const mountedBlocks = new Map<number, TextBlock[]>();
  let searchToken = 0;
  let epubLinks = new Map<number, EpubLink[]>();
  let epubLayoutKey = "";
  let retypesetTimer: ReturnType<typeof setTimeout> | null = null;
  let retypesetSeq = 0;
  let bookmarkBusy = false;
  let warmTimer: ReturnType<typeof setTimeout> | null = null;
  let warmSeq = 0;
  const nativeWarmed = new Map<string, number>();
  const navListeners = new Set<(nav: { from: number; to: number }) => void>();

  function emitNav(from: number, to: number) {
    if (from === to) return;
    for (const fn of navListeners) fn({ from, to });
  }

  const hiddenPageSet = memoize((pages: readonly number[]) => new Set(pages));
  const hiddenPages = () => hiddenPageSet(settingsSignal().hiddenPages);
  const visiblePages = memoize((info: BookInfo | null, hidden: Set<number>) =>
    info ? visiblePageIndices(info.pageCount, hidden) : [],
  );
  const visiblePageList = () => visiblePages(infoSignal(), hiddenPages());
  const spreads = memoize(
    (
      info: BookInfo | null,
      sizes: PageSize[],
      layout: ReaderSettings["layout"],
      coverAlone: boolean,
      spreadOffset: boolean,
      hidden: Set<number>,
      rotation: number,
      viewportAspect: number,
    ) =>
      info
        ? buildSpreads(
            info.pageCount,
            sizes,
            layout === "continuous" ? "single" : layout,
            coverAlone,
            spreadOffset,
            hidden,
            rotation,
            viewportAspect,
          )
        : [],
  );
  const spreadList = () => {
    const s = settingsSignal();
    const { width, height } = viewportSignal();
    // Before the viewport is measured (aspect 0), `auto` shows a single page.
    const viewportAspect = width > 0 && height > 0 ? width / height : 0;
    return spreads(
      infoSignal(),
      sizesSignal(),
      s.layout,
      s.coverAlone,
      s.spreadOffset,
      hiddenPages(),
      s.rotation,
      viewportAspect,
    );
  };
  const currentSpreadIndex = () => spreadIndexOf(spreadList(), pageSignal());
  const currentSpread = () => spreadList()[currentSpreadIndex()];

  /** Extracts nearby pages in Rust, updates known page sizes, warms NSH's
   * native image cache in priority order and prunes distant decoded paths. */
  function runWarm(center: number) {
    const book = untracked(bookSignal);
    const info = untracked(infoSignal);
    // GPU-rendered books (EPUB, PDF) rasterize on demand into the GPU cache.
    if (!book || !info || info.gpuKind) return;
    const seq = ++warmSeq;
    const window = preloadWindow(host.preferences().preloadProfile);
    const visible = untracked(visiblePageList);
    const priority = prioritizedPageWindow(center, visible, window);
    if (priority.length === 0) return;
    void book
      .warmPages(priority, center, window.before, window.after)
      .then((pages) => {
        if (seq !== warmSeq || bookSignal() !== book) return;
        const currentSizes = untracked(sizesSignal);
        let sizesNext: PageSize[] | null = null;
        const currentPaths = untracked(pathsSignal);
        const nextPaths: Record<number, string> = { ...currentPaths };
        let pathsChanged = false;
        for (const p of pages) {
          if (nextPaths[p.index] !== p.path) {
            nextPaths[p.index] = p.path;
            pathsChanged = true;
          }
          if (p.width > 0 && p.height > 0) {
            const existing = (sizesNext ?? currentSizes)[p.index];
            if (!existing || existing.width !== p.width || existing.height !== p.height) {
              sizesNext ??= currentSizes.slice();
              sizesNext[p.index] = { width: p.width, height: p.height };
            }
          }
        }
        // Bound decoded paths to the keep window (plus page 0 for cover/backdrop).
        const keep = keepPageSet(center, visible, window);
        keep.add(0);
        for (const key of Object.keys(nextPaths)) {
          const idx = Number(key);
          if (!keep.has(idx)) {
            delete nextPaths[idx];
            pathsChanged = true;
          }
        }
        if (sizesNext || pathsChanged) {
          batch(() => {
            if (sizesNext) sizesSignal.set(sizesNext);
            if (pathsChanged) pathsSignal.set(nextPaths);
          });
        }
        // Warm NSH's native image cache in priority order so turns never wait on decode.
        for (const p of pages) {
          if (nativeWarmed.has(p.path)) continue;
          nativeWarmed.set(p.path, p.index);
          void Image.prefetch(p.path).catch(() => {
            nativeWarmed.delete(p.path);
          });
        }
        // Keep the dedupe map bounded across long sessions; NSH owns actual eviction.
        while (nativeWarmed.size > 96) {
          const oldest = nativeWarmed.keys().next().value;
          if (oldest === undefined) break;
          nativeWarmed.delete(oldest);
        }
      })
      .catch(() => {});
  }

  function warmAround(center: number, immediate = false) {
    if (warmTimer) clearTimeout(warmTimer);
    warmTimer = null;
    if (immediate) {
      runWarm(center);
      return;
    }
    warmTimer = setTimeout(() => {
      warmTimer = null;
      runWarm(center);
    }, 24);
  }

  function scheduleProgressSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      persistProgressNow();
    }, 300);
  }

  let pendingEpub: { locator: string; position: number } | null = null;

  function persistProgressNow() {
    const book = untracked(() => bookSignal());
    if (!book) return;
    if (untracked(() => infoSignal()?.epub != null)) {
      const next = pendingEpub;
      pendingEpub = null;
      if (!next) return;
      void book.saveEpubProgress(next.locator, next.position).then(
        () => void host.refreshRecent(),
        () => {},
      );
      return;
    }
    const page = untracked(() => pageSignal());
    const current = untracked(() => settingsSignal());
    void book.saveProgress(page, current).then(
      () => void host.refreshRecent(),
      () => {},
    );
  }

  function flushProgressSave() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    persistProgressNow();
  }

  function resetTextState() {
    searchToken++;
    selectionSignal.set(null);
    textDragSignal.set(false);
    findOpenSignal.set(false);
    findQuerySignal.set("");
    findHitsSignal.set([]);
    findIndexSignal.set(0);
    findProgressSignal.set(null);
    marqueeSignal.set(null);
    mountedBlocks.clear();
    pageTextBook = null;
    pageTextCache = new Map();
  }

  function showNotice(message: string) {
    if (untracked(noticeSignal) === null) animatePresence({ enter: motion.toast });
    noticeSignal.set(message);
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      animatePresence({ enter: motion.toast });
      noticeSignal.set(null);
    }, 2400);
  }

  function saveEpubProgress(locator: string, position: number) {
    if (!locator || !bookSignal()) return;
    pageSignal.set(Math.max(0, position));
    pendingEpub = { locator, position: Math.max(0, position) };
    scheduleProgressSave();
  }

  function trackEpubPage(page: number) {
    const book = untracked(() => bookSignal());
    if (!book || untracked(() => infoSignal()?.epub == null)) return;
    void book
      .epubChapterTitle(page)
      .then((title) => {
        if (bookSignal() === book) epubChapterSignal.set(title);
      })
      .catch(() => {});
    void book
      .epubAnchor(page)
      .then((anchor) => {
        if (bookSignal() === book && anchor) saveEpubProgress(anchor, page);
      })
      .catch(() => {});
  }

  function ensureEpubLinks(page: number) {
    const book = untracked(() => bookSignal());
    const info = untracked(() => infoSignal());
    if (!book || !info || epubLinks.has(page)) return;
    const isEpub = info.epub != null;
    if (!isEpub && info.format !== "pdf") return;
    const pending = isEpub ? book.epubLinks(page) : book.pdfLinks(page);
    void pending
      .then((links) => {
        if (bookSignal() === book) epubLinks.set(page, links);
      })
      .catch(() => {});
  }

  /** Loads the document outline (EPUB contents or PDF bookmarks). */
  function refreshOutline() {
    const book = untracked(() => bookSignal());
    const info = untracked(() => infoSignal());
    if (!book || !info || (!info.epub && info.format !== "pdf")) return;
    void book
      .documentOutline()
      .then((toc) => {
        if (bookSignal() === book) epubTocSignal.set(toc);
      })
      .catch(() => {});
  }

  function refreshEpubToc() {
    const book = untracked(() => bookSignal());
    if (!book || untracked(() => infoSignal()?.epub == null)) return;
    void book
      .epubToc()
      .then((toc) => {
        if (bookSignal() === book) epubTocSignal.set(toc);
      })
      .catch(() => {});
  }

  function refreshEpubBookmarks() {
    const book = untracked(() => bookSignal());
    const info = untracked(() => infoSignal());
    if (!book || !info || (!info.epub && info.format !== "pdf")) return;
    void book
      .epubBookmarks()
      .then((list) => {
        if (bookSignal() === book) epubBookmarksSignal.set(list);
      })
      .catch(() => {});
  }

  /** Bookmarks on the page(s) currently on screen (both pages of a spread). */
  function currentBookmarks(): EpubBookmark[] {
    const info = infoSignal();
    if (!info || (!info.epub && info.format !== "pdf")) return [];
    const pages = currentSpread()?.pages ?? [pageSignal()];
    return epubBookmarksSignal().filter((bm) => pages.includes(bm.position));
  }

  /** Loads per-page stream bands so continuous scroll reads as one column. */
  function refreshEpubBands() {
    const book = untracked(() => bookSignal());
    if (!book || untracked(() => infoSignal()?.epub == null)) return;
    void book
      .epubBands()
      .then((bands) => {
        if (bookSignal() === book) epubBandsSignal.set(bands);
      })
      .catch(() => {});
  }

  /** Whether spreads pair from page 0, which is when mareader's spine gutter
   * (`book_layout`) lands on the spine rather than the outer edge. Only
   * explicit Double enables it: Auto keeps symmetric margins so falling back
   * to a single page in narrow windows stays centered without re-typesetting. */
  function epubBookLayout(): boolean {
    const s = settingsSignal();
    return s.layout === "double" && !s.coverAlone;
  }

  /** Re-typesets the open EPUB when typography preferences or the spread
   * gutter change (debounced, keeping the reading anchor). Page geometry is a
   * fixed card, so window resizes and zoom never re-typeset. */
  function scheduleEpubRetypeset() {
    const book = untracked(() => bookSignal());
    const info = untracked(() => infoSignal());
    if (!book || !info?.epub) return;
    const prefs = host.preferences();
    const bookLayout = epubBookLayout();
    const key = [
      prefs.epubFontFamily,
      prefs.epubFontSize,
      prefs.epubLineHeight,
      prefs.epubPageMargins,
      prefs.epubTextAlign,
      bookLayout ? "spread" : "single",
    ].join("|");
    if (key === epubLayoutKey) return;
    if (retypesetTimer) clearTimeout(retypesetTimer);
    retypesetTimer = setTimeout(() => {
      retypesetTimer = null;
      const current = bookSignal();
      if (current !== book || !infoSignal()?.epub) return;
      const seq = ++retypesetSeq;
      const page = untracked(() => pageSignal());
      void current
        .retypesetEpub(host.preferences(), bookLayout, page)
        .then((layout) => {
          if (seq !== retypesetSeq || bookSignal() !== current) return;
          const changed = layout.generation !== untracked(epubGenerationSignal);
          epubLayoutKey = key;
          if (!changed) return;
          epubLinks = new Map();
          pageTextBook = null;
          pageTextCache = new Map();
          mountedBlocks.clear();
          const infoNow = infoSignal();
          batch(() => {
            if (infoNow) infoSignal.set({ ...infoNow, pageCount: layout.pageCount });
            sizesSignal.set(layout.sizes);
            pageSignal.set(layout.page);
            epubGenerationSignal.set(layout.generation);
          });
          ensureEpubLinks(layout.page);
          refreshEpubToc();
          refreshEpubBands();
          refreshEpubBookmarks();
          trackEpubPage(layout.page);
        })
        .catch((e) => showNotice(errorMessage(e)));
    }, 180);
  }

  async function openBook(pathOrUri: string) {
    const token = ++openToken;
    const normalized = Comic.pathFromUri(pathOrUri);
    flushProgressSave();
    batch(() => {
      loadingSignal.set(true);
      openingPathSignal.set(normalized);
      openingProgressSignal.set(null);
      errorSignal.set(null);
      passwordPromptSignal.set(null);
    });
    try {
      const next = await Comic.openBook(
        normalized,
        host.sessionPasswords.get(normalized) ?? null,
        (progress) => {
          if (token !== openToken) return;
          openingProgressSignal.set(reduceOpenProgress(untracked(openingProgressSignal), progress));
        },
      );
      if (token !== openToken) {
        next.dispose();
        return;
      }
      const info = next.info;
      const hidden = new Set(info.settings.hiddenPages);
      const initial = nearestVisiblePage(
        Math.min(info.initialPage, Math.max(0, info.pageCount - 1)),
        visiblePageIndices(info.pageCount, hidden),
        1,
      );
      resetTextState();
      // In-flight async calls hold the previous instance alive until they finish;
      // QuickJS's collector frees it afterwards.
      batch(() => {
        bookSignal.set(next);
        infoSignal.set(info);
        pageSignal.set(initial);
        sizesSignal.set(info.sizes.length === info.pageCount ? info.sizes : emptySizes(info.pageCount));
        pathsSignal.set(info.coverPath ? { 0: info.coverPath } : {});
        settingsSignal.set(info.settings);
        zoomSignal.set(1);
        pendingEpub = null;
        thumbnailsOpenSignal.set(false);
        loupeActiveSignal.set(false);
        displayOpenSignal.set(false);
        moreOpenSignal.set(false);
        shortcutsOpenSignal.set(false);
        epubFootnoteSignal.set(null);
        epubChapterSignal.set("");
        epubBookmarksSignal.set([]);
        loadingSignal.set(false);
        openingPathSignal.set(null);
        openingProgressSignal.set(null);
        // Fresh epoch so every page view reloads for the new book session.
        reloadEpochSignal.update((n) => n + 1);
      });
      epubLinks = new Map();
      epubLayoutKey = "";
      epubGenerationSignal.set(1);
      nativeWarmed.clear();
      hud.reset();
      warmAround(initial, true);
      epubTocSignal.set(info.epub?.toc ?? []);
      if (info.epub) {
        refreshEpubToc();
        refreshEpubBands();
        trackEpubPage(initial);
        refreshEpubBookmarks();
      } else if (info.format === "pdf") {
        refreshOutline();
        refreshEpubBookmarks();
        ensureEpubLinks(initial);
      }
      host.onSessionChange();
      void host.refreshRecent();
      // Covers are built off the open path so solid 7z unpacking or CPU PDF
      // rasterization never delays showing the book.
      if (!info.coverPath) {
        void next
          .ensureCover()
          .then((coverPath) => {
            if (!coverPath || bookSignal() !== next) return;
            if (!info.gpuKind) {
              const current = untracked(pathsSignal);
              if (current[0] !== coverPath) pathsSignal.set({ ...current, 0: coverPath });
            }
            void host.refreshRecent();
          })
          .catch(() => {});
      }
    } catch (e) {
      if (token !== openToken) return;
      const raw = errorMessage(e);
      batch(() => {
        loadingSignal.set(false);
        openingPathSignal.set(null);
        openingProgressSignal.set(null);
      });
      if (raw.includes("ERR_PASSWORD_REQUIRED") || raw.includes("ERR_INVALID_PASSWORD")) {
        if (raw.includes("ERR_INVALID_PASSWORD")) host.sessionPasswords.delete(normalized);
        passwordPromptSignal.set({
          path: normalized,
          name: fileNameOf(normalized),
          error: raw.includes("ERR_INVALID_PASSWORD") ? "Incorrect password. Try again." : null,
        });
        return;
      }
      errorSignal.set(raw);
    }
  }

  function goToPage(index: number, options?: { keepZoom?: boolean; direction?: 1 | -1 }) {
    const info = infoSignal();
    const book = bookSignal();
    if (!info || !book) return;
    linkPreviewSignal.set(null);
    const fromSpread = currentSpreadIndex();
    const clamped = Math.max(0, Math.min(info.pageCount - 1, Math.round(index)));
    const target = nearestVisiblePage(clamped, visiblePageList(), options?.direction ?? 1);
    const spreadIdx = spreadIndexOf(spreadList(), target);
    batch(() => {
      pageSignal.set(target);
      scrollRequestSignal.update((n) => n + 1);
      if (!options?.keepZoom) zoomSignal.set(1);
    });
    emitNav(fromSpread, spreadIdx);
    warmAround(target);
    if (info.epub) {
      ensureEpubLinks(target);
      trackEpubPage(target);
    } else {
      if (info.format === "pdf") ensureEpubLinks(target);
      scheduleProgressSave();
    }
  }

  function goToSpread(spreadIndex: number, delta: 1 | -1) {
    const list = spreadList();
    if (spreadIndex < 0 || spreadIndex >= list.length) return;
    linkPreviewSignal.set(null);
    const fromSpread = currentSpreadIndex();
    const spread = list[spreadIndex];
    batch(() => {
      pageSignal.set(spread.pages[0]);
      scrollRequestSignal.update((n) => n + 1);
      zoomSignal.set(1);
    });
    emitNav(fromSpread, spreadIndex);
    warmAround(spread.pages[0]);
    if (infoSignal()?.epub) {
      ensureEpubLinks(spread.pages[0]);
      trackEpubPage(spread.pages[0]);
    } else {
      if (infoSignal()?.format === "pdf") ensureEpubLinks(spread.pages[0]);
      scheduleProgressSave();
    }
    void delta;
  }

  function stepReading(delta: 1 | -1) {
    const info = infoSignal();
    if (!info) return;
    const visible = visiblePageList();
    if (visible.length === 0) return;
    if (settingsSignal().layout === "continuous") {
      const pos = Math.max(0, visible.indexOf(pageSignal()));
      const next = visible[pos + delta];
      if (next !== undefined) goToPage(next, { direction: delta });
      return;
    }
    goToSpread(currentSpreadIndex() + delta, delta);
  }

  function shiftSpread(delta: 1 | -1) {
    const s = settingsSignal();
    if (s.layout !== "double" && s.layout !== "auto") return;
    const visible = visiblePageList();
    if (visible.length === 0) return;
    const anchor = currentSpread()?.pages[0] ?? pageSignal();
    const pos = Math.max(0, visible.indexOf(anchor));
    const target = visible[Math.max(0, Math.min(visible.length - 1, pos + delta))];
    settingsSignal.set({ ...s, spreadOffset: !s.spreadOffset });
    goToPage(target, { keepZoom: true, direction: delta });
  }

  function shiftVisual(side: "left" | "right") {
    const rtl = settingsSignal().direction === "rtl";
    const forward = rtl ? side === "left" : side === "right";
    shiftSpread(forward ? 1 : -1);
  }

  function updateSettings(patch: Partial<ReaderSettings>) {
    const next = { ...settingsSignal(), ...patch };
    settingsSignal.set(next);
    if (patch.layout === "continuous") zoomSignal.set(1);
    scheduleProgressSave();
  }

  function rotateBy(degrees: number) {
    const current = settingsSignal().rotation;
    updateSettings({ rotation: (((current + degrees) % 360) + 360) % 360 });
  }

  function hidePages(indices: readonly number[]) {
    const info = infoSignal();
    if (!info) return;
    const next = new Set(settingsSignal().hiddenPages);
    for (const i of indices) {
      if (i >= 0 && i < info.pageCount) next.add(i);
    }
    if (next.size >= info.pageCount) return;
    const visible = visiblePageIndices(info.pageCount, next);
    const anchor = currentSpread()?.pages[0] ?? pageSignal();
    batch(() => {
      settingsSignal.set({ ...settingsSignal(), hiddenPages: [...next].sort((a, b) => a - b) });
      if (next.has(pageSignal()) || next.has(anchor)) {
        pageSignal.set(nearestVisiblePage(anchor, visible, 1));
        scrollRequestSignal.update((n) => n + 1);
      }
    });
    scheduleProgressSave();
  }

  async function exportPage(index: number) {
    const book = bookSignal();
    const info = infoSignal();
    if (!book || !info) return;
    const suggested = book.pageFileName(index) ?? `page-${index + 1}.png`;
    const ext = suggested.includes(".") ? suggested.slice(suggested.lastIndexOf(".") + 1) : "png";
    try {
      const dest = await pickSavePath({
        title: "Export Page",
        buttonLabel: "Export",
        fileName: suggested,
        directory: directoryOf(info.path) || null,
        filters: [{ name: "Image", extensions: [ext] }],
      });
      if (!dest) return;
      await book.exportPage(index, dest);
      showNotice(`Exported page ${index + 1}`);
    } catch (e) {
      errorSignal.set(errorMessage(e));
    }
  }

  async function copyPageImage(index: number) {
    const book = bookSignal();
    if (!book) return;
    try {
      await book.copyPage(index);
      showNotice(`Copied page ${index + 1} to clipboard`);
    } catch (e) {
      errorSignal.set(errorMessage(e));
    }
  }

  function hideCurrentPage() {
    const anchor = currentSpread()?.pages[0] ?? pageSignal();
    const before = visiblePageList().length;
    hidePages([anchor]);
    if (visiblePageList().length < before) showNotice(`Hid page ${anchor + 1} · undo in Thumbnail Overview`);
    else showNotice("Cannot hide the last visible page");
  }

  function loadPageText(book: ComicBook, index: number): Promise<TextBlock[]> {
    ensureEpubLinks(index);
    if (pageTextBook !== book) {
      pageTextBook = book;
      pageTextCache = new Map();
    }
    let pending = pageTextCache.get(index);
    if (!pending) {
      pending = book.recognizePageText(index).then((r) => r.blocks);
      pageTextCache.set(index, pending);
    }
    return pending;
  }

  function displayedBlocks(page: number, rotation: number) {
    const blocks = mountedBlocks.get(page);
    if (!blocks) return [];
    return blocks.map((b, index) => ({ index, text: b.text, rect: rotateNormRect(b, rotation) }));
  }

  function blockAtPoint(page: number, rotation: number, nx: number, ny: number, pad = 0.004): number | null {
    if (nx < -pad || ny < -pad || nx > 1 + pad || ny > 1 + pad) return null;
    const list = displayedBlocks(page, rotation);
    for (let i = list.length - 1; i >= 0; i--) {
      const r = list[i].rect;
      if (nx >= r.x - pad && nx <= r.x + r.width + pad && ny >= r.y - pad && ny <= r.y + r.height + pad) {
        return list[i].index;
      }
    }
    return null;
  }

  /** Character boxes of `line` on `page`, rotated into display space. */
  function lineChars(page: number, line: number, rotation: number): PositionedChar[] {
    const block = mountedBlocks.get(page)?.[line];
    if (!block || block.chars.length === 0) return [];
    return block.chars.map((c) => ({ ch: c.ch, ...rotateNormRect(c, rotation) }));
  }

  /** Builds a selection from an ordered pair of caret positions. */
  function selectionFromRange(page: number, a: TextPosition, b: TextPosition): TextSelection | null {
    const blocks = mountedBlocks.get(page);
    if (!blocks) return null;
    const [from, to] = comparePositions(a, b) <= 0 ? [a, b] : [b, a];
    const indices: number[] = [];
    const spans: Record<number, [number, number]> = {};
    const lines: { text: string; joinsNext: boolean }[] = [];
    for (let i = from.line; i <= to.line; i++) {
      const block = blocks[i];
      if (!block) continue;
      const start = i === from.line ? from.offset : 0;
      const end = i === to.line ? to.offset : block.chars.length;
      if (end <= start) continue;
      indices.push(i);
      spans[i] = [start, end];
      const piece = block.chars
        .slice(start, end)
        .map((c) => c.ch)
        .join("");
      // A partially selected line cannot know it wraps, so only a fully
      // covered line may rejoin the next without a break.
      lines.push({ text: piece, joinsNext: block.joinsNext && end >= block.chars.length });
    }
    if (indices.length === 0) return null;
    const text = joinCopiedLines(lines).trim();
    return text ? { page, indices, spans, text } : null;
  }

  /** Nearest character caret on `page`, or `null` when the page has no
   * character boxes (OCR comics). With `snap`, points in a line gap or past a
   * line's end snap to the closest line so a drag stays in character mode. */
  function caretAtPoint(
    page: number,
    rotation: number,
    nx: number,
    ny: number,
    snap = false,
  ): TextPosition | null {
    const blocks = mountedBlocks.get(page);
    if (!blocks || !blocks.some((b) => b.chars.length > 0)) return null;
    let line = blockAtPoint(page, rotation, nx, ny, 0.012);
    if (line === null && snap) {
      let bestDist = Number.POSITIVE_INFINITY;
      for (let i = 0; i < blocks.length; i++) {
        if (blocks[i].chars.length === 0) continue;
        const r = rotateNormRect(blocks[i], rotation);
        const dy = ny < r.y ? r.y - ny : ny > r.y + r.height ? ny - (r.y + r.height) : 0;
        if (dy < bestDist) {
          bestDist = dy;
          line = i;
        }
      }
    }
    if (line === null) return null;
    return caretInLine(lineChars(page, line, rotation), line, nx, ny);
  }

  function selectTextRange(page: number, anchor: TextPosition, focus: TextPosition) {
    selectionSignal.set(selectionFromRange(page, anchor, focus));
  }

  /** Double-click: selects the word under the caret. */
  function selectWordAt(page: number, rotation: number, nx: number, ny: number): boolean {
    const pos = caretAtPoint(page, rotation, nx, ny);
    if (!pos) return false;
    const chars = lineChars(page, pos.line, rotation);
    const text = chars.map((c) => c.ch).join("");
    const probe = Math.min(pos.offset, Math.max(0, chars.length - 1));
    const [start, end] = wordRangeAt(text, probe);
    const next = selectionFromRange(page, { line: pos.line, offset: start }, { line: pos.line, offset: end });
    selectionSignal.set(next);
    return next !== null;
  }

  /** Triple-click: selects the paragraph (contiguous wrapped lines) on this page. */
  function selectParagraphAt(page: number, rotation: number, nx: number, ny: number): boolean {
    const pos = caretAtPoint(page, rotation, nx, ny);
    const blocks = mountedBlocks.get(page);
    if (!pos || !blocks) return false;
    let first = pos.line;
    while (first > 0 && blocks[first - 1]?.joinsNext) first--;
    let last = pos.line;
    while (last + 1 < blocks.length && blocks[last]?.joinsNext) last++;
    const end = blocks[last]?.chars.length ?? 0;
    const next = selectionFromRange(page, { line: first, offset: 0 }, { line: last, offset: end });
    selectionSignal.set(next);
    return next !== null;
  }

  function selectBlocksInRect(page: number, rotation: number, rect: NormRect) {
    const blocks = mountedBlocks.get(page);
    if (!blocks) return;
    const indices: number[] = [];
    const lines: { text: string; joinsNext: boolean }[] = [];
    blocks.forEach((b, i) => {
      if (rectsIntersect(rect, rotateNormRect(b, rotation))) {
        indices.push(i);
        lines.push({ text: b.text, joinsNext: b.joinsNext });
      }
    });
    selectionSignal.set(
      indices.length > 0 ? { page, indices, spans: {}, text: joinCopiedLines(lines) } : null,
    );
  }

  function selectBlock(page: number, index: number) {
    const block = mountedBlocks.get(page)?.[index];
    if (!block) return;
    if (block.chars.length > 0) {
      selectionSignal.set(selectionFromRange(page, { line: index, offset: 0 }, { line: index, offset: block.chars.length }));
      return;
    }
    selectionSignal.set({ page, indices: [index], spans: {}, text: block.text });
  }

  async function runFind(query: string) {
    const book = bookSignal();
    const token = ++searchToken;
    const trimmed = query.trim();
    findQuerySignal.set(trimmed);
    findHitsSignal.set([]);
    findIndexSignal.set(0);
    if (!book || !trimmed || !store.ocrEnabled()) {
      findProgressSignal.set(null);
      return;
    }
    const visible = visiblePageList();
    const total = visible.length;
    const visibleSet = new Set(visible);
    const all = book.info.pageCount;
    const hits: TextSearchHit[] = [];
    findProgressSignal.set({ scanned: 0, total });
    let start = 0;
    let scanned = 0;
    while (start < all) {
      const batchResult = await book.searchText(trimmed, start, 12).catch(() => null);
      if (token !== searchToken) return;
      if (!batchResult) break;
      for (let i = start; i < batchResult.nextIndex; i++) {
        if (visibleSet.has(i)) scanned++;
      }
      for (const hit of batchResult.hits) {
        if (visibleSet.has(hit.page)) hits.push(hit);
      }
      hits.sort((a, b) => visible.indexOf(a.page) - visible.indexOf(b.page));
      findHitsSignal.set(hits.slice());
      findProgressSignal.set({ scanned, total });
      if (batchResult.done || batchResult.nextIndex <= start) break;
      start = batchResult.nextIndex;
    }
    if (token === searchToken) findProgressSignal.set(null);
  }

  function stepFind(delta: 1 | -1): number | null {
    const hits = findHitsSignal();
    if (hits.length === 0) return null;
    const next = (findIndexSignal() + delta + hits.length) % hits.length;
    findIndexSignal.set(next);
    return hits[next].page;
  }

  const store = {
    // Reads
    currentBook: () => bookSignal(),
    bookInfo: () => infoSignal(),
    isEpub: () => infoSignal()?.epub != null,
    isPdf: () => infoSignal()?.format === "pdf",
    refreshOutline,
    isLoading: () => loadingSignal(),
    openingPath: () => openingPathSignal(),
    openingProgress: () => openingProgressSignal(),
    loadError: () => errorSignal(),
    currentPage: () => pageSignal(),
    pageSizes: () => sizesSignal(),
    loadedPaths: () => pathsSignal(),
    settings: () => settingsSignal(),
    setViewportSize: (width: number, height: number) => {
      const cur = untracked(viewportSignal);
      if (cur.width !== width || cur.height !== height) viewportSignal.set({ width, height });
    },
    zoom: () => zoomSignal(),
    hud,
    isGoToOpen: () => goToOpenSignal(),
    isDragOver: () => dragOverSignal(),
    scrollRequest: () => scrollRequestSignal(),
    isThumbnailsOpen: () => thumbnailsOpenSignal(),
    isLoupeActive: () => loupeActiveSignal(),
    isNotesOpen: () => notesOpenSignal(),
    isDisplayOpen: () => displayOpenSignal(),
    setDisplayOpen: (open: boolean) => {
      if (untracked(displayOpenSignal) !== open) animatePresence({ enter: motion.popover });
      if (open && untracked(moreOpenSignal)) {
        moreOpenSignal.set(false);
        hud.hold("top", "menu", false);
      }
      displayOpenSignal.set(open);
      hud.hold("top", "display", open);
    },
    isMoreOpen: () => moreOpenSignal(),
    setMoreOpen: (open: boolean) => {
      if (open && untracked(displayOpenSignal)) {
        animatePresence({ enter: motion.popover });
        displayOpenSignal.set(false);
        hud.hold("top", "display", false);
      }
      moreOpenSignal.set(open);
      hud.hold("top", "menu", open);
    },
    isShortcutsOpen: () => shortcutsOpenSignal(),
    setShortcutsOpen: (open: boolean) => {
      if (untracked(shortcutsOpenSignal) === open) return;
      animatePresence();
      if (open) {
        // No popovers or floating pills stay behind the dimmed backdrop.
        store.setDisplayOpen(false);
        store.setMoreOpen(false);
        hud.hideForKeyboard();
      }
      shortcutsOpenSignal.set(open);
    },
    toggleShortcuts: () => store.setShortcutsOpen(!untracked(shortcutsOpenSignal)),
    passwordPrompt: () => passwordPromptSignal(),
    notice: () => noticeSignal(),
    reloadEpoch: () => reloadEpochSignal(),
    hiddenPageSet: hiddenPages,
    visiblePages: visiblePageList,
    spreads: spreadList,
    currentSpreadIndex,
    currentSpread,
    knownPagePath: (index: number) => pathsSignal()[index],
    warmAround,

    // Chrome & overlays
    setDragOver: (over: boolean) => {
      if (untracked(dragOverSignal) !== over) animatePresence({ enter: 140, exit: 120 });
      dragOverSignal.set(over);
    },
    setGoToOpen: (open: boolean) => goToOpenSignal.set(open),
    setThumbnailsOpen: (open: boolean) => {
      if (untracked(thumbnailsOpenSignal) !== open) animatePresence();
      thumbnailsOpenSignal.set(open);
    },
    toggleThumbnails: () => {
      animatePresence();
      thumbnailsOpenSignal.update((v) => !v);
    },
    setLoupeActive: (active: boolean) => loupeActiveSignal.set(active),
    toggleLoupe: () => loupeActiveSignal.update((v) => !v),
    setNotesOpen: (open: boolean) => notesOpenSignal.set(open),
    clearError: () => errorSignal.set(null),
    showNotice,
    flushProgressSave,
    saveEpubProgress,
    epubFootnote: () => epubFootnoteSignal(),
    setEpubFootnote: (note: EpubFootnote | null) => {
      if ((untracked(epubFootnoteSignal) === null) !== (note === null)) {
        animatePresence({ enter: motion.popover });
      }
      epubFootnoteSignal.set(note);
    },
    /** Per-page stream bands for gapless EPUB continuous scroll. */
    epubBands: () => epubBandsSignal(),
    linkPreview: () => linkPreviewSignal(),
    showLinkPreview: (preview: LinkPreview | null) => linkPreviewSignal.set(preview),
    imageViewer: () => imageViewerSignal(),
    closeImageViewer: () => {
      if (untracked(imageViewerSignal) !== null) animatePresence({ enter: motion.overlay });
      imageViewerSignal.set(null);
    },
    /** Opens the EPUB illustration under `(nx, ny)` in the full-size viewer.
     * Resolves `true` when a picture was found there. */
    openEpubPictureAt: async (page: number, nx: number, ny: number): Promise<boolean> => {
      const book = bookSignal();
      if (!book || !infoSignal()?.epub) return false;
      try {
        const picture = await book.epubPictureAt(page, nx, ny);
        if (!picture) return false;
        animatePresence({ enter: motion.overlay });
        imageViewerSignal.set({ path: picture.path, width: picture.width, height: picture.height });
        return true;
      } catch {
        return false;
      }
    },
    epubChapterTitle: () => epubChapterSignal(),
    epubBookmarks: () => epubBookmarksSignal(),
    /** EPUB table of contents with page indices for the current layout. */
    epubToc: () => epubTocSignal(),
    refreshEpubBookmarks,
    currentBookmarks,
    isCurrentPageBookmarked: () => currentBookmarks().length > 0,
    /** Adds a bookmark for the current page, or removes the bookmark(s) on the
     * visible page(s) when one is already set. */
    toggleBookmark: () => {
      const book = bookSignal();
      const info = infoSignal();
      if (!book || !info || (!info.epub && info.format !== "pdf") || bookmarkBusy) return;
      bookmarkBusy = true;
      const done = () => {
        bookmarkBusy = false;
      };
      const existing = untracked(currentBookmarks);
      if (existing.length > 0) {
        void Promise.all(existing.map((bm) => book.removeEpubBookmark(bm.id)))
          .then(() => {
            if (bookSignal() !== book) return;
            refreshEpubBookmarks();
            showNotice(existing.length > 1 ? "Bookmarks removed" : "Bookmark removed");
          })
          .catch((e) => showNotice(errorMessage(e)))
          .finally(done);
        return;
      }
      const page = untracked(() => pageSignal());
      // EPUBs bookmark a stable text anchor; PDFs bookmark the page itself.
      const locator = info.epub
        ? book.epubAnchor(page)
        : Promise.resolve<string | null>(`page:${page}`);
      void locator
        .then(async (anchor) => {
          if (bookSignal() !== book) return;
          if (!anchor) {
            showNotice("This page can't be bookmarked");
            return;
          }
          const chapter = info.epub ? untracked(() => epubChapterSignal()) : "";
          const label = chapter ? `${chapter} · p. ${page + 1}` : `Page ${page + 1}`;
          await book.addEpubBookmark(label, anchor, page, page);
          if (bookSignal() !== book) return;
          refreshEpubBookmarks();
          showNotice("Bookmark added");
        })
        .catch((e) => showNotice(errorMessage(e)))
        .finally(done);
    },
    removeEpubBookmark: (id: string) => {
      const book = bookSignal();
      if (!book) return;
      void book
        .removeEpubBookmark(id)
        .then(refreshEpubBookmarks)
        .catch((e) => showNotice(errorMessage(e)));
    },
    epubLinkAt: (page: number, nx: number, ny: number): EpubLink | null => {
      const links = epubLinks.get(page);
      if (!links) return null;
      return links.find((l) => nx >= l.x && nx <= l.x + l.width && ny >= l.y && ny <= l.y + l.height) ?? null;
    },
    activateEpubLink: (link: EpubLink, at?: { x: number; y: number }) => {
      linkPreviewSignal.set(null);
      if (link.kind === "note") {
        const point = at ?? { x: 0, y: 0 };
        if ((untracked(epubFootnoteSignal) === null)) animatePresence({ enter: motion.popover });
        epubFootnoteSignal.set({ text: link.text, targetPage: link.targetPage, x: point.x, y: point.y });
      } else if (link.kind === "page" && link.targetPage >= 0) {
        store.goToPage(link.targetPage);
      } else if (link.kind === "external" && /^https?:\/\//i.test(link.url)) {
        void openUrl(link.url).catch(() => showNotice("Could not open link"));
      }
    },
    scheduleEpubRetypeset,
    /** EPUB layout generation; changes when typography re-typesets the book. */
    epubGeneration: () => epubGenerationSignal(),
    /** Whether the open book renders on the GPU (EPUB or PDF) rather than `<Image>`. */
    isGpuBook: () => Boolean(infoSignal()?.gpuKind),

    // Zoom (image comics and PDFs; reflowable text EPUBs resize via font size)
    setZoom: (next: number) => {
      if (untracked(infoSignal)?.gpuKind === "epub") return;
      zoomSignal.set(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next)));
    },
    zoomIn: () => store.setZoom(zoomSignal() * 1.25),
    zoomOut: () => store.setZoom(zoomSignal() / 1.25),
    resetZoom: () => zoomSignal.set(1),

    // Book lifecycle & navigation
    openBook,
    goToPage,
    goToSpread,
    /** Subscribes to paged spread changes so the viewport can animate turns. */
    onNavigate: (listener: (nav: { from: number; to: number }) => void) => {
      navListeners.add(listener);
      return () => navListeners.delete(listener);
    },
    setPageFromScroll: (index: number) => {
      const info = infoSignal();
      if (!info) return;
      const clamped = Math.max(0, Math.min(info.pageCount - 1, index));
      if (untracked(() => pageSignal()) === clamped) return;
      pageSignal.set(clamped);
      warmAround(clamped);
      if (infoSignal()?.epub) trackEpubPage(clamped);
      else scheduleProgressSave();
    },
    stepReading,
    shiftSpread,
    shiftVisual,
    firstPage: () => {
      const visible = visiblePageList();
      if (visible.length > 0) goToPage(visible[0], { direction: -1 });
    },
    lastPage: () => {
      const visible = visiblePageList();
      if (visible.length > 0) goToPage(visible[visible.length - 1], { direction: 1 });
    },

    // Settings
    updateSettings,
    toggleDirection: () => updateSettings({ direction: settingsSignal().direction === "rtl" ? "ltr" : "rtl" }),
    rotateBy,
    rotateLeft: () => rotateBy(-90),
    rotateRight: () => rotateBy(90),
    resetRotation: () => {
      if (settingsSignal().rotation !== 0) updateSettings({ rotation: 0 });
    },
    hidePages,
    hideCurrentPage,
    unhidePage: (index: number) => updateSettings({ hiddenPages: settingsSignal().hiddenPages.filter((p) => p !== index) }),
    unhideAllPages: () => {
      if (settingsSignal().hiddenPages.length > 0) updateSettings({ hiddenPages: [] });
    },

    // Pages & files
    recordPageLoaded: (index: number, path: string, width: number, height: number) => {
      const currentPaths = pathsSignal();
      if (currentPaths[index] !== path) pathsSignal.set({ ...currentPaths, [index]: path });
      if (width > 0 && height > 0) {
        const list = sizesSignal();
        const existing = list[index];
        if (!existing || existing.width !== width || existing.height !== height) {
          const next = list.slice();
          next[index] = { width, height };
          sizesSignal.set(next);
        }
      }
    },
    exportPage,
    copyPageImage,
    revealCurrentBook: () => {
      const info = infoSignal();
      if (!info) return;
      void Comic.revealPath(info.path).catch((e) => showNotice(errorMessage(e)));
    },
    setEncoding: async (encoding: string) => {
      const book = bookSignal();
      if (!book) return;
      try {
        const info = await book.setEncoding(encoding);
        pageTextBook = null;
        pageTextCache = new Map();
        mountedBlocks.clear();
        selectionSignal.set(null);
        batch(() => {
          infoSignal.set(info);
          sizesSignal.set(info.sizes.length === info.pageCount ? info.sizes : emptySizes(info.pageCount));
          pathsSignal.set({});
          pageSignal.set(nearestVisiblePage(pageSignal(), visiblePageIndices(info.pageCount, hiddenPages()), 1));
          reloadEpochSignal.update((n) => n + 1);
        });
        nativeWarmed.clear();
        warmAround(pageSignal(), true);
        showNotice(encoding === "auto" ? "Filename encoding: Automatic" : `Filename encoding: ${encoding}`);
      } catch (e) {
        errorSignal.set(errorMessage(e));
      }
    },
    cancelPassword: () => passwordPromptSignal.set(null),
    submitPassword: async (password: string) => {
      const prompt = passwordPromptSignal();
      if (!prompt) return;
      host.sessionPasswords.set(prompt.path, password);
      passwordPromptSignal.set(null);
      await openBook(prompt.path);
    },

    // Live Text & Find
    // Text PDFs carry their own text layer on every platform; image OCR needs macOS Vision.
    // Text PDFs and EPUBs carry real text on every platform; image OCR needs macOS Vision.
    ocrEnabled: () => {
      const format = infoSignal()?.format;
      return host.liveTextEnabled() && (ocrAvailable || format === "pdf" || format === "epub");
    },
    textSelection: () => selectionSignal(),
    isTextDragging: () => textDragSignal(),
    textMarquee: () => marqueeSignal(),
    isFindOpen: () => findOpenSignal(),
    findQuery: () => findQuerySignal(),
    findHits: () => findHitsSignal(),
    findActiveIndex: () => findIndexSignal(),
    findProgress: () => findProgressSignal(),
    loadPageText,
    displayedBlocks,
    blockAtPoint,
    caretAtPoint,
    selectTextRange,
    selectWordAt,
    selectParagraphAt,
    selectBlocksInRect,
    selectBlock,
    setTextDragging: (active: boolean) => textDragSignal.set(active),
    setTextMarquee: (next: { page: number; rect: NormRect } | null) => marqueeSignal.set(next),
    clearTextSelection: () => selectionSignal.set(null),
    registerMountedText: (page: number, blocks: TextBlock[]) => mountedBlocks.set(page, blocks),
    unregisterMountedText: (page: number) => {
      mountedBlocks.delete(page);
    },
    copySelectedText: async () => {
      const sel = selectionSignal();
      if (!sel) return;
      await Clipboard.writeText(sel.text);
      showNotice("Copied selected text");
    },
    speakSelectedText: () => {
      const sel = selectionSignal();
      if (sel) Comic.speak(sel.text);
    },
    stopSpeaking: () => Comic.stopSpeaking(),
    setFindOpen: (open: boolean) => {
      if (untracked(findOpenSignal) !== open) animatePresence({ enter: motion.popover });
      findOpenSignal.set(open);
      if (!open) {
        searchToken++;
        findProgressSignal.set(null);
        findQuerySignal.set("");
      }
    },
    runFind,
    stepFind,

    /** Releases timers and cancels in-flight opens when the owning window closes. */
    dispose: () => {
      openToken++;
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = null;
      if (noticeTimer) clearTimeout(noticeTimer);
      noticeTimer = null;
      if (retypesetTimer) clearTimeout(retypesetTimer);
      retypesetTimer = null;
      if (warmTimer) clearTimeout(warmTimer);
      warmTimer = null;
      warmSeq++;
      searchToken++;
      hud.dispose();
      Comic.stopSpeaking();
    },
  };

  return store;
}

export type ReaderStore = ReturnType<typeof createReaderStore>;

/** Default store used only when a component renders outside a `<Window>` provider. */
const FALLBACK_PREFERENCES: AppPreferences = {
  constrainUpscale: false,
  swipePaging: true,
  doubleClickZoom: true,
  hideCursorFullscreen: true,
  alwaysShowHudFullscreen: false,
  loupeDiameter: 200,
  loupeZoom: 2,
  colorScheme: "system",
  readerTheme: "default",
  blurredBackground: false,
  liveText: true,
  reopenWindows: true,
  fullScreen: false,
  pageTransition: "cover",
  animatePageTurns: true,
  showPageNumber: true,
  showPageShadow: true,
  showProgressBar: false,
  controlsGradient: false,
  preloadProfile: "balanced",
  webtoonPageWidth: 100,
  webtoonPageGap: 0,
  epubFontFamily: "",
  epubFontSize: 1,
  epubLineHeight: 0,
  epubPageMargins: 28,
  epubTextAlign: "auto",
};

const fallbackHost: ReaderHost = {
  onSessionChange: () => {},
  refreshRecent: async () => {},
  sessionPasswords: new Map(),
  preferences: () => FALLBACK_PREFERENCES,
  liveTextEnabled: () => true,
  isFullScreen: () => false,
};

export const ReaderContext = context<ReaderStore>(createReaderStore(fallbackHost));

/** The reader session of the window the calling component renders in. */
export function useReader(): ReaderStore {
  return ReaderContext();
}
