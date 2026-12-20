// Per-window reader session: owns one window's open book, reader settings,
// page position, overlays, Live Text selection and Find state.

import { batch, computed, context, signal, untracked } from "nsh";
import { pickSavePath, revealPath } from "nsh/desktop";
import {
  Comic,
  type ComicBook,
  type BookInfo,
  type PageSize,
  type ReaderSettings,
} from "kmviewer-native";
import { buildSpreads, spreadIndexOf, visiblePageIndices } from "./spread";

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 5;

export const DEFAULT_SETTINGS: ReaderSettings = {
  direction: "rtl",
  layout: "single",
  fit: "page",
  coverAlone: true,
  rotation: 0,
  spreadOffset: false,
  hiddenPages: [],
};

export interface ReaderHost {
  /** Called after a book opens or closes so the app can persist the session. */
  onSessionChange: () => void;
  refreshRecent: () => Promise<void>;
  /** Archive passwords remembered for this app run, shared across windows. */
  sessionPasswords: Map<string, string>;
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
  const hudSignal = signal(true);
  const hudPinnedSignal = signal(false);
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


  let openToken = 0;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;

  const hiddenPageSet = computed(() => new Set(settingsSignal().hiddenPages));
  const visiblePages = computed(() => {
    const info = infoSignal();
    if (!info) return [];
    return visiblePageIndices(info.pageCount, hiddenPageSet());
  });
  const spreads = computed(() => {
    const info = infoSignal();
    const s = settingsSignal();
    if (!info) return [];
    return buildSpreads(
      info.pageCount,
      sizesSignal(),
      s.layout === "double",
      s.coverAlone,
      s.spreadOffset,
      hiddenPageSet(),
      s.rotation,
    );
  });
  const currentSpreadIndex = computed(() => spreadIndexOf(spreads(), pageSignal()));
  const currentSpread = computed(() => spreads()[currentSpreadIndex()]);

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
        hudSignal.set(true);
        thumbnailsOpenSignal.set(false);
        loupeActiveSignal.set(false);
        loadingSignal.set(false);
      });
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
    batch(() => {
      bookSignal.set(null);
      infoSignal.set(null);
      pageSignal.set(0);
      sizesSignal.set([]);
      pathsSignal.set({});
      zoomSignal.set(1);
      hudSignal.set(true);
      goToOpenSignal.set(false);
      thumbnailsOpenSignal.set(false);
      loupeActiveSignal.set(false);
      notesOpenSignal.set(false);
      loadingSignal.set(false);
    });
    host.onSessionChange();
    void host.refreshRecent();
  }

  function goToPage(index: number, options?: { keepZoom?: boolean; direction?: 1 | -1 }) {
    const info = infoSignal();
    const book = bookSignal();
    if (!info || !book) return;
    const clamped = Math.max(0, Math.min(info.pageCount - 1, Math.round(index)));
    const target = nearestVisiblePage(clamped, visiblePages(), options?.direction ?? 1);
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
    const visible = visiblePages();
    if (visible.length === 0) return;
    if (settingsSignal().layout === "continuous") {
      const pos = Math.max(0, visible.indexOf(pageSignal()));
      const next = visible[pos + delta];
      if (next !== undefined) goToPage(next, { direction: delta });
      return;
    }
    const list = spreads();
    const next = currentSpreadIndex() + delta;
    if (next < 0 || next >= list.length) return;
    goToPage(list[next].pages[0], { direction: delta });
  }

  function shiftSpread(delta: 1 | -1) {
    const s = settingsSignal();
    if (s.layout !== "double") return;
    const visible = visiblePages();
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
    const before = visiblePages().length;
    hidePages([anchor]);
    if (visiblePages().length < before) showNotice(`Hid page ${anchor + 1} · undo in Thumbnail Overview`);
    else showNotice("Cannot hide the last visible page");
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
    hudVisible: () => hudSignal() || hudPinnedSignal(),
    isHudPinned: () => hudPinnedSignal(),
    isGoToOpen: () => goToOpenSignal(),
    isDragOver: () => dragOverSignal(),
    scrollRequest: () => scrollRequestSignal(),
    isThumbnailsOpen: () => thumbnailsOpenSignal(),
    isLoupeActive: () => loupeActiveSignal(),
    isNotesOpen: () => notesOpenSignal(),
    passwordPrompt: () => passwordPromptSignal(),
    notice: () => noticeSignal(),
    reloadEpoch: () => reloadEpochSignal(),
    hiddenPageSet,
    visiblePages,
    spreads,
    currentSpreadIndex,
    currentSpread,
    knownPagePath: (index: number) => pathsSignal()[index],

    // Chrome & overlays
    setHudVisible: (visible: boolean) => hudSignal.set(visible),
    toggleHud: () => hudSignal.update((v) => !v),
    setHudPinned: (pinned: boolean) => hudPinnedSignal.set(pinned),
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
      const visible = visiblePages();
      if (visible.length > 0) goToPage(visible[0], { direction: -1 });
    },
    lastPage: () => {
      const visible = visiblePages();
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
      if (info) void revealPath(info.path).catch(() => {});
    },
    setEncoding: async (encoding: string) => {
      const book = bookSignal();
      if (!book) return;
      try {
        const info = await book.setEncoding(encoding);
        batch(() => {
          infoSignal.set(info);
          sizesSignal.set(info.sizes.length === info.pageCount ? info.sizes : emptySizes(info.pageCount));
          pathsSignal.set({});
          pageSignal.set(nearestVisiblePage(pageSignal(), visiblePageIndices(info.pageCount, hiddenPageSet()), 1));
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

  };

  return store;
}

export type ReaderStore = ReturnType<typeof createReaderStore>;

/** Default store used only when a component renders outside a `<Window>` provider. */
const fallbackHost: ReaderHost = {
  onSessionChange: () => {},
  refreshRecent: async () => {},
  sessionPasswords: new Map(),
};

export const ReaderContext = context<ReaderStore>(createReaderStore(fallbackHost));

/** The reader session of the window the calling component renders in. */
export function useReader(): ReaderStore {
  return ReaderContext();
}
