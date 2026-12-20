// Per-window reader session: owns one window's open book, reader settings,
// page position, overlays, Live Text selection and Find state.

import { batch, Clipboard, context, signal, untracked } from "nsh";
import { pickSavePath } from "nsh/desktop";
import {
  Comic,
  type AppPreferences,
  type ComicBook,
  type BookInfo,
  type PageSize,
  type ReaderSettings,
  type TextBlock,
  type TextSearchHit,
} from "kmviewer-native";
import { createHudController } from "./hud";
import { buildSpreads, spreadIndexOf, visiblePageIndices } from "./spread";
import { type NormRect, rectsIntersect, rotateNormRect } from "./text";

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 5;
export const ocrAvailable = Comic.ocrAvailable();

export const DEFAULT_SETTINGS: ReaderSettings = {
  direction: "rtl",
  layout: "single",
  fit: "page",
  coverAlone: true,
  rotation: 0,
  spreadOffset: false,
  hiddenPages: [],
};

export interface TextSelection {
  page: number;
  indices: number[];
  text: string;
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
  /** Switches this store's window in or out of full screen. */
  setFullScreen: (on: boolean) => void;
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
  const errorSignal = signal<string | null>(null);
  const pageSignal = signal(0);
  const sizesSignal = signal<PageSize[]>([]);
  const pathsSignal = signal<Record<number, string>>({});
  const settingsSignal = signal<ReaderSettings>(DEFAULT_SETTINGS);
  const zoomSignal = signal(1);
  const hud = createHudController({ isFullScreen: host.isFullScreen, preferences: host.preferences });
  const goToOpenSignal = signal(false);
  const dragOverSignal = signal(false);
  const scrollRequestSignal = signal(0);
  const thumbnailsOpenSignal = signal(false);
  const loupeActiveSignal = signal(false);
  const notesOpenSignal = signal(false);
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
      doublePage: boolean,
      coverAlone: boolean,
      spreadOffset: boolean,
      hidden: Set<number>,
      rotation: number,
    ) =>
      info ? buildSpreads(info.pageCount, sizes, doublePage, coverAlone, spreadOffset, hidden, rotation) : [],
  );
  const spreadList = () => {
    const s = settingsSignal();
    return spreads(
      infoSignal(),
      sizesSignal(),
      s.layout === "double",
      s.coverAlone,
      s.spreadOffset,
      hiddenPages(),
      s.rotation,
    );
  };
  const currentSpreadIndex = () => spreadIndexOf(spreadList(), pageSignal());
  const currentSpread = () => spreadList()[currentSpreadIndex()];

  function scheduleProgressSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      persistProgressNow();
    }, 300);
  }

  function persistProgressNow() {
    const book = untracked(() => bookSignal());
    if (!book) return;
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
    noticeSignal.set(message);
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      noticeSignal.set(null);
    }, 2400);
  }

  async function openBook(pathOrUri: string) {
    const token = ++openToken;
    const normalized = Comic.pathFromUri(pathOrUri);
    flushProgressSave();
    batch(() => {
      loadingSignal.set(true);
      errorSignal.set(null);
      passwordPromptSignal.set(null);
    });
    try {
      const next = await Comic.openBook(normalized, host.sessionPasswords.get(normalized) ?? null);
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
        thumbnailsOpenSignal.set(false);
        loupeActiveSignal.set(false);
        loadingSignal.set(false);
        // Fresh epoch so every page view reloads for the new book session.
        reloadEpochSignal.update((n) => n + 1);
      });
      hud.reset();
      next.prefetch(initial);
      host.onSessionChange();
      void host.refreshRecent();
    } catch (e) {
      if (token !== openToken) return;
      const raw = errorMessage(e);
      loadingSignal.set(false);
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

  function closeBook() {
    openToken++;
    flushProgressSave();
    resetTextState();
    batch(() => {
      bookSignal.set(null);
      infoSignal.set(null);
      pageSignal.set(0);
      sizesSignal.set([]);
      pathsSignal.set({});
      zoomSignal.set(1);
      goToOpenSignal.set(false);
      thumbnailsOpenSignal.set(false);
      loupeActiveSignal.set(false);
      notesOpenSignal.set(false);
      loadingSignal.set(false);
    });
    hud.reset();
    // Never leave the welcome screen stranded in full screen.
    if (host.isFullScreen()) host.setFullScreen(false);
    host.onSessionChange();
    void host.refreshRecent();
  }

  function goToPage(index: number, options?: { keepZoom?: boolean; direction?: 1 | -1 }) {
    const info = infoSignal();
    const book = bookSignal();
    if (!info || !book) return;
    const clamped = Math.max(0, Math.min(info.pageCount - 1, Math.round(index)));
    const target = nearestVisiblePage(clamped, visiblePageList(), options?.direction ?? 1);
    batch(() => {
      pageSignal.set(target);
      scrollRequestSignal.update((n) => n + 1);
      if (!options?.keepZoom) zoomSignal.set(1);
    });
    book.prefetch(target);
    scheduleProgressSave();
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
    const list = spreadList();
    const next = currentSpreadIndex() + delta;
    if (next < 0 || next >= list.length) return;
    goToPage(list[next].pages[0], { direction: delta });
  }

  function shiftSpread(delta: 1 | -1) {
    const s = settingsSignal();
    if (s.layout !== "double") return;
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

  function selectBlocksInRect(page: number, rotation: number, rect: NormRect) {
    const blocks = mountedBlocks.get(page);
    if (!blocks) return;
    const indices: number[] = [];
    const parts: string[] = [];
    blocks.forEach((b, i) => {
      if (rectsIntersect(rect, rotateNormRect(b, rotation))) {
        indices.push(i);
        parts.push(b.text);
      }
    });
    selectionSignal.set(indices.length > 0 ? { page, indices, text: parts.join("\n") } : null);
  }

  function selectBlock(page: number, index: number) {
    const block = mountedBlocks.get(page)?.[index];
    if (!block) return;
    selectionSignal.set({ page, indices: [index], text: block.text });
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
    isLoading: () => loadingSignal(),
    loadError: () => errorSignal(),
    currentPage: () => pageSignal(),
    pageSizes: () => sizesSignal(),
    loadedPaths: () => pathsSignal(),
    settings: () => settingsSignal(),
    zoom: () => zoomSignal(),
    hud,
    isGoToOpen: () => goToOpenSignal(),
    isDragOver: () => dragOverSignal(),
    scrollRequest: () => scrollRequestSignal(),
    isThumbnailsOpen: () => thumbnailsOpenSignal(),
    isLoupeActive: () => loupeActiveSignal(),
    isNotesOpen: () => notesOpenSignal(),
    passwordPrompt: () => passwordPromptSignal(),
    notice: () => noticeSignal(),
    reloadEpoch: () => reloadEpochSignal(),
    hiddenPageSet: hiddenPages,
    visiblePages: visiblePageList,
    spreads: spreadList,
    currentSpreadIndex,
    currentSpread,
    knownPagePath: (index: number) => pathsSignal()[index],

    // Chrome & overlays
    setDragOver: (over: boolean) => dragOverSignal.set(over),
    setGoToOpen: (open: boolean) => goToOpenSignal.set(open),
    setThumbnailsOpen: (open: boolean) => thumbnailsOpenSignal.set(open),
    toggleThumbnails: () => thumbnailsOpenSignal.update((v) => !v),
    setLoupeActive: (active: boolean) => loupeActiveSignal.set(active),
    toggleLoupe: () => loupeActiveSignal.update((v) => !v),
    setNotesOpen: (open: boolean) => notesOpenSignal.set(open),
    clearError: () => errorSignal.set(null),
    showNotice,
    flushProgressSave,

    // Zoom
    setZoom: (next: number) => zoomSignal.set(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next))),
    zoomIn: () => store.setZoom(zoomSignal() * 1.25),
    zoomOut: () => store.setZoom(zoomSignal() / 1.25),
    resetZoom: () => zoomSignal.set(1),

    // Book lifecycle & navigation
    openBook,
    closeBook,
    goToPage,
    setPageFromScroll: (index: number) => {
      const info = infoSignal();
      if (!info) return;
      const clamped = Math.max(0, Math.min(info.pageCount - 1, index));
      if (untracked(() => pageSignal()) === clamped) return;
      pageSignal.set(clamped);
      scheduleProgressSave();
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
        book.prefetch(pageSignal());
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
    ocrEnabled: () => host.liveTextEnabled() && (ocrAvailable || infoSignal()?.format === "pdf"),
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
      findOpenSignal.set(open);
      if (!open) {
        searchToken++;
        findProgressSignal.set(null);
        findQuerySignal.set("");
      }
    },
    runFind,
    stepFind,

    /** Releases timers when the owning window closes. */
    dispose: () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = null;
      if (noticeTimer) clearTimeout(noticeTimer);
      noticeTimer = null;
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
  hideCursorFullscreen: true,
  alwaysShowHudFullscreen: false,
  loupeDiameter: 200,
  loupeZoom: 2,
  backgroundStyle: "dark",
  liveText: true,
  reopenWindows: true,
  epubTheme: "night",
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
  setFullScreen: () => {},
};

export const ReaderContext = context<ReaderStore>(createReaderStore(fallbackHost));

/** The reader session of the window the calling component renders in. */
export function useReader(): ReaderStore {
  return ReaderContext();
}
