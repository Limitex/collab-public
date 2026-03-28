import {
  app,
  ipcMain,
  dialog,
  type BrowserWindow,
} from "electron";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  existsSync,
} from "node:fs";
import { cp, readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { randomUUID } from "node:crypto";
import fm from "front-matter";
import {
  saveConfig,
  getActiveWorkroomPath,
  type AppConfig,
  type Workspace,
  type WorkRoom,
} from "./config";
import {
  loadWorkspaceConfig,
  saveWorkspaceConfig,
  type WorkspaceConfig,
} from "./workspace-config";
import { createFileFilter, type FileFilter } from "./file-filter";
import { setThumbnailCacheDir } from "./image-service";
import { shouldIncludeEntryWithContent, fsWriteFile } from "./files";
import * as watcher from "./watcher";
import * as wikilinkIndex from "./wikilink-index";
import * as agentActivity from "./agent-activity";
import { trackEvent } from "./analytics";
import * as gitOps from "./git-ops";
import type { TreeNode } from "@collab/shared/types";

export interface IpcWorkspaceContext {
  mainWindow: () => BrowserWindow | null;
  getActiveWorkspacePath: () => string;
  forwardToWebview: (
    target: string,
    channel: string,
    ...args: unknown[]
  ) => void;
}

const wsConfigMap = new Map<string, WorkspaceConfig>();

function getWsConfig(workspacePath: string): WorkspaceConfig {
  let config = wsConfigMap.get(workspacePath);
  if (!config) {
    config = loadWorkspaceConfig(workspacePath);
    wsConfigMap.set(workspacePath, config);
  }
  return config;
}

export function getWorkspaceConfig(
  path: string,
): WorkspaceConfig {
  return getWsConfig(path);
}

function ensureGitignoreEntry(workspacePath: string): void {
  const gitignorePath = join(workspacePath, ".gitignore");
  if (!existsSync(gitignorePath)) return;

  const content = readFileSync(gitignorePath, "utf-8");
  const lines = content.split("\n");
  const alreadyIgnored = lines.some(
    (l) => l.trim() === ".collaborator" || l.trim() === ".collaborator/",
  );
  if (alreadyIgnored) return;

  const suffix = content.endsWith("\n") ? "" : "\n";
  appendFileSync(
    gitignorePath,
    `${suffix}.collaborator\n`,
    "utf-8",
  );
}

function initWorkspaceFiles(workspacePath: string): void {
  const collabDir = join(workspacePath, ".collaborator");
  mkdirSync(collabDir, { recursive: true });
  ensureGitignoreEntry(workspacePath);
}

/**
 * Start all workspace-dependent services for the given path.
 */
export function startWorkspaceServices(
  path: string,
  fileFilterSetter: (f: FileFilter) => void,
): void {
  wsConfigMap.set(path, loadWorkspaceConfig(path));
  setThumbnailCacheDir(path);
  watcher.watchWorkspace(path);
  fileFilterSetter(createFileFilter());
  void wikilinkIndex.buildIndex(path);
  agentActivity.setWorkspacePath(path);
}

/**
 * Stop workspace services and reset state.
 */
export function stopWorkspaceServices(): void {
  watcher.watchWorkspace("");
  agentActivity.setWorkspacePath("");
}

function notifyWorkspaceChanged(
  ctx: IpcWorkspaceContext,
  path: string,
): void {
  ctx.forwardToWebview("nav", "workspace-changed", path);
  ctx.forwardToWebview("viewer", "workspace-changed", path);
  ctx.forwardToWebview("terminal", "workspace-changed", path);
  ctx.mainWindow()?.webContents.send("shell:workspace-changed", path);
}

function notifyWorkroomChanged(
  ctx: IpcWorkspaceContext,
  path: string,
): void {
  ctx.forwardToWebview("nav", "workspace-changed", path);
  ctx.forwardToWebview("viewer", "workspace-changed", path);
  ctx.forwardToWebview("terminal", "workspace-changed", path);
  ctx.mainWindow()?.webContents.send("shell:workroom-changed", path);
}

/**
 * Get the active workspace object, or null.
 */
function getActiveWorkspace(appConfig: AppConfig): Workspace | null {
  if (
    appConfig.active_workspace < 0 ||
    appConfig.active_workspace >= appConfig.workspaces.length
  ) {
    return null;
  }
  return appConfig.workspaces[appConfig.active_workspace]!;
}

const PREVIEW_MAX_LENGTH = 200;

const LEGACY_FM_FIELDS = new Set([
  "createdAt",
  "modifiedAt",
  "author",
]);

async function readTreeRecursive(
  dirPath: string,
  rootPath: string,
  filter: FileFilter | null,
): Promise<TreeNode[]> {
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }

  const folders: TreeNode[] = [];
  const files: TreeNode[] = [];

  for (const entry of entries) {
    const fullPath = join(dirPath, entry.name);
    if (
      !(await shouldIncludeEntryWithContent(
        dirPath,
        entry,
        filter ?? undefined,
        rootPath,
      ))
    ) {
      continue;
    }

    let stats;
    try {
      stats = await stat(fullPath);
    } catch {
      continue;
    }

    const ctime = stats.birthtime.toISOString();
    const mtime = stats.mtime.toISOString();

    if (entry.isDirectory()) {
      const children = await readTreeRecursive(
        fullPath,
        rootPath,
        filter,
      );
      folders.push({
        path: fullPath,
        name: entry.name,
        kind: "folder",
        ctime,
        mtime,
        children,
      });
    } else {
      const stem = basename(entry.name, extname(entry.name));
      const node: TreeNode = {
        path: fullPath,
        name: stem,
        kind: "file",
        ctime,
        mtime,
      };

      if (entry.name.endsWith(".md")) {
        try {
          const fileContent = await readFile(
            fullPath,
            "utf-8",
          );
          const parsed = fm<Record<string, unknown>>(
            fileContent,
          );
          node.frontmatter = parsed.attributes;
          node.preview = parsed.body.slice(0, PREVIEW_MAX_LENGTH);
        } catch {
          // Skip frontmatter parsing on failure
        }
      }

      files.push(node);
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name));
  files.sort((a, b) => a.name.localeCompare(b.name));
  return [...folders, ...files];
}

