import { useCallback, useEffect, useState } from "react";
import "./App.css";

type Tab = "terminals" | "git";

interface TerminalEntry {
  sessionId: string;
  shell: string;
  cwd: string;
  foreground: string | null;
  tileId: string;
}

interface GitLogEntry {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  subject: string;
}

function shellBasename(shell: string): string {
  return shell.split("/").pop() || shell;
}

function isIdle(entry: TerminalEntry): boolean {
  if (!entry.foreground) return true;
  const base = shellBasename(entry.shell);
  return entry.foreground === base;
}

function formatRelativeDate(dateStr: string): string {
  const date = new Date(dateStr);
  const now = Date.now();
  const diffMs = now - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: date.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined,
  });
}

// ── Terminal List Panel ──

function TerminalPanel({
  entries,
  focusedSessionId,
  onPeek,
}: {
  entries: TerminalEntry[];
  focusedSessionId: string | null;
  onPeek: (sessionId: string) => void;
}) {
  return (
    <>
      {entries.map((entry) => {
        const idle = isIdle(entry);
        const focused = entry.sessionId === focusedSessionId;
        const stateClass = idle ? "idle" : "busy";
        const classes = [
          "terminal-entry",
          stateClass,
          focused ? "focused" : "",
        ]
          .filter(Boolean)
          .join(" ");

        return (
          <div
            key={entry.sessionId}
            className={classes}
            onClick={() => onPeek(entry.sessionId)}
          >
            <div className={`status-dot ${stateClass}`} />
            <div className="entry-info">
              <div className="entry-top">
                <span className="shell-name">
                  {shellBasename(entry.shell)}
                </span>
                <span className="status-label">
                  {idle ? "idle" : entry.foreground || "running"}
                </span>
              </div>
              <div className="entry-cwd">{entry.cwd}</div>
            </div>
          </div>
        );
      })}
      {entries.length === 0 && (
        <div className="empty-message">No terminals open</div>
      )}
    </>
  );
}

// ── Git History Panel ──

function GitPanel({
  workspacePath,
}: {
  workspacePath: string | null;
}) {
  const [commits, setCommits] = useState<GitLogEntry[]>([]);
  const [branch, setBranch] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadHistory = useCallback(async (path: string | null) => {
    if (!path) return;
    setLoading(true);
    try {
      const [log, br] = await Promise.all([
        window.api.gitLog(path),
        window.api.gitCurrentBranch(path),
      ]);
      setCommits(log);
      setBranch(br);
    } catch {
      setCommits([]);
      setBranch(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHistory(workspacePath);
  }, [workspacePath, loadHistory]);

  if (!workspacePath) {
    return <div className="empty-message">No workspace selected</div>;
  }

  if (loading && commits.length === 0) {
    return <div className="empty-message">Loading...</div>;
  }

  return (
    <>
      {branch && (
        <div className="git-branch-bar">
          <span className="git-branch-icon">⎇</span>
          <span className="git-branch-name">{branch}</span>
        </div>
      )}
      {commits.map((commit) => (
        <div key={commit.hash} className="git-entry">
          <div className="git-entry-top">
            <span className="git-subject">{commit.subject}</span>
          </div>
          <div className="git-entry-meta">
            <span className="git-hash">{commit.shortHash}</span>
            <span className="git-separator">&middot;</span>
            <span className="git-author">{commit.author}</span>
            <span className="git-separator">&middot;</span>
            <span className="git-date">
              {formatRelativeDate(commit.date)}
            </span>
          </div>
        </div>
      ))}
      {commits.length === 0 && !loading && (
        <div className="empty-message">No commits found</div>
      )}
    </>
  );
}

// ── Main App ──

function App() {
  const [activeTab, setActiveTab] = useState<Tab>("terminals");
  const [entries, setEntries] = useState<TerminalEntry[]>([]);
  const [focusedSessionId, setFocusedSessionId] =
    useState<string | null>(null);
  const [workspacePath, setWorkspacePath] = useState<string | null>(null);

  useEffect(() => {
    const cleanup = window.api.onTerminalListMessage(
      (channel: string, ...args: unknown[]) => {
        if (channel === "terminal-list:init") {
          const sessions = args[0] as TerminalEntry[];
          setEntries(sessions);
        } else if (channel === "terminal-list:add") {
          const entry = args[0] as TerminalEntry;
          setEntries((prev) => [...prev, entry]);
        } else if (channel === "terminal-list:remove") {
          const sessionId = args[0] as string;
          setEntries((prev) =>
            prev.filter((e) => e.sessionId !== sessionId),
          );
        } else if (channel === "terminal-list:focus") {
          const sessionId = args[0] as string | null;
          setFocusedSessionId(sessionId);
        } else if (channel === "pty-status-changed") {
          const payload = args[0] as {
            sessionId: string;
            foreground: string;
          };
          setEntries((prev) =>
            prev.map((e) =>
              e.sessionId === payload.sessionId
                ? { ...e, foreground: payload.foreground }
                : e,
            ),
          );
        } else if (channel === "pty-exit") {
          const payload = args[0] as { sessionId: string };
          setEntries((prev) =>
            prev.filter((e) => e.sessionId !== payload.sessionId),
          );
        } else if (channel === "terminal-list:workspace-path") {
          const path = args[0] as string;
          setWorkspacePath(path);
        }
      },
    );

    return cleanup;
  }, []);

  // Listen for workspace changes
  useEffect(() => {
    const unsub = window.api.onWorkspaceChanged((path: string) => {
      setWorkspacePath(path);
    });
    return unsub;
  }, []);

  // Fallback: load workspace path from config if not received via message
  useEffect(() => {
    if (workspacePath) return;
    window.api.getConfig().then((config) => {
      const ws = config.workspaces?.[config.active_workspace];
      if (ws) {
        const wr = ws.workrooms?.[ws.activeWorkroom ?? 0];
        const path = wr?.path ?? ws.repoRoot;
        if (path) setWorkspacePath(path);
      }
    }).catch(() => {});
  }, [workspacePath]);

  function peekTile(sessionId: string) {
    setFocusedSessionId(sessionId);
    window.api.sendToHost("terminal-list:peek-tile", sessionId);
  }

  useEffect(() => {
    if (activeTab !== "terminals") return;

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      if (entries.length === 0) return;

      e.preventDefault();

      const dir = e.key === "ArrowUp" ? -1 : 1;
      const currentIdx = entries.findIndex(
        (entry) => entry.sessionId === focusedSessionId,
      );
      const nextIdx =
        currentIdx < 0
          ? 0
          : (currentIdx + dir + entries.length) % entries.length;

      peekTile(entries[nextIdx]!.sessionId);
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [entries, focusedSessionId, activeTab]);

  return (
    <div className="terminal-list">
      <div className="tab-bar">
        <button
          type="button"
          className={`tab-button ${activeTab === "terminals" ? "active" : ""}`}
          onClick={() => setActiveTab("terminals")}
        >
          Terminals
        </button>
        <button
          type="button"
          className={`tab-button ${activeTab === "git" ? "active" : ""}`}
          onClick={() => setActiveTab("git")}
        >
          Git
        </button>
      </div>
      <div className="tab-content">
        {activeTab === "terminals" ? (
          <TerminalPanel
            entries={entries}
            focusedSessionId={focusedSessionId}
            onPeek={peekTile}
          />
        ) : (
          <GitPanel workspacePath={workspacePath} />
        )}
      </div>
    </div>
  );
}

export default App;
