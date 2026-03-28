// src/main/pty.ts
// Thin facade that delegates to pty-tmux / pty-sidecar based on config.
// The public API is unchanged — other modules import from ./pty.

import * as os from "os";
import * as crypto from "crypto";
import { type IDisposable } from "node-pty";
import type * as pty from "node-pty";
import {
  getTerminfoDir,
  readSessionMeta,
  tmuxExec,
  type SessionMeta,
} from "./tmux";
import {
  getTerminalMode,
  loadConfig,
  getPref,
  type TerminalMode,
} from "./config";

// Sub-modules
import {
  createTmuxSession,
  reconnectTmuxSession,
  writeTmuxSession,
  sendTmuxRawKeys,
  resizeTmuxSession,
  killTmuxSession,
  getTmuxForegroundProcess,
  discoverTmuxSessions,
  cleanDetachedTmuxSessions,
  verifyTmuxAvailable as _verifyTmuxAvailable,
} from "./pty-tmux";

import {
  ensureSidecar as _ensureSidecar,
  createSidecarSession,
  reconnectSidecarSession,
  writeSidecarSession,
  resizeSidecarSession,
  killSidecarSession,
  getSidecarForegroundProcess,
  discoverSidecarSessions,
  destroySidecarState,
} from "./pty-sidecar";

import {
  DEFAULT_COLS,
  DEFAULT_ROWS,
  PTY_KILL_TIMEOUT_MS,
  STATUS_DEBOUNCE_MS,
} from "./pty-constants";

// ---------------------------------------------------------------------------
// Shared types re-exported so sub-modules can import them
// ---------------------------------------------------------------------------

export interface PtySession {
  pty: pty.IPty;
  shell: string;
  disposables: IDisposable[];
}

export type SendToSenderFn = (
  senderWebContentsId: number | undefined,
  channel: string,
  payload: unknown,
) => void;

export type SendToMainWindowFn = (
  channel: string,
  payload: unknown,
) => void;

// ---------------------------------------------------------------------------
// Shared state
// ---------------------------------------------------------------------------

const sessions = new Map<string, PtySession>();
let shuttingDown = false;

function terminalMode(): TerminalMode {
  return getTerminalMode();
}

export function setShuttingDown(value: boolean): void {
  shuttingDown = value;
}

// ---------------------------------------------------------------------------
// Electron helpers
// ---------------------------------------------------------------------------

function getWebContents(): typeof import("electron").webContents | null {
  try {
    return require("electron").webContents;
  } catch {
    return null;
  }
}

function sendToSender(
  senderWebContentsId: number | undefined,
  channel: string,
  payload: unknown,
): void {
  if (senderWebContentsId == null) return;
  const wc = getWebContents();
  if (!wc) return;
  const sender = wc.fromId(senderWebContentsId);
  if (sender && !sender.isDestroyed()) {
    sender.send(channel, payload);
  }
}

function sendToMainWindow(channel: string, payload: unknown): void {
  const { BrowserWindow } = require("electron");
  const wins = BrowserWindow.getAllWindows();
  for (const win of wins) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

// ---------------------------------------------------------------------------
// Shell / env helpers (shared by both backends)
// ---------------------------------------------------------------------------

function parseShellEnv(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const value = trimmed.slice(eqIdx + 1).trim();
    result[key] = value;
  }
  return result;
}

function utf8Env(): Record<string, string> {
  const env = { ...process.env } as Record<string, string>;
  if (!env.LANG || !env.LANG.includes("UTF-8")) {
    env.LANG = "en_US.UTF-8";
  }
  const terminfoDir = getTerminfoDir();
  if (terminfoDir) {
    env.TERMINFO = terminfoDir;
  }

  // Merge user-defined environment variables from settings
  try {
    const config = loadConfig();
    const shellEnvRaw = getPref(config, "shellEnv");
    if (typeof shellEnvRaw === "string" && shellEnvRaw.trim()) {
      Object.assign(env, parseShellEnv(shellEnvRaw));
    }
  } catch {
    // Ignore config read errors
  }

  return env;
}

function getShellConfig(): { shell: string; args: string[] } {
  const config = loadConfig();
  const shellPath = getPref(config, "shellPath");
  const shellArgs = getPref(config, "shellArgs");

  const shell =
    typeof shellPath === "string" && shellPath.trim()
      ? shellPath.trim()
      : process.env.SHELL || "/bin/zsh";

  const args: string[] = [];
  if (typeof shellArgs === "string" && shellArgs.trim()) {
    for (const arg of shellArgs.trim().split(/\s+/)) {
      if (arg) args.push(arg);
    }
  }

  return { shell, args };
}

// ---------------------------------------------------------------------------
// Foreground-process status tracking
// ---------------------------------------------------------------------------

const lastForeground = new Map<string, string>();
const statusTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function scheduleForegroundCheck(sessionId: string): void {
  const existing = statusTimers.get(sessionId);
  if (existing) clearTimeout(existing);

  statusTimers.set(
    sessionId,
    setTimeout(() => {
      statusTimers.delete(sessionId);
      getForegroundProcess(sessionId).then((fg) => {
        if (fg == null) return;

        const prev = lastForeground.get(sessionId);
        if (fg === prev) return;

        lastForeground.set(sessionId, fg);
        sendToMainWindow("pty:status-changed", {
          sessionId,
          foreground: fg,
        });
      });
    }, STATUS_DEBOUNCE_MS),
  );
}

