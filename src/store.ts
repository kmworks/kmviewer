// App store: owns the open book, reader settings, page position, preferences and recents.

import { batch, computed, signal, untracked } from "nsh";
import { pickSavePath, revealPath } from "nsh/desktop";
import {
  Comic,
  ComicBook,
  type AppPreferences,
  type BookInfo,
  type PageSize,
  type ReaderSettings,
  type RecentBook,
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

export const DEFAULT_PREFERENCES: AppPreferences = {
  constrainUpscale: false,
  swipePaging: true,
  hideCursorFullscreen: true,
  alwaysShowHudFullscreen: false,
  loupeDiameter: 200,
  loupeZoom: 2,
  backgroundStyle: "dark",
  liveText: true,
  reopenWindows: true,
};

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
const recentSignal = signal<RecentBook[]>([]);
const dragOverSignal = signal(false);
const scrollRequestSignal = signal(0);
const preferencesSignal = signal<AppPreferences>(DEFAULT_PREFERENCES);
const defaultSettingsSignal = signal<ReaderSettings>(DEFAULT_SETTINGS);
const settingsOpenSignal = signal(false);
const thumbnailsOpenSignal = signal(false);
const loupeActiveSignal = signal(false);
const notesOpenSignal = signal(false);
const passwordPromptSignal = signal<{ path: string; name: string; error: string | null } | null>(null);
const noticeSignal = signal<string | null>(null);
// Bumped when cached page paths become invalid (filename encoding change).
const reloadEpochSignal = signal(0);

let openToken = 0;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let noticeTimer: ReturnType<typeof setTimeout> | null = null;
// Passwords live only for this app run, keyed by normalized path.
const sessionPasswords = new Map<string, string>();

export const currentBook = () => bookSignal();
export const bookInfo = () => infoSignal();
export const isLoading = () => loadingSignal();
export const loadError = () => errorSignal();
export const currentPage = () => pageSignal();
export const pageSizes = () => sizesSignal();
export const loadedPaths = () => pathsSignal();
export const settings = () => settingsSignal();
export const zoom = () => zoomSignal();
export const hudVisible = () => hudSignal() || hudPinnedSignal();
export const isHudPinned = () => hudPinnedSignal();
export const isGoToOpen = () => goToOpenSignal();
export const recentBooks = () => recentSignal();
export const isDragOver = () => dragOverSignal();
export const scrollRequest = () => scrollRequestSignal();
export const preferences = () => preferencesSignal();
export const defaultSettings = () => defaultSettingsSignal();
export const isSettingsOpen = () => settingsOpenSignal();
export const isThumbnailsOpen = () => thumbnailsOpenSignal();
export const isLoupeActive = () => loupeActiveSignal();
export const isNotesOpen = () => notesOpenSignal();
export const passwordPrompt = () => passwordPromptSignal();
export const notice = () => noticeSignal();
export const reloadEpoch = () => reloadEpochSignal();

export const hiddenPageSet = computed(() => new Set(settingsSignal().hiddenPages));

export const visiblePages = computed(() => {
  const info = infoSignal();
  if (!info) return [];
  return visiblePageIndices(info.pageCount, hiddenPageSet());
});

export const spreads = computed(() => {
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

export const currentSpreadIndex = computed(() => spreadIndexOf(spreads(), pageSignal()));
export const currentSpread = computed(() => spreads()[currentSpreadIndex()]);

export function setHudVisible(visible: boolean) {
  hudSignal.set(visible);
}

export function toggleHud() {
  hudSignal.update((v) => !v);
}

export function setHudPinned(pinned: boolean) {
  hudPinnedSignal.set(pinned);
}

export function setDragOver(over: boolean) {
  dragOverSignal.set(over);
}

export function setGoToOpen(open: boolean) {
  goToOpenSignal.set(open);
}

export function setSettingsOpen(open: boolean) {
  settingsOpenSignal.set(open);
}

export function setThumbnailsOpen(open: boolean) {
  thumbnailsOpenSignal.set(open);
}

export function toggleThumbnails() {
  thumbnailsOpenSignal.update((v) => !v);
}

export function setLoupeActive(active: boolean) {
  loupeActiveSignal.set(active);
}

export function toggleLoupe() {
  loupeActiveSignal.update((v) => !v);
}

export function setNotesOpen(open: boolean) {
  notesOpenSignal.set(open);
}

export function clearError() {
  errorSignal.set(null);
}

/** Shows a brief status message over the reader. */
export function showNotice(message: string) {
  noticeSignal.set(message);
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    noticeTimer = null;
    noticeSignal.set(null);
  }, 2400);
}

export function cancelPassword() {
  passwordPromptSignal.set(null);
}

export async function submitPassword(password: string) {
  const prompt = passwordPromptSignal();
  if (!prompt) return;
  sessionPasswords.set(prompt.path, password);
  passwordPromptSignal.set(null);
  await openBook(prompt.path);
}

export function setZoom(next: number) {
  zoomSignal.set(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next)));
}

