// App-level store: recent books, preferences, new-book defaults, the Settings
// dialog, and the list of reader windows (each owning its own `ReaderStore`).

import { batch, signal } from "nsh";
import { Window } from "nsh/desktop";
import { Comic, type AppPreferences, type ReaderSettings, type RecentBook } from "kmviewer-native";
import { createReaderStore, DEFAULT_SETTINGS, type ReaderStore } from "./reader";

export const DEFAULT_PREFERENCES: AppPreferences = {
  constrainUpscale: false,
  swipePaging: true,
  edgeClickPaging: true,
  doubleClickZoom: true,
  hideCursorFullscreen: true,
  alwaysShowHudFullscreen: false,
  loupeDiameter: 200,
  loupeZoom: 2,
  backgroundStyle: "dark",
  liveText: true,
  reopenWindows: true,
  pageTransition: "cover",
  animatePageTurns: true,
  showPageNumber: true,
  showPageShadow: true,
  showProgressBar: false,
  controlsGradient: false,
  spaceKeyAction: "nextPage",
  preloadProfile: "balanced",
  webtoonPageWidth: 100,
  webtoonPageGap: 0,
  epubTheme: "night",
  epubFontFamily: "",
  epubFontSize: 1,
  epubLineHeight: 0,
  epubPageMargins: 28,
  epubTextAlign: "auto",
};

export interface ReaderWindowSpec {
  id: string;
  /** Book to open when the window first appears (`null`: welcome screen). */
  path: string | null;
}

const recentSignal = signal<RecentBook[]>([]);
const preferencesSignal = signal<AppPreferences>(DEFAULT_PREFERENCES);
const defaultSettingsSignal = signal<ReaderSettings>(DEFAULT_SETTINGS);
const settingsWindowSignal = signal<string | null>(null);
// Declared synchronously so the first frame owns `<Window id="main">` instead
// of letting the runtime create an implicit main window.
const windowsSignal = signal<ReaderWindowSpec[]>([{ id: "main", path: null }]);
const activeWindowSignal = signal("main");
const readySignal = signal(false);

const stores = new Map<string, ReaderStore>();
const sessionPasswords = new Map<string, string>();
let nextWindowSeq = 1;
let sessionTimer: ReturnType<typeof setTimeout> | null = null;

export const recentBooks = () => recentSignal();
export const preferences = () => preferencesSignal();
export const defaultSettings = () => defaultSettingsSignal();
export const readerWindows = () => windowsSignal();
export const isAppReady = () => readySignal();
export const activeWindowId = () => activeWindowSignal();
export const isSettingsOpenFor = (id: string) => settingsWindowSignal() === id;

export function setActiveWindow(id: string) {
  if (windowsSignal().some((w) => w.id === id)) activeWindowSignal.set(id);
}

export function setSettingsOpen(open: boolean) {
  settingsWindowSignal.set(open ? activeWindowSignal() : null);
}

/** Menu target while no reader window is open; never inserted into `stores`. */
let idleReader: ReaderStore | null = null;

/** The reader session of the focused window (or the first open one). */
export function activeReader(): ReaderStore {
  const list = windowsSignal();
  const active = stores.get(activeWindowSignal());
  if (active && list.some((w) => w.id === activeWindowSignal())) return active;
  const first = list[0] ? stores.get(list[0].id) : undefined;
  if (first) return first;
  idleReader ??= createReaderStore({
    onSessionChange: () => {},
    refreshRecent,
    sessionPasswords,
    preferences: () => preferencesSignal(),
    liveTextEnabled: () => preferencesSignal().liveText,
    isFullScreen: () => false,
    setFullScreen: () => {},
  });
  return idleReader;
}

/** Returns (creating on first use) the reader session for window `id`. */
export function getReaderStore(id: string): ReaderStore {
  let store = stores.get(id);
  if (!store) {
    store = createReaderStore({
      onSessionChange: scheduleSessionSave,
      refreshRecent,
      sessionPasswords,
      preferences: () => preferencesSignal(),
      liveTextEnabled: () => preferencesSignal().liveText,
      isFullScreen: () => Window.get(id)?.state()?.mode === "fullScreen",
      setFullScreen: (on) => Window.get(id)?.setMode(on ? "fullScreen" : "normal"),
    });
    stores.set(id, store);
  }
  return store;
}

