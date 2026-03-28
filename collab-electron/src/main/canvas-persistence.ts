import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import * as crypto from "node:crypto";
import { COLLAB_DIR } from "./paths";

const CANVAS_DIR = join(COLLAB_DIR, "canvas");
const LEGACY_STATE_FILE = join(COLLAB_DIR, "canvas-state.json");

interface TileState {
  id: string;
  type: "term" | "note" | "code" | "image" | "graph" | "browser";
  x: number;
  y: number;
  width: number;
  height: number;
  filePath?: string;
  folderPath?: string;
  url?: string | null;
  workspacePath?: string;
  ptySessionId?: string;
  zIndex: number;
}

interface CanvasState {
  version: 1;
  tiles: TileState[];
  viewport: {
    panX: number;
    panY: number;
    zoom: number;
  };
}

function sanitizeCoord(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/**
 * Sanitize a branch name for use as a filename.
 */
function branchSlug(branch: string): string {
  return branch.replace(/\//g, "-").replace(/[^a-zA-Z0-9._-]/g, "_");
}

/**
 * Get the canvas state file path for a specific workspace/workroom.
 */
function stateFilePath(workspaceId: string, branch: string): string {
  return join(CANVAS_DIR, workspaceId, `${branchSlug(branch)}.json`);
}

function parseState(raw: string): CanvasState | null {
  try {
    const state = JSON.parse(raw) as CanvasState;
    if (state.version !== 1) return null;
    for (const tile of state.tiles) {
      tile.x = sanitizeCoord(tile.x);
      tile.y = sanitizeCoord(tile.y);
    }
    return state;
  } catch {
    return null;
  }
}

/**
 * Load canvas state for a specific workroom.
 * Falls back to legacy global state file for backward compatibility.
 */
export async function loadState(
  workspaceId?: string,
  branch?: string,
): Promise<CanvasState | null> {
  // Per-workroom path
  if (workspaceId && branch) {
    const filePath = stateFilePath(workspaceId, branch);
    try {
      const raw = await readFile(filePath, "utf-8");
      return parseState(raw);
    } catch {
      // Fall through to legacy
    }
  }

  // Legacy global file
  try {
    const raw = await readFile(LEGACY_STATE_FILE, "utf-8");
    return parseState(raw);
  } catch {
    return null;
  }
}

/**
 * Save canvas state for a specific workroom.
 */
export async function saveState(
  state: CanvasState,
  workspaceId?: string,
  branch?: string,
): Promise<void> {
  let targetFile: string;

  if (workspaceId && branch) {
    targetFile = stateFilePath(workspaceId, branch);
    const dir = join(CANVAS_DIR, workspaceId);
    if (!existsSync(dir)) {
      await mkdir(dir, { recursive: true });
    }
  } else {
    // Legacy fallback
    targetFile = LEGACY_STATE_FILE;
    if (!existsSync(COLLAB_DIR)) {
      await mkdir(COLLAB_DIR, { recursive: true });
    }
  }

  // Write temp file in same directory to avoid EXDEV on cross-device rename
  const targetDir = dirname(targetFile);
  const tmp = join(
    targetDir,
    `.canvas-state-${crypto.randomUUID()}.tmp`,
  );
  const json = JSON.stringify(state, null, 2);
  await writeFile(tmp, json, "utf-8");
  await rename(tmp, targetFile);
}