export function zoomIn() {
  setZoom(zoomSignal() * 1.25);
}

export function zoomOut() {
  setZoom(zoomSignal() / 1.25);
}

export function resetZoom() {
  zoomSignal.set(1);
}

export async function refreshRecent() {
  try {
    recentSignal.set(await Comic.recentBooks());
  } catch {
    recentSignal.set([]);
  }
}

export async function removeRecent(path: string) {
  await Comic.removeRecent(path).catch(() => {});
  await refreshRecent();
}

export async function loadPreferences() {
  try {
    const [prefs, defaults] = await Promise.all([Comic.preferences(), Comic.defaultSettings()]);
    batch(() => {
      preferencesSignal.set(prefs);
      defaultSettingsSignal.set(defaults);
    });
  } catch {
    // Keep built-in defaults when the store cannot be read.
  }
}

export function updatePreferences(patch: Partial<AppPreferences>) {
  const next = { ...preferencesSignal(), ...patch };
  preferencesSignal.set(next);
  void Comic.savePreferences(next).catch(() => {});
}

export function updateDefaultSettings(patch: Partial<ReaderSettings>) {
  const next = { ...defaultSettingsSignal(), ...patch };
  defaultSettingsSignal.set(next);
  void Comic.saveDefaultSettings(next).catch(() => {});
}

export function resetAllSettings() {
  batch(() => {
    preferencesSignal.set(DEFAULT_PREFERENCES);
    defaultSettingsSignal.set(DEFAULT_SETTINGS);
  });
  void Comic.savePreferences(DEFAULT_PREFERENCES).catch(() => {});
  void Comic.saveDefaultSettings(DEFAULT_SETTINGS).catch(() => {});
}

export async function pickAndOpenFile() {
  try {
    const path = await Comic.pickFile();
    if (path) await openBook(path);
  } catch (e) {
    errorSignal.set(errorMessage(e));
  }
}

