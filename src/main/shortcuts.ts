import { type BrowserWindow, session, type WebContents } from "electron";
import { sendShortcut } from "./app-menu";
import { getGlobalZoomLevel } from "./app-menu";

const cmdOrCtrl = (input: Electron.Input): boolean =>
  input.meta || input.control;
const shiftCmdOrCtrl = (input: Electron.Input): boolean =>
  input.shift && (input.meta || input.control);
const ctrlOnly = (input: Electron.Input): boolean =>
  input.control && !input.meta;

interface ShortcutEntry {
  modifier: (input: Electron.Input) => boolean;
  action: string;
}

const TOGGLE_SHORTCUTS: Record<string, ShortcutEntry> = {
  Backslash: { modifier: cmdOrCtrl, action: "toggle-nav" },
  Backquote: { modifier: cmdOrCtrl, action: "toggle-terminal-list" },
  Comma: { modifier: cmdOrCtrl, action: "toggle-settings" },
  KeyO: { modifier: shiftCmdOrCtrl, action: "add-workspace" },
  KeyK: { modifier: cmdOrCtrl, action: "focus-search" },
  KeyN: { modifier: cmdOrCtrl, action: "new-tile" },
  KeyW: { modifier: cmdOrCtrl, action: "close-tile" },
};

const TOGGLE_SHORTCUT_KEYS: Record<string, ShortcutEntry> = {
  "\\": TOGGLE_SHORTCUTS.Backslash!,
  "`": TOGGLE_SHORTCUTS.Backquote!,
  ",": TOGGLE_SHORTCUTS.Comma!,
  o: TOGGLE_SHORTCUTS.KeyO!,
  k: TOGGLE_SHORTCUTS.KeyK!,
  n: TOGGLE_SHORTCUTS.KeyN!,
  w: TOGGLE_SHORTCUTS.KeyW!,
};

function normalizeShortcutKey(key: string | undefined): string | null {
  if (!key) return null;
  return key.length === 1 ? key.toLowerCase() : key;
}

function resolveToggleShortcut(
  input: Electron.Input,
): ShortcutEntry | undefined {
  const shortcut = TOGGLE_SHORTCUTS[input.code];
  if (shortcut) return shortcut;
  const normalizedKey = normalizeShortcutKey(input.key);
  return normalizedKey
    ? TOGGLE_SHORTCUT_KEYS[normalizedKey]
    : undefined;
}

function attachShortcutListener(target: WebContents): void {
  target.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;

    const toggle = resolveToggleShortcut(input);
    if (toggle && toggle.modifier(input)) {
      event.preventDefault();
      if (!input.isAutoRepeat) sendShortcut(toggle.action);
    }
  });
}

export function isBrowserTileWebview(wc: WebContents): boolean {
  try {
    return wc.session === session.fromPartition("persist:browser");
  } catch {
    return false;
  }
}

function attachBrowserShortcuts(
  wc: WebContents,
  hostWindow: BrowserWindow,
): void {
  wc.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const cmd = input.meta || input.control;
    if (!cmd) {
      if (input.key === "Escape" && wc.isLoading()) {
        event.preventDefault();
        wc.stop();
      }
      return;
    }

    if (input.code === "KeyL" || input.key === "l") {
      event.preventDefault();
      hostWindow.webContents.send(
        "browser-tile:focus-url", wc.id,
      );
    } else if (input.code === "BracketLeft" || input.key === "[") {
      event.preventDefault();
      if (wc.canGoBack()) wc.goBack();
    } else if (input.code === "BracketRight" || input.key === "]") {
      event.preventDefault();
      if (wc.canGoForward()) wc.goForward();
    } else if (input.code === "KeyR" || input.key === "r") {
      event.preventDefault();
      wc.reload();
    }
  });
}

export function registerToggleShortcuts(win: BrowserWindow): void {
  attachShortcutListener(win.webContents);

  win.webContents.on("did-attach-webview", (_event, wc) => {
    wc.once("did-finish-load", () => {
      attachShortcutListener(wc);
      if (isBrowserTileWebview(wc)) {
        attachBrowserShortcuts(wc, win);
      }
      const zoomLevel = getGlobalZoomLevel();
      if (zoomLevel !== 0) {
        wc.setZoomLevel(zoomLevel);
      }
    });
  });
}