export function registerWorkspaceHandlers(
  ctx: IpcWorkspaceContext,
  appConfig: AppConfig,
  fileFilterRef: { current: FileFilter | null },
): void {
  function activeWsConfig(): WorkspaceConfig {
    const path = ctx.getActiveWorkspacePath();
    if (!path) {
      return {
        selected_file: null,
        expanded_dirs: [],
        agent_skip_permissions: false,
      };
    }
    return getWsConfig(path);
  }

  function switchServices(newPath: string): void {
    if (newPath) {
      startWorkspaceServices(newPath, (f) => {
        fileFilterRef.current = f;
      });
    } else {
      stopWorkspaceServices();
      fileFilterRef.current = null;
    }
  }

  ipcMain.handle("config:get", () => appConfig);
  ipcMain.handle("app:version", () => app.getVersion());

  ipcMain.handle(
    "workspace-pref:get",
    (_event, key: string) => {
      const config = activeWsConfig();
      if (key === "selected_file") return config.selected_file;
      if (key === "expanded_dirs") return config.expanded_dirs;
      if (key === "agent_skip_permissions")
        return config.agent_skip_permissions;
      return null;
    },
  );

  ipcMain.handle(
    "workspace-pref:set",
    (_event, key: string, value: unknown) => {
      const active = ctx.getActiveWorkspacePath();
      if (!active) return;
      const config = getWsConfig(active);
      if (key === "selected_file") {
        config.selected_file =
          (value as string | null) ?? null;
      } else if (key === "expanded_dirs") {
        config.expanded_dirs = Array.isArray(value)
          ? value
          : [];
      } else if (key === "agent_skip_permissions") {
        config.agent_skip_permissions = value === true;
      }
      saveWorkspaceConfig(active, config);
    },
  );

  ipcMain.handle(
    "shell:get-workspace-path",
    () => ctx.getActiveWorkspacePath() || null,
  );

  // ── Workspace list ──

  ipcMain.handle("workspace:list", () => ({
    workspaces: appConfig.workspaces,
    active: appConfig.active_workspace,
  }));

  // ── Add workspace from git repo URL ──

  ipcMain.handle(
    "workspace:add-repo",
    async (
      _event,
      params: { type: "url"; url: string } | { type: "local" },
    ) => {
      const win = ctx.mainWindow();
      if (!win) return { error: "No window" };

      let workspace: Workspace;

      if (params.type === "url") {
        if (!params.url || !params.url.trim()) {
          return { error: "Repository URL cannot be empty" };
        }
        const repoName = gitOps.getRepoName(params.url);
        const repoRoot = join(appConfig.repos_root, repoName);
        const rootPath = join(repoRoot, "Root");

        // Check if already exists
        if (existsSync(rootPath)) {
          // Find existing workspace for this repo
          const existingIdx = appConfig.workspaces.findIndex(
            (ws) => ws.repoRoot === repoRoot,
          );
          if (existingIdx !== -1) {
            appConfig.active_workspace = existingIdx;
            saveConfig(appConfig);
            const activePath = getActiveWorkroomPath(appConfig);
            switchServices(activePath);
            notifyWorkspaceChanged(ctx, activePath);
            return {
              workspaces: appConfig.workspaces,
              active: appConfig.active_workspace,
            };
          }
        }

        mkdirSync(repoRoot, { recursive: true });

        try {
          await gitOps.cloneRepo(params.url, rootPath);
        } catch (err) {
          return { error: `Clone failed: ${(err as Error).message}` };
        }

        const branch = await gitOps.getCurrentBranch(rootPath).catch(() => "main");

        const workroom: WorkRoom = {
          id: randomUUID(),
          branch,
          path: rootPath,
          isRoot: true,
        };

        workspace = {
          id: randomUUID(),
          name: repoName,
          repoUrl: params.url,
          repoRoot,
          workrooms: [workroom],
          activeWorkroom: 0,
        };
      } else {
        // Local folder selection
        const result = await dialog.showOpenDialog(win, {
          properties: ["openDirectory", "createDirectory"],
        });
        if (result.canceled || result.filePaths.length === 0) {
          return null;
        }
        const chosen = realpathSync(result.filePaths[0]!);

        // Check if this folder is already registered
        const existingIdx = appConfig.workspaces.findIndex(
          (ws) =>
            ws.repoRoot === chosen ||
            ws.workrooms.some((wr) => wr.path === chosen),
        );
        if (existingIdx !== -1) {
          appConfig.active_workspace = existingIdx;
          saveConfig(appConfig);
          const activePath = getActiveWorkroomPath(appConfig);
          switchServices(activePath);
          notifyWorkspaceChanged(ctx, activePath);
          return {
            workspaces: appConfig.workspaces,
            active: existingIdx,
          };
        }

        const hasGit = await gitOps.isGitRepo(chosen);
        const repoName = basename(chosen);

        if (hasGit) {
          // Restructure: move to <repos_root>/<name>/Root/
          const repoRoot = join(appConfig.repos_root, repoName);
          const rootPath = join(repoRoot, "Root");

          if (!existsSync(rootPath)) {
            mkdirSync(repoRoot, { recursive: true });
            await cp(chosen, rootPath, { recursive: true });
          }

          const branch = await gitOps.getCurrentBranch(rootPath).catch(() => "main");

          const workroom: WorkRoom = {
            id: randomUUID(),
            branch,
            path: rootPath,
            isRoot: true,
          };

          workspace = {
            id: randomUUID(),
            name: repoName,
            repoRoot,
            workrooms: [workroom],
            activeWorkroom: 0,
          };
        } else {
          // Non-git folder: keep in place as a simple workspace
          const workroom: WorkRoom = {
            id: randomUUID(),
            branch: "default",
            path: chosen,
            isRoot: true,
          };

          workspace = {
            id: randomUUID(),
            name: repoName,
            repoRoot: chosen,
            workrooms: [workroom],
            activeWorkroom: 0,
          };
        }
      }

      initWorkspaceFiles(workspace.workrooms[0]!.path);

      appConfig.workspaces.push(workspace);
      appConfig.active_workspace = appConfig.workspaces.length - 1;
      saveConfig(appConfig);
      trackEvent("workspace_added", {
        has_repo: !!workspace.repoUrl,
      });

      const activePath = getActiveWorkroomPath(appConfig);
      switchServices(activePath);
      notifyWorkspaceChanged(ctx, activePath);

      return {
        workspaces: appConfig.workspaces,
        active: appConfig.active_workspace,
      };
    },
  );

  // ── Legacy workspace:add (backward compat, delegates to add-repo local) ──

  ipcMain.handle("workspace:add", async () => {
    const win = ctx.mainWindow();
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const chosen = realpathSync(result.filePaths[0]!);

    // Check existing
    const existingIdx = appConfig.workspaces.findIndex(
      (ws) =>
        ws.repoRoot === chosen ||
        ws.workrooms.some((wr) => wr.path === chosen),
    );
    if (existingIdx !== -1) {
      if (existingIdx !== appConfig.active_workspace) {
        appConfig.active_workspace = existingIdx;
        saveConfig(appConfig);
        const activePath = getActiveWorkroomPath(appConfig);
        switchServices(activePath);
        notifyWorkspaceChanged(ctx, activePath);
      }
      return {
        workspaces: appConfig.workspaces,
        active: existingIdx,
      };
    }

    const repoName = basename(chosen);
    const hasGit = await gitOps.isGitRepo(chosen);
    const branch = hasGit
      ? await gitOps.getCurrentBranch(chosen).catch(() => "main")
      : "default";

    const workroom: WorkRoom = {
      id: randomUUID(),
      branch,
      path: chosen,
      isRoot: true,
    };

    const workspace: Workspace = {
      id: randomUUID(),
      name: repoName,
      repoRoot: chosen,
      workrooms: [workroom],
      activeWorkroom: 0,
    };

    initWorkspaceFiles(chosen);
    appConfig.workspaces.push(workspace);
    appConfig.active_workspace = appConfig.workspaces.length - 1;
    saveConfig(appConfig);
    trackEvent("workspace_added", { is_new: true });

    const activePath = getActiveWorkroomPath(appConfig);
    switchServices(activePath);
    notifyWorkspaceChanged(ctx, activePath);

    return {
      workspaces: appConfig.workspaces,
      active: appConfig.active_workspace,
    };
  });

  // ── Remove workspace ──

  ipcMain.handle(
    "workspace:remove",
    (_event, index: number) => {
      if (index < 0 || index >= appConfig.workspaces.length) {
        return {
          workspaces: appConfig.workspaces,
          active: appConfig.active_workspace,
        };
      }

      const removedWs = appConfig.workspaces[index]!;
      for (const wr of removedWs.workrooms) {
        wsConfigMap.delete(wr.path);
      }

      const wasActive = index === appConfig.active_workspace;
      appConfig.workspaces.splice(index, 1);

      if (appConfig.workspaces.length === 0) {
        appConfig.active_workspace = -1;
      } else if (wasActive) {
        appConfig.active_workspace = Math.min(
          index,
          appConfig.workspaces.length - 1,
        );
      } else if (appConfig.active_workspace > index) {
        appConfig.active_workspace -= 1;
      }

      saveConfig(appConfig);
      trackEvent("workspace_removed");

      if (wasActive) {
        const newPath = getActiveWorkroomPath(appConfig);
        switchServices(newPath);
        notifyWorkspaceChanged(ctx, newPath);
      }

      return {
        workspaces: appConfig.workspaces,
        active: appConfig.active_workspace,
      };
    },
  );

  // ── Switch workspace ──

  ipcMain.handle(
    "workspace:switch",
    (_event, index: number) => {
      if (
        index < 0 ||
        index >= appConfig.workspaces.length ||
        index === appConfig.active_workspace
      ) {
        return;
      }

      appConfig.active_workspace = index;
      saveConfig(appConfig);
      trackEvent("workspace_switched");

      const newPath = getActiveWorkroomPath(appConfig);
      switchServices(newPath);
      notifyWorkspaceChanged(ctx, newPath);
    },
  );

  // ── WorkRoom: add ──

  ipcMain.handle(
    "workroom:add",
    async (
      _event,
      params: { workspaceId: string; branchName: string },
    ) => {
      // Validate branch name
      const validationError = gitOps.validateBranchName(params.branchName);
      if (validationError) return { error: validationError };

      const wsIndex = appConfig.workspaces.findIndex(
        (ws) => ws.id === params.workspaceId,
      );
      if (wsIndex === -1) return { error: "Workspace not found" };

      const ws = appConfig.workspaces[wsIndex]!;

      // Check for duplicate branch
      if (ws.workrooms.some((wr) => wr.branch === params.branchName)) {
        return { error: `Branch "${params.branchName}" already exists as a WorkRoom` };
      }

      const rootWorkroom = ws.workrooms.find((wr) => wr.isRoot);
      if (!rootWorkroom) return { error: "No root workroom" };

      const dirName = gitOps.sanitizeBranchName(params.branchName);
      const worktreePath = join(ws.repoRoot, dirName);

      try {
        await gitOps.createWorktree(
          rootWorkroom.path,
          params.branchName,
          worktreePath,
        );
      } catch (err) {
        return {
          error: `Worktree creation failed: ${(err as Error).message}`,
        };
      }

      const workroom: WorkRoom = {
        id: randomUUID(),
        branch: params.branchName,
        path: worktreePath,
        isRoot: false,
      };

      ws.workrooms.push(workroom);
      ws.activeWorkroom = ws.workrooms.length - 1;
      saveConfig(appConfig);
      trackEvent("workroom_added");

      initWorkspaceFiles(worktreePath);

      const activePath = getActiveWorkroomPath(appConfig);
      switchServices(activePath);
      notifyWorkroomChanged(ctx, activePath);

      return {
        workroom,
        workspaces: appConfig.workspaces,
        active: appConfig.active_workspace,
      };
    },
  );

  // ── WorkRoom: switch ──

  ipcMain.handle(
    "workroom:switch",
    (
      _event,
      params: { workspaceId: string; workroomIndex: number },
    ) => {
      const ws = appConfig.workspaces.find(
        (w) => w.id === params.workspaceId,
      );
      if (!ws) return;
      if (
        params.workroomIndex < 0 ||
        params.workroomIndex >= ws.workrooms.length ||
        params.workroomIndex === ws.activeWorkroom
      ) {
        return;
      }

      ws.activeWorkroom = params.workroomIndex;
      saveConfig(appConfig);
      trackEvent("workroom_switched");

      const activePath = getActiveWorkroomPath(appConfig);
      switchServices(activePath);
      notifyWorkroomChanged(ctx, activePath);
    },
  );

  // ── WorkRoom: remove ──

  ipcMain.handle(
    "workroom:remove",
    async (
      _event,
      params: { workspaceId: string; workroomId: string },
    ) => {
      const ws = appConfig.workspaces.find(
        (w) => w.id === params.workspaceId,
      );
      if (!ws) return { error: "Workspace not found" };

      const wrIndex = ws.workrooms.findIndex(
        (wr) => wr.id === params.workroomId,
      );
      if (wrIndex === -1) return { error: "WorkRoom not found" };

      const wr = ws.workrooms[wrIndex]!;
      if (wr.isRoot) return { error: "Cannot remove root workroom" };

      const rootWorkroom = ws.workrooms.find((w) => w.isRoot);
      if (rootWorkroom) {
        try {
          await gitOps.removeWorktree(rootWorkroom.path, wr.path);
        } catch (err) {
          console.warn(
            `[workroom:remove] Failed to remove worktree: ${(err as Error).message}`,
          );
        }
      }

      wsConfigMap.delete(wr.path);
      ws.workrooms.splice(wrIndex, 1);

      if (ws.activeWorkroom >= ws.workrooms.length) {
        ws.activeWorkroom = ws.workrooms.length - 1;
      } else if (ws.activeWorkroom > wrIndex) {
        ws.activeWorkroom -= 1;
      }

      saveConfig(appConfig);
      trackEvent("workroom_removed");

      const activePath = getActiveWorkroomPath(appConfig);
      switchServices(activePath);
      notifyWorkroomChanged(ctx, activePath);

      return {
        workspaces: appConfig.workspaces,
        active: appConfig.active_workspace,
      };
    },
  );

  // ── WorkRoom: list ──

  ipcMain.handle("workroom:list", () => {
    const ws = getActiveWorkspace(appConfig);
    if (!ws) return { workrooms: [], active: -1 };
    return {
      workrooms: ws.workrooms,
      active: ws.activeWorkroom,
    };
  });

  // ── repos_root setting ──

  ipcMain.handle(
    "workspace:set-repos-root",
    async (_event, newPath: string) => {
      appConfig.repos_root = newPath;
      saveConfig(appConfig);
      return { ok: true };
    },
  );

  ipcMain.handle("workspace:get-repos-root", () => appConfig.repos_root);

  // ── File tree ──

  ipcMain.handle(
    "workspace:read-tree",
    async (
      _event,
      params: { root: string },
    ): Promise<TreeNode[]> => {
      return readTreeRecursive(
        params.root,
        params.root,
        fileFilterRef.current,
      );
    },
  );

  ipcMain.handle(
    "workspace:update-frontmatter",
    async (
      _event,
      filePath: string,
      field: string,
      value: unknown,
    ): Promise<{ ok: boolean; retried?: boolean }> => {
      const MAX_ATTEMPTS = 3;
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const fileStat = await stat(filePath);
        const expectedMtime = fileStat.mtime.toISOString();

        const content = await readFile(filePath, "utf-8");
        const parsed = fm<Record<string, unknown>>(content);
        const attrs = { ...parsed.attributes, [field]: value };

        for (const key of LEGACY_FM_FIELDS) {
          delete attrs[key];
        }

        const yaml = Object.entries(attrs)
          .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
          .join("\n");
        const output = `---\n${yaml}\n---\n${parsed.body}`;

        const result = await fsWriteFile(filePath, output, expectedMtime);
        if (result.ok) {
          return { ok: true, retried: attempt > 0 };
        }
      }
      return { ok: false };
    },
  );

  ipcMain.handle(
    "git:log",
    async (_event, repoPath: string, maxCount?: number) => {
      try {
        return await gitOps.getLog(repoPath, maxCount);
      } catch {
        return [];
      }
    },
  );

  ipcMain.handle(
    "git:current-branch",
    async (_event, repoPath: string) => {
      try {
        return await gitOps.getCurrentBranch(repoPath);
      } catch {
        return null;
      }
    },
  );

  ipcMain.handle(
    "git:diff",
    async (_event, repoPath: string, hash: string) => {
      try {
        return await gitOps.getDiff(repoPath, hash);
      } catch {
        return { files: [], patch: "" };
      }
    },
  );

  ipcMain.handle(
    "git:diff-range",
    async (_event, repoPath: string, fromHash: string, toHash: string) => {
      try {
        return await gitOps.getDiffRange(repoPath, fromHash, toHash);
      } catch {
        return { files: [], patch: "" };
      }
    },
  );
}
