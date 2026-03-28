import { ipcMain, type BrowserWindow } from "electron";
import * as canvasPersistence from "./canvas-persistence";
import type { AppConfig } from "./config";
import type { WorkspaceConfig } from "./workspace-config";
import type { FileFilter } from "./file-filter";

interface IpcContext {
  mainWindow: () => BrowserWindow | null;
  getActiveWorkspacePath: () => string | null;
  getWorkspaceConfig: (path: string) => WorkspaceConfig;
  fileFilter: () => FileFilter | null;
  forwardToWebview: (
    target: string,
    channel: string,
    ...args: unknown[]
  ) => void;
  trackEvent: (
    name: string,
    props?: Record<string, unknown>,
  ) => void;
}

function getActiveCanvasContext(
  appConfig: AppConfig,
): { workspaceId: string; branch: string } | null {
  if (
    appConfig.active_workspace < 0 ||
    appConfig.active_workspace >= appConfig.workspaces.length
  ) {
    return null;
  }
  const ws = appConfig.workspaces[appConfig.active_workspace]!;
  const wr = ws.workrooms[ws.activeWorkroom];
  if (!wr) return null;
  return { workspaceId: ws.id, branch: wr.branch };
}

export function registerCanvasHandlers(
  ctx: IpcContext,
  appConfig?: AppConfig,
): void {
  let pendingDragPaths: string[] = [];

  // Canvas persistence
  ipcMain.handle(
    "canvas:load-state",
    async () => {
      const canvasCtx = appConfig
        ? getActiveCanvasContext(appConfig)
        : null;
      return canvasPersistence.loadState(
        canvasCtx?.workspaceId,
        canvasCtx?.branch,
      );
    },
  );

  ipcMain.handle(
    "canvas:save-state",
    async (_event, state) => {
      const canvasCtx = appConfig
        ? getActiveCanvasContext(appConfig)
        : null;
      return canvasPersistence.saveState(
        state,
        canvasCtx?.workspaceId,
        canvasCtx?.branch,
      );
    },
  );

  // Canvas pinch forwarding
  ipcMain.on(
    "canvas:forward-pinch",
    (_event, deltaY: number) => {
      ctx
        .mainWindow()
        ?.webContents.send("canvas:pinch", deltaY);
    },
  );

  // Cross-webview drag-and-drop
  ipcMain.on(
    "drag:set-paths",
    (_event, paths: string[]) => {
      pendingDragPaths = paths;
      ctx.forwardToWebview(
        "viewer",
        "nav-drag-active",
        true,
      );
    },
  );

  ipcMain.on("drag:clear-paths", () => {
    pendingDragPaths = [];
    ctx.forwardToWebview(
      "viewer",
      "nav-drag-active",
      false,
    );
  });

  ipcMain.handle("drag:get-paths", () => {
    const paths = pendingDragPaths;
    pendingDragPaths = [];
    return paths;
  });
}
