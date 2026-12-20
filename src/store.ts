// App store: owns the open book, reader settings, page position and recents.

import { batch, computed, signal, untracked } from "nsh";
import {
  Comic,
  ComicBook,
  type BookInfo,
  type PageSize,
  type ReaderSettings,
  type RecentBook,
} from "kmviewer-native";
import { buildSpreads, spreadIndexOf } from "./spread";

const DEFAULT_SETTINGS: ReaderSettings = {
  direction: "rtl",
  layout: "single",
  fit: "page",
  coverAlone: true,
  rotation: 0,
  spreadOffset: false,
  hiddenPages: [],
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

let openToken = 0;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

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

export const spreads = computed(() => {
  const info = infoSignal();
  const s = settingsSignal();
  if (!info) return [];
  return buildSpreads(info.pageCount, sizesSignal(), s.layout === "double", s.coverAlone);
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

export function clearError() {
  errorSignal.set(null);
}

export function setZoom(next: number) {
  zoomSignal.set(Math.min(5, Math.max(1, next)));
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

export async function openBook(pathOrUri: string) {
  const token = ++openToken;
  flushProgressSave();
  loadingSignal.set(true);
  errorSignal.set(null);
  try {
    const next = await Comic.openBook(pathOrUri);
    if (token !== openToken) {
      next.dispose();
      return;
    }
    const info = next.info;
    // In-flight async calls hold the previous instance alive until they finish;
    // QuickJS's collector frees it afterwards.
    batch(() => {
      bookSignal.set(next);
      infoSignal.set(info);
      pageSignal.set(Math.min(info.initialPage, Math.max(0, info.pageCount - 1)));
      sizesSignal.set(info.sizes.length === info.pageCount ? info.sizes : emptySizes(info.pageCount));
      pathsSignal.set(info.coverPath ? { 0: info.coverPath } : {});
      settingsSignal.set(info.settings);
      zoomSignal.set(1);
      hudSignal.set(true);
      loadingSignal.set(false);
    });
    next.prefetch(info.initialPage);
    void refreshRecent();
  } catch (e) {
    if (token !== openToken) return;
    loadingSignal.set(false);
    errorSignal.set(errorMessage(e));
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
    loadingSignal.set(false);
  });
  void refreshRecent();
}

export function goToPage(index: number, options?: { keepZoom?: boolean }) {
  const info = infoSignal();
  const book = bookSignal();
  if (!info || !book) return;
  const clamped = Math.max(0, Math.min(info.pageCount - 1, Math.round(index)));
  batch(() => {
    pageSignal.set(clamped);
    scrollRequestSignal.update((n) => n + 1);
    if (!options?.keepZoom) zoomSignal.set(1);
  });
  book.prefetch(clamped);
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
  if (settingsSignal().layout === "continuous") {
    goToPage(pageSignal() + delta);
    return;
  }
  const list = spreads();
  const next = currentSpreadIndex() + delta;
  if (next < 0 || next >= list.length) return;
  goToPage(list[next].pages[0]);
}

export function firstPage() {
  goToPage(0);
}

export function lastPage() {
  const info = infoSignal();
  if (info) goToPage(info.pageCount - 1);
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