function newWindowId(): string {
  let id = `book-${nextWindowSeq++}`;
  while (stores.has(id) || windowsSignal().some((w) => w.id === id)) {
    id = `book-${nextWindowSeq++}`;
  }
  return id;
}

/** Opens a fresh window (welcome screen, or `path` when given) and focuses it. */
export function openNewWindow(path: string | null = null): string {
  const id = newWindowId();
  batch(() => {
    windowsSignal.set([...windowsSignal(), { id, path }]);
    activeWindowSignal.set(id);
  });
  return id;
}

/** Opens `path` in the window already showing it, else in the focused empty
 * window, else in a new window. */
export function openInPreferredWindow(pathOrUri: string) {
  const path = Comic.pathFromUri(pathOrUri);
  for (const w of windowsSignal()) {
    const store = stores.get(w.id);
    if (store?.bookInfo()?.path === path) {
      setActiveWindow(w.id);
      Window.get(w.id)?.focus();
      return;
    }
  }
  const list = windowsSignal();
  const current = list.find((w) => w.id === activeWindowSignal()) ?? list[0];
  if (current) {
    const store = getReaderStore(current.id);
    if (!store.currentBook() && !store.isLoading()) {
      setActiveWindow(current.id);
      void store.openBook(path);
      return;
    }
  }
  openNewWindow(path);
}

/** Marks a window's starting book as opened so closing the book later does
 * not re-save it as part of the session. */
export function clearWindowInitialPath(id: string) {
  const list = windowsSignal();
  const idx = list.findIndex((w) => w.id === id);
  if (idx < 0 || list[idx].path === null) return;
  const next = list.slice();
  next[idx] = { ...next[idx], path: null };
  windowsSignal.set(next);
}

/** Closes window `id`, saving its progress and updating the saved session. */
export function closeReaderWindow(id: string) {
  const store = stores.get(id);
  store?.flushProgressSave();
  store?.dispose();
  stores.delete(id);
  const next = windowsSignal().filter((w) => w.id !== id);
  batch(() => {
    windowsSignal.set(next);
    if (activeWindowSignal() === id && next[0]) activeWindowSignal.set(next[0].id);
  });
  scheduleSessionSave();
}

/** Handles a Dock reopen / second launch with no files: show a window. */
export function reopenMainWindow() {
  const list = windowsSignal();
  if (list.length === 0) {
    batch(() => {
      windowsSignal.set([{ id: "main", path: null }]);
      activeWindowSignal.set("main");
    });
    return;
  }
  const target = list.find((w) => w.id === activeWindowSignal()) ?? list[0];
  Window.get(target.id)?.focus();
}

function sessionPaths(): string[] {
  const out: string[] = [];
  for (const w of windowsSignal()) {
    const path = stores.get(w.id)?.bookInfo()?.path ?? w.path;
    if (path && !out.includes(path)) out.push(path);
  }
  return out;
}

function scheduleSessionSave() {
  if (!readySignal()) return;
  if (sessionTimer) clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => {
    sessionTimer = null;
    void Comic.saveOpenBooks(sessionPaths()).catch(() => {});
  }, 250);
}

/** Saves every window's reading progress and the open-book list (on quit). */
export function flushAllSessions() {
  if (sessionTimer) {
    clearTimeout(sessionTimer);
    sessionTimer = null;
  }
  for (const store of stores.values()) store.flushProgressSave();
  if (readySignal()) void Comic.saveOpenBooks(sessionPaths()).catch(() => {});
}

/** Loads preferences and restores the previous session's windows (or opens the
 * main welcome window). Resolves once the initial windows are declared. */
export async function bootstrapApp() {
  await Promise.all([refreshRecent(), loadPreferences()]);
  let restored: string[] = [];
  if (preferencesSignal().reopenWindows) {
    restored = await Comic.openBooks().catch(() => []);
  }
  batch(() => {
    if (restored.length > 0) {
      windowsSignal.set([
        { id: "main", path: restored[0] },
        ...restored.slice(1).map((path) => ({ id: newWindowId(), path })),
      ]);
    }
    activeWindowSignal.set("main");
    readySignal.set(true);
  });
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
    if (path) openInPreferredWindow(path);
  } catch (e) {
    activeReader().showNotice(e instanceof Error ? e.message : String(e));
  }
}

export async function pickAndOpenFolder() {
  try {
    const path = await Comic.pickFolder();
    if (path) openInPreferredWindow(path);
  } catch (e) {
    activeReader().showNotice(e instanceof Error ? e.message : String(e));
  }
}
