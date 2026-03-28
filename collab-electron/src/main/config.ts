import { readFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { randomUUID } from "node:crypto";
import { COLLAB_DIR, DEFAULT_REPOS_ROOT } from "./paths";
import { atomicWriteFileSync } from "./files";
import type { Workspace, WorkRoom } from "@collab/shared/types";

export type { Workspace, WorkRoom };

export interface WindowState {
  x: number;
  y: number;
  width: number;
  height: number;
  isMaximized?: boolean;
}

export interface AppConfig {
  version: 2;
  workspaces: Workspace[];
  active_workspace: number;
  repos_root: string;
  window_state: WindowState | null;
  ui: Record<string, unknown>;
}

const DEFAULT_CONFIG: AppConfig = {
  version: 2,
  workspaces: [],
  active_workspace: -1,
  repos_root: DEFAULT_REPOS_ROOT,
  window_state: null,
  ui: {},
};

function configPath(): string {
  return join(COLLAB_DIR, "config.json");
}

/**
 * Migrate a v1 config (workspaces as string[]) to v2 (Workspace objects).
 */
function migrateV1Workspaces(
  paths: string[],
  activeIndex: number,
): { workspaces: Workspace[]; active_workspace: number } {
  const workspaces: Workspace[] = paths.map((wsPath) => {
    const name = basename(wsPath);
    const hasGit = existsSync(join(wsPath, ".git"));
    const branch = hasGit ? "main" : "default";

    const workroom: WorkRoom = {
      id: randomUUID(),
      branch,
      path: wsPath,
      isRoot: true,
    };

    return {
      id: randomUUID(),
      name,
      repoRoot: wsPath,
      workrooms: [workroom],
      activeWorkroom: 0,
    };
  });

  return {
    workspaces,
    active_workspace:
      workspaces.length > 0
        ? Math.max(0, Math.min(activeIndex, workspaces.length - 1))
        : -1,
  };
}

function parseV1Config(
  parsed: Record<string, unknown>,
): { paths: string[]; activeIndex: number } | null {
  if (Array.isArray(parsed.workspaces)) {
    const first = (parsed.workspaces as unknown[])[0];
    // If already v2 (array of objects), return null
    if (first && typeof first === "object" && first !== null) return null;

    const paths = (parsed.workspaces as unknown[]).filter(
      (p): p is string => typeof p === "string",
    );
    const rawIndex =
      typeof parsed.active_workspace === "number"
        ? parsed.active_workspace
        : -1;
    return { paths, activeIndex: rawIndex };
  }

  if (
    typeof parsed.workspace_path === "string" &&
    parsed.workspace_path !== ""
  ) {
    return { paths: [parsed.workspace_path], activeIndex: 0 };
  }

  return { paths: [], activeIndex: -1 };
}

function parseV2Workspaces(
  raw: unknown[],
): Workspace[] {
  return raw.filter(
    (w): w is Workspace =>
      w !== null &&
      typeof w === "object" &&
      "id" in w &&
      "workrooms" in w,
  );
}

export function loadConfig(): AppConfig {
  try {
    const raw = readFileSync(configPath(), "utf-8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;

    const ui =
      parsed.ui && typeof parsed.ui === "object"
        ? (parsed.ui as Record<string, unknown>)
        : {};
    const windowState = (parsed.window_state as WindowState) ?? null;
    const reposRoot =
      typeof parsed.repos_root === "string"
        ? parsed.repos_root
        : DEFAULT_REPOS_ROOT;

    // Check if this is a v2 config
    if (parsed.version === 2 && Array.isArray(parsed.workspaces)) {
      const workspaces = parseV2Workspaces(parsed.workspaces as unknown[]);
      const rawIndex =
        typeof parsed.active_workspace === "number"
          ? parsed.active_workspace
          : -1;
      const activeWorkspace =
        workspaces.length > 0
          ? Math.max(0, Math.min(rawIndex, workspaces.length - 1))
          : -1;

      return {
        version: 2,
        workspaces,
        active_workspace: activeWorkspace,
        repos_root: reposRoot,
        window_state: windowState,
        ui,
      };
    }

    // v1 migration
    const v1 = parseV1Config(parsed);
    if (!v1) {
      return { ...DEFAULT_CONFIG, ui, window_state: windowState };
    }

    const migrated = migrateV1Workspaces(v1.paths, v1.activeIndex);
    const config: AppConfig = {
      version: 2,
      ...migrated,
      repos_root: reposRoot,
      window_state: windowState,
      ui,
    };

    // Persist the migrated config
    saveConfig(config);
    return config;
  } catch {
    return { ...DEFAULT_CONFIG, ui: {} };
  }
}

export function saveConfig(config: AppConfig): void {
  const filePath = configPath();
  mkdirSync(dirname(filePath), { recursive: true });
  atomicWriteFileSync(filePath, JSON.stringify(config, null, 2));
}

export function getPref(
  config: AppConfig,
  key: string,
): unknown {
  if (key === "repos_root") return config.repos_root;
  return config.ui[key] ?? null;
}

export function setPref(
  config: AppConfig,
  key: string,
  value: unknown,
): void {
  if (key === "repos_root" && typeof value === "string") {
    config.repos_root = value;
  } else {
    config.ui[key] = value;
  }
  saveConfig(config);
}

/**
 * Returns the active workroom's filesystem path, or empty string if none.
 */
export function getActiveWorkroomPath(config: AppConfig): string {
  if (
    config.active_workspace < 0 ||
    config.active_workspace >= config.workspaces.length
  ) {
    return "";
  }
  const ws = config.workspaces[config.active_workspace]!;
  const wr = ws.workrooms[ws.activeWorkroom];
  return wr?.path ?? "";
}

export type TerminalMode = "tmux" | "sidecar";

export function getTerminalMode(): TerminalMode {
  const config = loadConfig();
  const mode = getPref(config, "terminalMode");
  if (mode === "sidecar" || mode === "tmux") {
    return mode;
  }
  return "sidecar";
}
