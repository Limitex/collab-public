import { useCallback, useEffect, useRef, useState } from "react";
import "./App.css";

type Tab = "terminals" | "git";
type GitView = "log" | "diff";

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

interface GitDiffFile {
  status: string;
  path: string;
  oldPath?: string;
}

interface GitDiffResult {
  files: GitDiffFile[];
  patch: string;
}

// ── Diff parsing ──

interface DiffLine {
  type: "add" | "del" | "ctx" | "hunk";
  content: string;
  oldNum?: number;
  newNum?: number;
}

interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

interface FileDiff {
  path: string;
  oldPath?: string;
  status: string;
  hunks: DiffHunk[];
  additions: number;
  deletions: number;
}

function parsePatch(patch: string, files: GitDiffFile[]): FileDiff[] {
  const fileMap = new Map<string, GitDiffFile>();
  for (const f of files) fileMap.set(f.path, f);

  const result: FileDiff[] = [];
  const fileSections = patch.split(/^diff --git /m).filter(Boolean);

  for (const section of fileSections) {
    const lines = section.split("\n");
    const headerMatch = lines[0]?.match(/a\/(.+?) b\/(.+)/);
    if (!headerMatch) continue;
    const newPath = headerMatch[2]!;
    const oldPath = headerMatch[1]!;
    const fileInfo = fileMap.get(newPath) ?? { status: "M", path: newPath };

    const hunks: DiffHunk[] = [];
    let currentHunk: DiffHunk | null = null;
    let oldLine = 0;
    let newLine = 0;
    let additions = 0;
    let deletions = 0;

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]!;
      if (line.startsWith("@@")) {
        const match = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/);
        if (match) {
          oldLine = parseInt(match[1]!, 10);
          newLine = parseInt(match[2]!, 10);
          currentHunk = { header: line, lines: [{ type: "hunk", content: line }] };
          hunks.push(currentHunk);
        }
        continue;
      }
      if (!currentHunk) continue;
      if (line.startsWith("+")) {
        currentHunk.lines.push({ type: "add", content: line.slice(1), newNum: newLine });
        newLine++; additions++;
      } else if (line.startsWith("-")) {
        currentHunk.lines.push({ type: "del", content: line.slice(1), oldNum: oldLine });
        oldLine++; deletions++;
      } else if (line.startsWith(" ")) {
        currentHunk.lines.push({ type: "ctx", content: line.slice(1), oldNum: oldLine, newNum: newLine });
        oldLine++; newLine++;
      }
    }

    result.push({ path: fileInfo.path, oldPath: oldPath !== newPath ? oldPath : undefined, status: fileInfo.status, hunks, additions, deletions });
  }

  for (const f of files) {
    if (!result.some((r) => r.path === f.path)) {
      result.push({ path: f.path, oldPath: f.oldPath, status: f.status, hunks: [], additions: 0, deletions: 0 });
    }
  }
  return result;
}

// ── Utilities ──

function shellBasename(s: string) { return s.split("/").pop() || s; }
function isIdle(e: TerminalEntry) { return !e.foreground || e.foreground === shellBasename(e.shell); }
function fileBasename(p: string) { return p.split("/").pop() || p; }
function fileDir(p: string) { const a = p.split("/"); a.pop(); return a.join("/"); }