export async function pickAndOpenFolder() {
  try {
    const path = await Comic.pickFolder();
    if (path) await openBook(path);
  } catch (e) {
    errorSignal.set(errorMessage(e));
  }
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

export async function openBook(pathOrUri: string) {
  const token = ++openToken;
  const normalized = Comic.pathFromUri(pathOrUri);
  flushProgressSave();
  batch(() => {
    loadingSignal.set(true);
    errorSignal.set(null);
    passwordPromptSignal.set(null);
  });
  try {
    const next = await Comic.openBook(normalized, sessionPasswords.get(normalized) ?? null);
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
    void refreshRecent();
  } catch (e) {
    if (token !== openToken) return;
    const raw = errorMessage(e);
    loadingSignal.set(false);
    if (raw.includes("ERR_PASSWORD_REQUIRED") || raw.includes("ERR_INVALID_PASSWORD")) {
      if (raw.includes("ERR_INVALID_PASSWORD")) sessionPasswords.delete(normalized);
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

export function closeBook() {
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
  void refreshRecent();
}

function fileNameOf(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function directoryOf(path: string): string {
  const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return idx > 0 ? path.slice(0, idx) : "";
}

/** Saves one page's original image file where the user chooses. */
export async function exportPage(index: number) {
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

/** Puts one page's image on the system clipboard. */
export async function copyPageImage(index: number) {
  const book = bookSignal();
  if (!book) return;
  try {
    await book.copyPage(index);
    showNotice(`Copied page ${index + 1} to clipboard`);
  } catch (e) {
    errorSignal.set(errorMessage(e));
  }
}

/** Reveals the open book's file or folder in the system file manager. */
export function revealCurrentBook() {
  const info = infoSignal();
  if (!info) return;
  void revealPath(info.path).catch(() => {});
}

/** Re-reads archive entry names with another filename encoding. */
export async function setEncoding(encoding: string) {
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
}

export function goToPage(index: number, options?: { keepZoom?: boolean; direction?: 1 | -1 }) {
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

/** Records the page now visible while the user scrolls continuously, without
 * issuing a programmatic scroll back. */
export function setPageFromScroll(index: number) {
  const info = infoSignal();
  if (!info) return;
  const clamped = Math.max(0, Math.min(info.pageCount - 1, index));
  if (untracked(() => pageSignal()) === clamped) return;
  pageSignal.set(clamped);
  scheduleProgressSave();
}

/** Moves forward (`1`) or backward (`-1`) in reading order: by spread in
 * paged modes, by page in continuous mode. */
export function stepReading(delta: 1 | -1) {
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

/** Moves a single page in reading order in double-page mode, flipping the
 * spread pairing so misaligned spreads line up. */
export function shiftSpread(delta: 1 | -1) {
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

/** Moves one page left or right on screen, following the reading direction. */
export function shiftVisual(side: "left" | "right") {
  const rtl = settingsSignal().direction === "rtl";
  const forward = rtl ? side === "left" : side === "right";
  shiftSpread(forward ? 1 : -1);
}

export function firstPage() {
  const visible = visiblePages();
  if (visible.length > 0) goToPage(visible[0], { direction: -1 });
}

export function lastPage() {
  const visible = visiblePages();
  if (visible.length > 0) goToPage(visible[visible.length - 1], { direction: 1 });
}

export function updateSettings(patch: Partial<ReaderSettings>) {
  const next = { ...settingsSignal(), ...patch };
  settingsSignal.set(next);
  if (patch.layout === "continuous") zoomSignal.set(1);
  scheduleProgressSave();
}

export function toggleDirection() {
  updateSettings({ direction: settingsSignal().direction === "rtl" ? "ltr" : "rtl" });
}

export function rotateBy(degrees: number) {
  const current = settingsSignal().rotation;
  updateSettings({ rotation: (((current + degrees) % 360) + 360) % 360 });
}

export function rotateLeft() {
  rotateBy(-90);
}

export function rotateRight() {
  rotateBy(90);
}

export function resetRotation() {
  if (settingsSignal().rotation !== 0) updateSettings({ rotation: 0 });
}

/** Hides pages from reading order; at least one page always stays visible. */
export function hidePages(indices: readonly number[]) {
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

/** Hides the current page (first page of the current spread in double mode). */
export function hideCurrentPage() {
  const anchor = currentSpread()?.pages[0] ?? pageSignal();
  const before = visiblePages().length;
  hidePages([anchor]);
  if (visiblePages().length < before) showNotice(`Hid page ${anchor + 1} · undo in Thumbnail Overview`);
  else showNotice("Cannot hide the last visible page");
}

export function unhidePage(index: number) {
  updateSettings({ hiddenPages: settingsSignal().hiddenPages.filter((p) => p !== index) });
}

export function unhideAllPages() {
  if (settingsSignal().hiddenPages.length > 0) updateSettings({ hiddenPages: [] });
}

export function recordPageLoaded(index: number, path: string, width: number, height: number) {
  const currentPaths = pathsSignal();
  if (currentPaths[index] !== path) {
    pathsSignal.set({ ...currentPaths, [index]: path });
  }
  if (width > 0 && height > 0) {
    const list = sizesSignal();
    const existing = list[index];
    if (!existing || existing.width !== width || existing.height !== height) {
      const next = list.slice();
      next[index] = { width, height };
      sizesSignal.set(next);
    }
  }
}

export function knownPagePath(index: number): string | undefined {
  return pathsSignal()[index];
}

function scheduleProgressSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    persistProgressNow();
  }, 300);
}

export function flushProgressSave() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  persistProgressNow();
}

function persistProgressNow() {
  const book = untracked(() => bookSignal());
  if (!book) return;
  const page = untracked(() => pageSignal());
  const current = untracked(() => settingsSignal());
  void book.saveProgress(page, current).then(
    () => void refreshRecent(),
    () => {},
  );
}

function emptySizes(count: number): PageSize[] {
  return Array.from({ length: count }, () => ({ width: 0, height: 0 }));
}

function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
