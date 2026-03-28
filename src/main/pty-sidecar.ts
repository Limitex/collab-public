// src/main/pty-sidecar.ts
// Sidecar-specific terminal operations extracted from pty.ts.

import * as fs from "node:fs";
import * as path from "node:path";
import type * as net from "node:net";
import * as crypto from "crypto";
import { SidecarClient } from "./sidecar/client";
import {
  SIDECAR_SOCKET_PATH,
  SIDECAR_PID_PATH,
  SIDECAR_VERSION,
  type PidFileData,
} from "./sidecar/protocol";
import {
  writeSessionMeta,
  deleteSessionMeta,
  type SessionMeta,
} from "./tmux";
import { PTY_MAX_WAIT_MS, PTY_POLL_INTERVAL_MS } from "./pty-constants";
import type { SendToMainWindowFn } from "./pty";

// ---------------------------------------------------------------------------
// Sidecar client state
// ---------------------------------------------------------------------------

let sidecarClient: SidecarClient | null = null;

/** Map of sessionId -> data socket for sidecar sessions. */
const dataSockets = new Map<string, net.Socket>();

/**
 * Track which sessions are sidecar-managed. Sidecar sessions never
 * touch the `sessions` Map (which holds IPty objects).
 */
const sidecarSessionIds = new Set<string>();

export function getSidecarClient(): SidecarClient {
  if (!sidecarClient) throw new Error("Sidecar client not initialized");
  return sidecarClient;
}

export function getDataSockets(): Map<string, net.Socket> {
  return dataSockets;
}

export function getSidecarSessionIds(): Set<string> {
  return sidecarSessionIds;
}

// ---------------------------------------------------------------------------
// Ensure sidecar is running
// ---------------------------------------------------------------------------