function formatRelativeDate(dateStr: string): string {
  const diffMs = Date.now() - new Date(dateStr).getTime();
  const m = Math.floor(diffMs / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  const date = new Date(dateStr);
  return date.toLocaleDateString(undefined, {
    month: "short", day: "numeric",
    year: date.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined,
  });
}

// ── Terminal List Panel ──

function TerminalPanel({ entries, focusedSessionId, onPeek }: {
  entries: TerminalEntry[];
  focusedSessionId: string | null;
  onPeek: (id: string) => void;
}) {
  return (
    <>
      {entries.map((entry) => {
        const idle = isIdle(entry);
        const focused = entry.sessionId === focusedSessionId;
        return (
          <div key={entry.sessionId}
            className={`terminal-entry ${idle ? "idle" : "busy"}${focused ? " focused" : ""}`}
            onClick={() => onPeek(entry.sessionId)}>
            <div className={`status-dot ${idle ? "idle" : "busy"}`} />
            <div className="entry-info">
              <div className="entry-top">
                <span className="shell-name">{shellBasename(entry.shell)}</span>
                <span className="status-label">{idle ? "idle" : entry.foreground || "running"}</span>
              </div>
              <div className="entry-cwd">{entry.cwd}</div>
            </div>
          </div>
        );
      })}
      {entries.length === 0 && <div className="empty-message">No terminals open</div>}
    </>
  );
}

// ── File Diff Card ──

function FileDiffCard({ file }: { file: FileDiff }) {
  const [collapsed, setCollapsed] = useState(false);
  const dir = fileDir(file.path);
  const name = fileBasename(file.path);

  return (
    <div className="file-diff-card">
      <div className="file-diff-header" onClick={() => setCollapsed(!collapsed)}>
        <span className={`file-diff-chevron${collapsed ? " collapsed" : ""}`}>▾</span>
        <span className={`file-diff-status file-diff-status-${file.status}`}>{file.status}</span>
        <span className="file-diff-name">
          {dir && <span className="file-diff-dir">{dir}/</span>}{name}
        </span>
        <span className="file-diff-stats">
          {file.additions > 0 && <span className="file-diff-add">+{file.additions}</span>}
          {file.deletions > 0 && <span className="file-diff-del">-{file.deletions}</span>}
        </span>
      </div>
      {!collapsed && file.hunks.length > 0 && (
        <table className="diff-table"><tbody>
          {file.hunks.map((hunk, hi) => hunk.lines.map((line, li) => {
            if (line.type === "hunk") {
              return (
                <tr key={`${hi}-${li}`} className="diff-line-hunk">
                  <td className="diff-line-num"></td>
                  <td className="diff-line-num"></td>
                  <td className="diff-line-content">{line.content}</td>
                </tr>
              );
            }
            return (
              <tr key={`${hi}-${li}`} className={`diff-line-${line.type}`}>
                <td className="diff-line-num">{line.type !== "add" ? line.oldNum : ""}</td>
                <td className="diff-line-num">{line.type !== "del" ? line.newNum : ""}</td>
                <td className="diff-line-content">
                  <span className="diff-line-marker">
                    {line.type === "add" ? "+" : line.type === "del" ? "-" : " "}
                  </span>
                  {line.content}
                </td>
              </tr>
            );
          }))}
        </tbody></table>
      )}
      {!collapsed && file.hunks.length === 0 && (
        <div className="file-diff-binary">Binary file or no diff available</div>
      )}
    </div>
  );
}

// ── Diff Full View (replaces commit list) ──

function DiffFullView({ diff, selectedCommits, onBack }: {
  diff: GitDiffResult;
  selectedCommits: GitLogEntry[];
  onBack: () => void;
}) {
  const fileDiffs = parsePatch(diff.patch, diff.files);
  const totalAdd = fileDiffs.reduce((s, f) => s + f.additions, 0);
  const totalDel = fileDiffs.reduce((s, f) => s + f.deletions, 0);

  const title = selectedCommits.length === 1
    ? selectedCommits[0]!.subject
    : `${selectedCommits.length} commits`;

  return (
    <div className="diff-full-view">
      <div className="diff-topbar">
        <button type="button" className="diff-back" onClick={onBack}>← Back</button>
      </div>
      <div className="diff-scroll">
        <div className="diff-commit-info">
          <div className="diff-commit-title">{title}</div>
          {selectedCommits.length === 1 && (
            <div className="diff-commit-meta">
              <span className="git-hash">{selectedCommits[0]!.shortHash}</span>
              <span className="git-separator">&middot;</span>
              <span>{selectedCommits[0]!.author}</span>
              <span className="git-separator">&middot;</span>
              <span>{formatRelativeDate(selectedCommits[0]!.date)}</span>
            </div>
          )}
          <div className="diff-summary-stats">
            {fileDiffs.length} file{fileDiffs.length !== 1 ? "s" : ""} changed
            {totalAdd > 0 && <span className="file-diff-add"> +{totalAdd}</span>}
            {totalDel > 0 && <span className="file-diff-del"> -{totalDel}</span>}
          </div>
        </div>
        {fileDiffs.map((f, i) => (
          <FileDiffCard key={`${f.path}-${i}`} file={f} />
        ))}
      </div>
    </div>
  );
}

// ── Git History Panel ──

function GitPanel({ workspacePath }: { workspacePath: string | null }) {
  const [commits, setCommits] = useState<GitLogEntry[]>([]);
  const [branch, setBranch] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedHashes, setSelectedHashes] = useState<Set<string>>(new Set());
  const [diff, setDiff] = useState<GitDiffResult | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [view, setView] = useState<GitView>("log");
  const lastClickedIndex = useRef<number>(-1);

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

  useEffect(() => { loadHistory(workspacePath); }, [workspacePath, loadHistory]);

  function handleCommitClick(index: number, e: React.MouseEvent) {
    const commit = commits[index]!;
    let newSelection: Set<string>;

    if (e.shiftKey && lastClickedIndex.current >= 0) {
      const from = Math.min(lastClickedIndex.current, index);
      const to = Math.max(lastClickedIndex.current, index);
      newSelection = new Set<string>();
      for (let i = from; i <= to; i++) newSelection.add(commits[i]!.hash);
    } else {
      newSelection = new Set([commit.hash]);
      lastClickedIndex.current = index;
    }

    setSelectedHashes(newSelection);
    loadDiff(newSelection);
  }

  async function loadDiff(hashes: Set<string>) {
    if (!workspacePath || hashes.size === 0) return;

    const selected = commits.filter((c) => hashes.has(c.hash));
    if (selected.length === 0) return;

    setDiffLoading(true);
    setView("diff");

    try {
      let result: GitDiffResult;
      if (selected.length === 1) {
        result = await window.api.gitDiff(workspacePath, selected[0]!.hash);
      } else {
        const indices = selected.map((s) => commits.findIndex((c) => c.hash === s.hash));
        const newest = commits[Math.min(...indices)]!;
        const oldest = commits[Math.max(...indices)]!;
        result = await window.api.gitDiffRange(workspacePath, oldest.hash, newest.hash);
      }
      setDiff(result);
    } catch {
      setDiff(null);
    } finally {
      setDiffLoading(false);
    }
  }

  function goBack() {
    setView("log");
    setDiff(null);
    setSelectedHashes(new Set());
    lastClickedIndex.current = -1;
  }

  if (!workspacePath) return <div className="empty-message">No workspace selected</div>;
  if (loading && commits.length === 0) return <div className="empty-message">Loading...</div>;

  if (view === "diff") {
    if (diffLoading) return <div className="diff-full-view"><div className="diff-topbar"><button type="button" className="diff-back" onClick={goBack}>← Back</button></div><div className="empty-message">Loading diff...</div></div>;
    if (diff) {
      const selectedCommits = commits.filter((c) => selectedHashes.has(c.hash));
      return <DiffFullView diff={diff} selectedCommits={selectedCommits} onBack={goBack} />;
    }
  }

  return (
    <div className="git-log-view">
      {branch && (
        <div className="git-branch-bar">
          <span className="git-branch-icon">⎇</span>
          <span className="git-branch-name">{branch}</span>
        </div>
      )}
      {commits.map((commit, i) => (
        <div
          key={commit.hash}
          className={`git-entry${selectedHashes.has(commit.hash) ? " git-entry-selected" : ""}`}
          onClick={(e) => handleCommitClick(i, e)}
        >
          <div className="git-entry-top">
            <span className="git-subject">{commit.subject}</span>
          </div>
          <div className="git-entry-meta">
            <span className="git-hash">{commit.shortHash}</span>
            <span className="git-separator">&middot;</span>
            <span className="git-author">{commit.author}</span>
            <span className="git-separator">&middot;</span>
            <span className="git-date">{formatRelativeDate(commit.date)}</span>
          </div>
        </div>
      ))}
      {commits.length === 0 && !loading && <div className="empty-message">No commits found</div>}
    </div>
  );
}

