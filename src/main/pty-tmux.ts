// src/main/pty-tmux.ts
// Tmux-specific terminal operations extracted from pty.ts.

import * as pty from "node-pty";
import * as fs from "node:fs";
import { type IDisposable } from "node-pty";
import {
  getTmuxBin,
  getSocketName,
  tmuxExec,
  tmuxSessionName,
  writeSessionMeta,
  readSessionMeta,
  deleteSessionMeta,
  SESSION_DIR,
  type SessionMeta,
} from "./tmux";
import { loadConfig, getPref } from "./config";
import { TMUX_SCROLLBACK_LINES } from "./pty-constants";
import type { PtySession, SendToSenderFn, SendToMainWindowFn } from "./pty";

// ---------------------------------------------------------------------------
// Helpers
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

function stripTrailingBlanks(text: string): string {
  const lines = text.split("\n");
  let end = lines.length;
  while (end > 0 && lines[end - 1]!.trim() === "") {
    end--;
  }
  return lines.slice(0, end).join("\n");
}

// ---------------------------------------------------------------------------
// Attach client (shared between create & reconnect)
// ---------------------------------------------------------------------------

export function attachTmuxClient(
  sessionId: string,
  cols: number,
  rows: number,
  sessions: Map<string, PtySession>,
  utf8Env: Record<string, string>,
  shuttingDown: () => boolean,
  sendToSender: SendToSenderFn,
  sendToMainWindow: SendToMainWindowFn,
  scheduleForegroundCheck: (sid: string) => void,
  senderWebContentsId?: number,
): pty.IPty {
  const tmuxBin = getTmuxBin();
  const name = tmuxSessionName(sessionId);

  const ptyProcess = pty.spawn(
    tmuxBin,
    ["-L", getSocketName(), "-u", "attach-session", "-t", name],
    { name: "xterm-256color", cols, rows, env: utf8Env },
  );

  const disposables: IDisposable[] = [];

  disposables.push(
    ptyProcess.onData((data: string) => {
      sendToSender(senderWebContentsId, "pty:data", { sessionId, data });
      scheduleForegroundCheck(sessionId);
    }),
  );

  disposables.push(
    ptyProcess.onExit(() => {
      if (shuttingDown()) {
        sessions.delete(sessionId);
        return;
      }
      try {
        tmuxExec("has-session", "-t", name);
      } catch {
        deleteSessionMeta(sessionId);
        sendToSender(senderWebContentsId, "pty:exit", {
          sessionId,
          exitCode: 0,
        });
        sendToMainWindow("pty:exit", { sessionId, exitCode: 0 });
      }
      sessions.delete(sessionId);
    }),
  );

  sessions.set(sessionId, { pty: ptyProcess, shell: "", disposables });

  return ptyProcess;
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export function createTmuxSession(
  sessionId: string,
  shell: string,
  shellArgs: string[],
  resolvedCwd: string,
  cols: number,
  rows: number,
  sessions: Map<string, PtySession>,
  utf8Env: Record<string, string>,
  shuttingDown: () => boolean,
  sendToSender: SendToSenderFn,
  sendToMainWindow: SendToMainWindowFn,
  scheduleForegroundCheck: (sid: string) => void,
  senderWebContentsId?: number,
): { sessionId: string; shell: string } {
  const name = tmuxSessionName(sessionId);

  const tmuxNewArgs: string[] = [
    "new-session",
    "-d",
    "-s",
    name,
    "-c",
    resolvedCwd,
    "-x",
    String(cols),
    "-y",
    String(rows),
  ];
  if (shellArgs.length > 0) {
    tmuxNewArgs.push(shell, ...shellArgs);
  }
  tmuxExec(...(tmuxNewArgs as [string, ...string[]]));

  tmuxExec("set-environment", "-t", name, "COLLAB_PTY_SESSION_ID", sessionId);
  tmuxExec("set-environment", "-t", name, "SHELL", shell);

  // Apply user-defined environment variables to tmux session
  const config = loadConfig();
  const shellEnvRaw = getPref(config, "shellEnv");
  if (typeof shellEnvRaw === "string" && shellEnvRaw.trim()) {
    const userEnv = parseShellEnv(shellEnvRaw);
    for (const [key, value] of Object.entries(userEnv)) {
      tmuxExec("set-environment", "-t", name, key, value);
    }
  }

  attachTmuxClient(
    sessionId,
    cols,
    rows,
    sessions,
    utf8Env,
    shuttingDown,
    sendToSender,
    sendToMainWindow,
    scheduleForegroundCheck,
    senderWebContentsId,
  );

  writeSessionMeta(sessionId, {
    shell,
    cwd: resolvedCwd,
    createdAt: new Date().toISOString(),
    backend: "tmux",
  });

  const session = sessions.get(sessionId)!;
  session.shell = shell;

  return { sessionId, shell };
}

// ---------------------------------------------------------------------------
// Reconnect
// ---------------------------------------------------------------------------

export function reconnectTmuxSession(
  sessionId: string,
  cols: number,
  rows: number,
  sessions: Map<string, PtySession>,
  utf8Env: Record<string, string>,
  shuttingDown: () => boolean,
  sendToSender: SendToSenderFn,
  sendToMainWindow: SendToMainWindowFn,
  scheduleForegroundCheck: (sid: string) => void,
  senderWebContentsId: number,
): {
  sessionId: string;
  shell: string;
  meta: SessionMeta | null;
  scrollback: string;
  mode: "tmux";
} {
  const meta = readSessionMeta(sessionId);
  const name = tmuxSessionName(sessionId);

  try {
    tmuxExec("has-session", "-t", name);
  } catch {
    deleteSessionMeta(sessionId);
    throw new Error(`tmux session ${name} not found`);
  }

  let scrollback = "";
  try {
    const raw = tmuxExec(
      "capture-pane",
      "-t",
      name,
      "-p",
      "-e",
      "-S",
      `-${TMUX_SCROLLBACK_LINES}`,
    );
    scrollback = stripTrailingBlanks(raw);
  } catch {
    // Proceed without scrollback
  }

  attachTmuxClient(
    sessionId,
    cols,
    rows,
    sessions,
    utf8Env,
    shuttingDown,
    sendToSender,
    sendToMainWindow,
    scheduleForegroundCheck,
    senderWebContentsId,
  );

  try {
    tmuxExec(
      "resize-window",
      "-t",
      name,
      "-x",
      String(cols),
      "-y",
      String(rows),
    );
  } catch {
    // Non-fatal
  }

  const session = sessions.get(sessionId)!;
  session.shell = meta?.shell || process.env.SHELL || "/bin/zsh";

  return { sessionId, shell: session.shell, meta, scrollback, mode: "tmux" };
}

// ---------------------------------------------------------------------------
// Write
// ---------------------------------------------------------------------------

export function writeTmuxSession(
  sessionId: string,
  data: string,
  sessions: Map<string, PtySession>,
): void {
  const session = sessions.get(sessionId);
  if (!session) return;
  session.pty.write(data);
}

// ---------------------------------------------------------------------------
// Send raw keys via tmux send-keys
// ---------------------------------------------------------------------------

export function sendTmuxRawKeys(sessionId: string, data: string): void {
  const name = tmuxSessionName(sessionId);
  tmuxExec("send-keys", "-l", "-t", name, data);
}

// ---------------------------------------------------------------------------
// Resize
// ---------------------------------------------------------------------------

export function resizeTmuxSession(
  sessionId: string,
  cols: number,
  rows: number,
  sessions: Map<string, PtySession>,
): void {
  const session = sessions.get(sessionId);
  if (!session) return;
  session.pty.resize(cols, rows);

  const name = tmuxSessionName(sessionId);
  try {
    tmuxExec(
      "resize-window",
      "-t",
      name,
      "-x",
      String(cols),
      "-y",
      String(rows),
    );
  } catch {
    // Non-fatal
  }
}

// ---------------------------------------------------------------------------
// Kill
// ---------------------------------------------------------------------------

export function killTmuxSession(
  sessionId: string,
  sessions: Map<string, PtySession>,
): void {
  const session = sessions.get(sessionId);
  if (session) {
    for (const d of session.disposables) d.dispose();
    session.pty.kill();
    sessions.delete(sessionId);
  }

  const name = tmuxSessionName(sessionId);
  try {
    tmuxExec("kill-session", "-t", name);
  } catch {
    // Session may already be dead
  }

  deleteSessionMeta(sessionId);
}

// ---------------------------------------------------------------------------
// Get foreground process
// ---------------------------------------------------------------------------

export function getTmuxForegroundProcess(
  sessionId: string,
): string | null {
  const name = tmuxSessionName(sessionId);
  try {
    return tmuxExec(
      "display-message",
      "-t",
      name,
      "-p",
      "#{pane_current_command}",
    );
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Get CWD from tmux
// ---------------------------------------------------------------------------

export function getTmuxCwd(sessionId: string): string | null {
  const name = tmuxSessionName(sessionId);
  try {
    return tmuxExec(
      "display-message",
      "-t",
      name,
      "-p",
      "#{pane_current_path}",
    );
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Scrollback capture
// ---------------------------------------------------------------------------

export function getTmuxScrollback(sessionId: string): string {
  const name = tmuxSessionName(sessionId);
  const raw = tmuxExec(
    "capture-pane",
    "-t",
    name,
    "-p",
    "-e",
    "-S",
    `-${TMUX_SCROLLBACK_LINES}`,
  );
  return stripTrailingBlanks(raw);
}

// ---------------------------------------------------------------------------
// Discover sessions
// ---------------------------------------------------------------------------

export interface DiscoveredSession {
  sessionId: string;
  meta: SessionMeta;
}

export function discoverTmuxSessions(): DiscoveredSession[] {
  let tmuxNames: string[];
  try {
    const raw = tmuxExec("list-sessions", "-F", "#{session_name}");
    tmuxNames = raw.split("\n").filter(Boolean);
  } catch {
    tmuxNames = [];
  }

  const tmuxSet = new Set(tmuxNames);
  const result: DiscoveredSession[] = [];

  let metaFiles: string[];
  try {
    metaFiles = fs.readdirSync(SESSION_DIR).filter((f) => f.endsWith(".json"));
  } catch {
    metaFiles = [];
  }

  for (const file of metaFiles) {
    const sessionId = file.replace(".json", "");
    const name = tmuxSessionName(sessionId);

    if (tmuxSet.has(name)) {
      const meta = readSessionMeta(sessionId);
      if (meta) {
        result.push({ sessionId, meta });
      }
      tmuxSet.delete(name);
    } else {
      deleteSessionMeta(sessionId);
    }
  }

  for (const orphan of tmuxSet) {
    if (orphan.startsWith("collab-")) {
      try {
        tmuxExec("kill-session", "-t", orphan);
      } catch {
        // Already dead
      }
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Clean detached sessions
// ---------------------------------------------------------------------------

function getAttachedSessionNames(): Set<string> {
  try {
    const raw = tmuxExec(
      "list-sessions",
      "-F",
      "#{session_name}:#{session_attached}",
    );
    const attached = new Set<string>();
    for (const line of raw.split("\n").filter(Boolean)) {
      const sep = line.lastIndexOf(":");
      const name = line.slice(0, sep);
      const count = parseInt(line.slice(sep + 1), 10);
      if (count > 0) attached.add(name);
    }
    return attached;
  } catch {
    return new Set();
  }
}

export async function cleanDetachedTmuxSessions(
  activeSessionIds: string[],
  killSessionFn: (sessionId: string) => Promise<void>,
): Promise<void> {
  const active = new Set(activeSessionIds);
  const attached = getAttachedSessionNames();
  const discovered = discoverTmuxSessions();

  for (const { sessionId } of discovered) {
    if (active.has(sessionId)) continue;
    if (attached.has(tmuxSessionName(sessionId))) continue;
    await killSessionFn(sessionId);
  }
}

// ---------------------------------------------------------------------------
// Verify tmux availability
// ---------------------------------------------------------------------------

export function verifyTmuxAvailable(): { ok: true } | { ok: false; message: string } {
  try {
    tmuxExec("-V");
    return { ok: true };
  } catch (err: unknown) {
    const message =
      err instanceof Error
        ? err.message
        : "tmux binary not found or not executable";
    return { ok: false, message };
  }
}