export async function ensureSidecar(
  sendToMainWindow: SendToMainWindowFn,
): Promise<void> {
  if (sidecarClient) {
    try {
      await sidecarClient.ping();
      return;
    } catch {
      sidecarClient.disconnect();
      sidecarClient = null;
    }
  }

  let needsSpawn = false;
  try {
    const pidRaw = fs.readFileSync(SIDECAR_PID_PATH, "utf-8");
    const pidData = JSON.parse(pidRaw) as PidFileData;

    const client = new SidecarClient(SIDECAR_SOCKET_PATH);
    await client.connect();
    const ping = await client.ping();

    if (ping.token !== pidData.token || ping.version !== SIDECAR_VERSION) {
      try {
        await client.shutdownSidecar();
      } catch {}
      client.disconnect();
      needsSpawn = true;
    } else {
      sidecarClient = client;
    }
  } catch {
    needsSpawn = true;
  }

  if (needsSpawn) {
    await spawnSidecarProcess();
  }

  if (sidecarClient) {
    sidecarClient.onNotification((method, params) => {
      if (method === "session.exited") {
        const { sessionId, exitCode } = params as {
          sessionId: string;
          exitCode: number;
        };
        dataSockets.get(sessionId)?.destroy();
        dataSockets.delete(sessionId);
        deleteSessionMeta(sessionId);
        sendToMainWindow("pty:exit", { sessionId, exitCode });
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Spawn sidecar process
// ---------------------------------------------------------------------------

export async function spawnSidecarProcess(): Promise<void> {
  try {
    fs.unlinkSync(SIDECAR_SOCKET_PATH);
  } catch {}
  try {
    fs.unlinkSync(SIDECAR_PID_PATH);
  } catch {}

  const token = crypto.randomBytes(16).toString("hex");

  let app: typeof import("electron").app | undefined;
  try {
    app = require("electron").app;
  } catch {}
  if (!app) throw new Error("Cannot spawn sidecar outside Electron");

  const sidecarPath = app.isPackaged
    ? path.join(
        process.resourcesPath,
        "app.asar",
        "out",
        "main",
        "pty-sidecar.js",
      )
    : path.join(__dirname, "pty-sidecar.js");

  const child = require("node:child_process").spawn(
    process.execPath,
    [sidecarPath, "--token", token],
    {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    },
  );
  child.unref();

  let waited = 0;
  while (waited < PTY_MAX_WAIT_MS) {
    await new Promise((r) => setTimeout(r, PTY_POLL_INTERVAL_MS));
    waited += PTY_POLL_INTERVAL_MS;
    try {
      const client = new SidecarClient(SIDECAR_SOCKET_PATH);
      await client.connect();
      const ping = await client.ping();
      if (ping.token === token) {
        sidecarClient = client;
        return;
      }
      client.disconnect();
    } catch {
      // Not ready yet
    }
  }
  throw new Error("Sidecar failed to start within timeout");
}

// ---------------------------------------------------------------------------
// Create session
// ---------------------------------------------------------------------------

export async function createSidecarSession(
  shell: string,
  shellArgs: string[],
  resolvedCwd: string,
  cols: number,
  rows: number,
  utf8Env: Record<string, string>,
  sendToSender: (
    senderWebContentsId: number | undefined,
    channel: string,
    payload: unknown,
  ) => void,
  scheduleForegroundCheck: (sid: string) => void,
  sendToMainWindow: SendToMainWindowFn,
  senderWebContentsId?: number,
): Promise<{ sessionId: string; shell: string }> {
  await ensureSidecar(sendToMainWindow);
  const client = getSidecarClient();
  const shellCmd =
    shellArgs.length > 0 ? `${shell} ${shellArgs.join(" ")}` : shell;
  const { sessionId: sid, socketPath } = await client.createSession({
    shell: shellCmd,
    cwd: resolvedCwd,
    cols,
    rows,
    env: utf8Env,
  });

  const dataSock = await client.attachDataSocket(socketPath, (data) => {
    sendToSender(senderWebContentsId, "pty:data", {
      sessionId: sid,
      data,
    });
    scheduleForegroundCheck(sid);
  });
  dataSockets.set(sid, dataSock);

  writeSessionMeta(sid, {
    shell,
    cwd: resolvedCwd,
    createdAt: new Date().toISOString(),
    backend: "sidecar",
  });

  sidecarSessionIds.add(sid);
  return { sessionId: sid, shell };
}

// ---------------------------------------------------------------------------
// Reconnect session
// ---------------------------------------------------------------------------

export async function reconnectSidecarSession(
  sessionId: string,
  cols: number,
  rows: number,
  meta: SessionMeta | null,
  sendToSender: (
    senderWebContentsId: number | undefined,
    channel: string,
    payload: unknown,
  ) => void,
  scheduleForegroundCheck: (sid: string) => void,
  sendToMainWindow: SendToMainWindowFn,
  senderWebContentsId: number,
): Promise<{
  sessionId: string;
  shell: string;
  meta: SessionMeta | null;
  scrollback: string;
  mode: "sidecar";
}> {
  await ensureSidecar(sendToMainWindow);
  const client = getSidecarClient();
  const { socketPath } = await client.reconnectSession(sessionId, cols, rows);

  const dataSock = await client.attachDataSocket(socketPath, (data) => {
    sendToSender(senderWebContentsId, "pty:data", {
      sessionId,
      data,
    });
    scheduleForegroundCheck(sessionId);
  });

  dataSockets.get(sessionId)?.destroy();
  dataSockets.set(sessionId, dataSock);

  const shell = meta?.shell || process.env.SHELL || "/bin/zsh";
  sidecarSessionIds.add(sessionId);

  return { sessionId, shell, meta, scrollback: "", mode: "sidecar" };
}

// ---------------------------------------------------------------------------
// Write
// ---------------------------------------------------------------------------

export function writeSidecarSession(
  sessionId: string,
  data: string,
): boolean {
  const dataSock = dataSockets.get(sessionId);
  if (dataSock && !dataSock.destroyed) {
    dataSock.write(data);
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Resize
// ---------------------------------------------------------------------------

export async function resizeSidecarSession(
  sessionId: string,
  cols: number,
  rows: number,
): Promise<void> {
  const client = getSidecarClient();
  await client.resizeSession(sessionId, cols, rows);
}

// ---------------------------------------------------------------------------
// Kill
// ---------------------------------------------------------------------------

export async function killSidecarSession(
  sessionId: string,
): Promise<void> {
  dataSockets.get(sessionId)?.destroy();
  dataSockets.delete(sessionId);
  try {
    const client = getSidecarClient();
    await client.killSession(sessionId);
  } catch {
    // Session may already be dead
  }
  sidecarSessionIds.delete(sessionId);
  deleteSessionMeta(sessionId);
}

// ---------------------------------------------------------------------------
// Get foreground process
// ---------------------------------------------------------------------------

export async function getSidecarForegroundProcess(
  sessionId: string,
): Promise<string | null> {
  try {
    const client = getSidecarClient();
    return await client.getForeground(sessionId);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Discover sessions
// ---------------------------------------------------------------------------

export interface DiscoveredSession {
  sessionId: string;
  meta: SessionMeta;
}

export async function discoverSidecarSessions(): Promise<DiscoveredSession[]> {
  try {
    const client = getSidecarClient();
    const list = await client.listSessions();
    return list.map((s) => ({
      sessionId: s.sessionId,
      meta: {
        shell: s.shell,
        cwd: s.cwd,
        createdAt: s.createdAt,
      },
    }));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Cleanup helpers for killAll / killAllAndWait
// ---------------------------------------------------------------------------

export function destroySidecarState(): void {
  for (const [, sock] of dataSockets) {
    sock.destroy();
  }
  dataSockets.clear();
  sidecarSessionIds.clear();
}