// ── Main App ──

function App() {
  const [activeTab, setActiveTab] = useState<Tab>("terminals");
  const [entries, setEntries] = useState<TerminalEntry[]>([]);
  const [focusedSessionId, setFocusedSessionId] = useState<string | null>(null);
  const [workspacePath, setWorkspacePath] = useState<string | null>(null);

  useEffect(() => {
    const cleanup = window.api.onTerminalListMessage((channel: string, ...args: unknown[]) => {
      if (channel === "terminal-list:init") setEntries(args[0] as TerminalEntry[]);
      else if (channel === "terminal-list:add") setEntries((prev) => [...prev, args[0] as TerminalEntry]);
      else if (channel === "terminal-list:remove") { const id = args[0] as string; setEntries((p) => p.filter((e) => e.sessionId !== id)); }
      else if (channel === "terminal-list:focus") setFocusedSessionId(args[0] as string | null);
      else if (channel === "pty-status-changed") { const p = args[0] as { sessionId: string; foreground: string }; setEntries((prev) => prev.map((e) => e.sessionId === p.sessionId ? { ...e, foreground: p.foreground } : e)); }
      else if (channel === "pty-exit") { const p = args[0] as { sessionId: string }; setEntries((prev) => prev.filter((e) => e.sessionId !== p.sessionId)); }
      else if (channel === "terminal-list:workspace-path") setWorkspacePath(args[0] as string);
    });
    return cleanup;
  }, []);

  useEffect(() => {
    const unsub = window.api.onWorkspaceChanged((path: string) => setWorkspacePath(path));
    return unsub;
  }, []);

  useEffect(() => {
    if (workspacePath) return;
    window.api.getConfig().then((config) => {
      const ws = config.workspaces?.[config.active_workspace];
      if (ws) {
        const path = ws.workrooms?.[ws.activeWorkroom ?? 0]?.path ?? ws.repoRoot;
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
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown" || entries.length === 0) return;
      e.preventDefault();
      const dir = e.key === "ArrowUp" ? -1 : 1;
      const cur = entries.findIndex((entry) => entry.sessionId === focusedSessionId);
      const next = cur < 0 ? 0 : (cur + dir + entries.length) % entries.length;
      peekTile(entries[next]!.sessionId);
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [entries, focusedSessionId, activeTab]);

  return (
    <div className="terminal-list">
      <div className="tab-bar">
        <button type="button" className={`tab-button ${activeTab === "terminals" ? "active" : ""}`} onClick={() => setActiveTab("terminals")}>Terminals</button>
        <button type="button" className={`tab-button ${activeTab === "git" ? "active" : ""}`} onClick={() => setActiveTab("git")}>Git</button>
      </div>
      <div className="tab-content">
        {activeTab === "terminals"
          ? <TerminalPanel entries={entries} focusedSessionId={focusedSessionId} onPeek={peekTile} />
          : <GitPanel workspacePath={workspacePath} />
        }
      </div>
    </div>
  );
}

export default App;