export function clearForegroundCache(sessionId: string): void {
  lastForeground.delete(sessionId);
  const timer = statusTimers.get(sessionId);
  if (timer) {
    clearTimeout(timer);
    statusTimers.delete(sessionId);
  }
}

// ---------------------------------------------------------------------------
// Public API — delegates to the appropriate backend
// ---------------------------------------------------------------------------

export async function ensureSidecar(): Promise<void> {
  return _ensureSidecar(sendToMainWindow);
}

export async function createSession(
  cwd?: string,
  senderWebContentsId?: number,
  cols?: number,
  rows?: number,
): Promise<{ sessionId: string; shell: string }> {
  const sessionId = crypto.randomBytes(8).toString("hex");
  const { shell, args: shellArgs } = getShellConfig();
  const resolvedCwd = cwd || os.homedir();
  const c = cols || DEFAULT_COLS;
  const r = rows || DEFAULT_ROWS;

  const mode = terminalMode();

  if (mode === "sidecar") {
    return createSidecarSession(
      shell,
      shellArgs,
      resolvedCwd,
      c,
      r,
      utf8Env(),
      sendToSender,
      scheduleForegroundCheck,
      sendToMainWindow,
      senderWebContentsId,
    );
  }

  return createTmuxSession(
    sessionId,
    shell,
    shellArgs,
    resolvedCwd,
    c,
    r,
    sessions,
    utf8Env(),
    () => shuttingDown,
    sendToSender,
    sendToMainWindow,
    scheduleForegroundCheck,
    senderWebContentsId,
  );
}

export async function reconnectSession(
  sessionId: string,
  cols: number,
  rows: number,
  senderWebContentsId: number,
): Promise<{
  sessionId: string;
  shell: string;
  meta: SessionMeta | null;
  scrollback: string;
  mode: "tmux" | "sidecar";
}> {
  const meta = readSessionMeta(sessionId);
  const backend = meta?.backend ?? "tmux";

  if (backend === "sidecar") {
    return reconnectSidecarSession(
      sessionId,
      cols,
      rows,
      meta,
      sendToSender,
      scheduleForegroundCheck,
      sendToMainWindow,
      senderWebContentsId,
    );
  }

  return reconnectTmuxSession(
    sessionId,
    cols,
    rows,
    sessions,
    utf8Env(),
    () => shuttingDown,
    sendToSender,
    sendToMainWindow,
    scheduleForegroundCheck,
    senderWebContentsId,
  );
}

export function writeToSession(sessionId: string, data: string): void {
  if (writeSidecarSession(sessionId, data)) return;
  writeTmuxSession(sessionId, data, sessions);
}

export function sendRawKeys(sessionId: string, data: string): void {
  if (terminalMode() !== "tmux") {
    writeToSession(sessionId, data);
    return;
  }
  sendTmuxRawKeys(sessionId, data);
}

export async function resizeSession(
  sessionId: string,
  cols: number,
  rows: number,
): Promise<void> {
  const mode = terminalMode();

  if (mode === "sidecar") {
    await resizeSidecarSession(sessionId, cols, rows);
    return;
  }

  resizeTmuxSession(sessionId, cols, rows, sessions);
}

export async function killSession(sessionId: string): Promise<void> {
  clearForegroundCache(sessionId);
  const mode = terminalMode();

  if (mode === "sidecar") {
    await killSidecarSession(sessionId);
    return;
  }

  killTmuxSession(sessionId, sessions);
}

export function listSessions(): string[] {
  return [...sessions.keys()];
}

export function killAll(): void {
  shuttingDown = true;
  destroySidecarState();
  for (const [, session] of sessions) {
    for (const d of session.disposables) d.dispose();
    session.pty.kill();
  }
  sessions.clear();
}

export function killAllAndWait(): Promise<void> {
  shuttingDown = true;
  if (sessions.size === 0) return Promise.resolve();

  const pending: Promise<void>[] = [];
  for (const [id, session] of sessions) {
    pending.push(
      new Promise<void>((resolve) => {
        session.pty.onExit(() => resolve());
      }),
    );
    for (const d of session.disposables) d.dispose();
    session.pty.kill();
    sessions.delete(id);
  }

  const timeout = new Promise<void>((resolve) =>
    setTimeout(resolve, PTY_KILL_TIMEOUT_MS),
  );

  return Promise.race([Promise.all(pending).then(() => {}), timeout]);
}

export function destroyAll(): void {
  killAll();
  if (terminalMode() === "tmux") {
    try {
      tmuxExec("kill-server");
    } catch {
      // Server may not be running
    }
  }
}

export interface DiscoveredSession {
  sessionId: string;
  meta: SessionMeta;
}

export async function discoverSessions(): Promise<DiscoveredSession[]> {
  const mode = terminalMode();

  if (mode === "sidecar") {
    return discoverSidecarSessions();
  }

  return discoverTmuxSessions();
}

export async function getForegroundProcess(
  sessionId: string,
): Promise<string | null> {
  if (terminalMode() === "sidecar") {
    return getSidecarForegroundProcess(sessionId);
  }
  return getTmuxForegroundProcess(sessionId);
}

export async function cleanDetachedSessions(
  activeSessionIds: string[],
): Promise<void> {
  if (terminalMode() !== "tmux") return;
  await cleanDetachedTmuxSessions(activeSessionIds, killSession);
}

export function verifyTmuxAvailable():
  | { ok: true }
  | { ok: false; message: string } {
  if (terminalMode() !== "tmux") return { ok: true };
  return _verifyTmuxAvailable();
}
