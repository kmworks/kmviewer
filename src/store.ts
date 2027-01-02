// App-level store: recent books, preferences, new-book defaults, the Settings
// dialog, and the list of reader windows (each owning its own `ReaderStore`).

import { batch, setColorScheme, signal } from "nsh";
import { Application, Window } from "nsh/desktop";
import { Comic, type AppPreferences, type ReaderSettings, type RecentBook } from "kmviewer-native";
import { createReaderStore, DEFAULT_SETTINGS, type ReaderStore } from "./reader";

export const DEFAULT_PREFERENCES: AppPreferences = {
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

export interface ReaderWindowSpec {
  id: string;
  /** Book to open when the window first appears (`null`: lightweight placeholder). */
  path: string | null;
}

export function resolveLaunchPath(arg: string, cwd: string): string {
  if (arg.startsWith("/") || arg.startsWith("file:") || /^[a-zA-Z]:[\\/]/.test(arg)) return arg;
  if (!cwd) return arg;
  return `${cwd.replace(/[\\/]$/, "")}/${arg}`;
}

function launchFilePath(): string | null {
  const launch = Application.launch();
  const arg = launch.args.find((a) => !a.startsWith("-"));
  return arg ? resolveLaunchPath(arg, launch.cwd) : null;
}

const recentSignal = signal<RecentBook[]>([]);
const preferencesSignal = signal<AppPreferences>(DEFAULT_PREFERENCES);
const defaultSettingsSignal = signal<ReaderSettings>(DEFAULT_SETTINGS);
const settingsWindowSignal = signal<string | null>(null);
// Declared synchronously so the first frame owns `<Window id="main">` instead
// of letting the runtime create an implicit main window.
const windowsSignal = signal<ReaderWindowSpec[]>([{ id: "main", path: launchFilePath() }]);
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
  if (!open) {
    settingsWindowSignal.set(null);
    return;
  }
  const id = windowsSignal().length > 0 ? activeWindowSignal() : openNewWindow();
  settingsWindowSignal.set(id);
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

/** Opens a fresh window (a lightweight placeholder, or `path` when given) and focuses it. */
export function openNewWindow(path: string | null = null): string {
  const id = newWindowId();
  batch(() => {
    windowsSignal.set([...windowsSignal(), { id, path }]);
    activeWindowSignal.set(id);
  });
  return id;
}

/** Opens `path` in the window already showing (or opening) it, else in the
 * focused empty placeholder window, else in a new window. */
export function openInPreferredWindow(pathOrUri: string) {
  const path = Comic.pathFromUri(pathOrUri);
  for (const w of windowsSignal()) {
    const store = stores.get(w.id);
    if (
      w.path === path ||
      store?.bookInfo()?.path === path ||
      store?.openingPath() === path ||
      store?.passwordPrompt()?.path === path
    ) {
      setActiveWindow(w.id);
      Window.get(w.id)?.focus();
      return;
    }
  }
  const list = windowsSignal();
  const current = list.find((w) => w.id === activeWindowSignal()) ?? list[0];
  if (current && current.path === null) {
    const store = getReaderStore(current.id);
    if (!store.currentBook() && !store.isLoading()) {
      setActiveWindow(current.id);
      Window.get(current.id)?.focus();
      void store.openBook(path);
      return;
    }
  }
  openNewWindow(path);
}

/** Marks a window's starting book as opened so closing the window later does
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
    if (settingsWindowSignal() === id) settingsWindowSignal.set(null);
  });
  scheduleSessionSave();
}

/** Handles a Dock reopen / second launch with no files: show a lightweight
 * placeholder window, or focus the active one. */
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

/** Loads preferences and restores the previous session's windows (or leaves the
 * main lightweight placeholder window). Resolves once the initial windows are declared. */
export async function bootstrapApp() {
  await Promise.all([refreshRecent(), loadPreferences()]);
  syncColorScheme(preferencesSignal());
  let restored: string[] = [];
  if (preferencesSignal().reopenWindows) {
    restored = await Comic.openBooks().catch(() => []);
  }
  batch(() => {
    if (restored.length > 0) {
      const current = windowsSignal();
      const extra = restored.filter((p) => !current.some((w) => w.path === p));
      if (current[0]?.path === null && extra.length > 0) {
        windowsSignal.set([
          { id: "main", path: extra[0] },
          ...extra.slice(1).map((path) => ({ id: newWindowId(), path })),
        ]);
      } else if (extra.length > 0) {
        windowsSignal.set([...current, ...extra.map((path) => ({ id: newWindowId(), path }))]);
      }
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

/** Applies the user's app-wide color scheme (`system`, `light` or `dark`) so
 * the placeholder window, HUD glass, sheets, dialogs and native controls match
 * the resolved reader theme. */
function syncColorScheme(prefs: AppPreferences) {
  setColorScheme(prefs.colorScheme);
}

export function updatePreferences(patch: Partial<AppPreferences>) {
  const next = { ...preferencesSignal(), ...patch };
  preferencesSignal.set(next);
  syncColorScheme(next);
  void Comic.savePreferences(next).catch(() => {});
}

/** Remembers whether reader windows should open in full screen. */
export function rememberFullScreen(fullScreen: boolean) {
  if (!readySignal() || preferencesSignal().fullScreen === fullScreen) return;
  updatePreferences({ fullScreen });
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
  syncColorScheme(DEFAULT_PREFERENCES);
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
