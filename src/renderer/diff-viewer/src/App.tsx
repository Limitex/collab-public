import { useCallback, useEffect, useState } from "react";
import "./App.css";

// ── Types ──

interface CommitInfo {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  subject: string;
}

interface DiffShowMessage {
  repoPath: string;
  hashes: string[];
  commits: CommitInfo[];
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

    result.push({
      path: fileInfo.path,
      oldPath: oldPath !== newPath ? oldPath : undefined,
      status: fileInfo.status,
      hunks,
      additions,
      deletions,
    });
  }

  for (const f of files) {
    if (!result.some((r) => r.path === f.path)) {
      result.push({ path: f.path, oldPath: f.oldPath, status: f.status, hunks: [], additions: 0, deletions: 0 });
    }
  }
  return result;
}

// ── Utilities ──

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

// ── File Diff Card ──

function FileDiffCard({ file }: { file: FileDiff }) {
  const [collapsed, setCollapsed] = useState(false);
  const dir = fileDir(file.path);
  const name = fileBasename(file.path);

  const badgeClass = `dv-file-badge dv-file-badge-${file.status}`;

  return (
    <div className="dv-file-card">
      <div className="dv-file-header" onClick={() => setCollapsed(!collapsed)}>
        <span className={`dv-file-chevron${collapsed ? " collapsed" : ""}`}>&#9662;</span>
        <span className={badgeClass}>{file.status}</span>
        <span className="dv-file-name">
          {dir && <span className="dv-file-dir">{dir}/</span>}{name}
        </span>
        <span className="dv-file-stats">
          {file.additions > 0 && <span className="dv-file-stat-add">+{file.additions}</span>}
          {file.deletions > 0 && <span className="dv-file-stat-del">-{file.deletions}</span>}
        </span>
      </div>
      {!collapsed && file.hunks.length > 0 && (
        <table className="dv-diff-table"><tbody>
          {file.hunks.map((hunk, hi) => hunk.lines.map((line, li) => {
            if (line.type === "hunk") {
              return (
                <tr key={`${hi}-${li}`} className="dv-line-hunk">
                  <td className="dv-line-num"></td>
                  <td className="dv-line-num"></td>
                  <td className="dv-line-content">{line.content}</td>
                </tr>
              );
            }
            return (
              <tr key={`${hi}-${li}`} className={`dv-line-${line.type}`}>
                <td className="dv-line-num">{line.type !== "add" ? line.oldNum : ""}</td>
                <td className="dv-line-num">{line.type !== "del" ? line.newNum : ""}</td>
                <td className="dv-line-content">
                  <span className="dv-line-marker">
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
        <div className="dv-file-binary">Binary file or no diff available</div>
      )}
    </div>
  );
}

// ── Main App ──

function App() {
  const [commits, setCommits] = useState<CommitInfo[]>([]);
  const [fileDiffs, setFileDiffs] = useState<FileDiff[]>([]);
  const [loading, setLoading] = useState(false);
  const [visible, setVisible] = useState(false);

  const handleClose = useCallback(() => {
    window.api.sendToHost("close-diff-modal");
    setVisible(false);
  }, []);

  useEffect(() => {
    const cleanup = window.api.onDiffViewerMessage((channel: string, ...msgArgs: unknown[]) => {
      if (channel === "diff-viewer:show") {
        const data = msgArgs[0] as DiffShowMessage;
        setCommits(data.commits);
        setFileDiffs([]);
        setVisible(true);
        setLoading(true);
        loadDiff(data.repoPath, data.hashes, data.commits);
      }
    });
    return cleanup;
  }, []);

  async function loadDiff(repoPath: string, hashes: string[], commitList: CommitInfo[]) {
    try {
      let result: GitDiffResult;
      if (hashes.length === 1) {
        result = await window.api.gitDiff(repoPath, hashes[0]!);
      } else {
        // Find oldest and newest by matching against the commit list order
        // commits are in reverse chronological order (newest first)
        const hashSet = new Set(hashes);
        const matching = commitList.filter((c) => hashSet.has(c.hash));
        if (matching.length < 2) {
          result = await window.api.gitDiff(repoPath, hashes[0]!);
        } else {
          const newest = matching[0]!;
          const oldest = matching[matching.length - 1]!;
          result = await window.api.gitDiffRange(repoPath, oldest.hash, newest.hash);
        }
      }
      setFileDiffs(parsePatch(result.patch, result.files));
    } catch {
      setFileDiffs([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        handleClose();
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [handleClose]);

  if (!visible) {
    return <div className="dv-empty">No diff selected</div>;
  }

  const totalAdd = fileDiffs.reduce((s, f) => s + f.additions, 0);
  const totalDel = fileDiffs.reduce((s, f) => s + f.deletions, 0);

  const title = commits.length === 1
    ? commits[0]!.subject
    : `${commits.length} commits`;

  return (
    <div className="diff-viewer">
      <div className="dv-topbar">
        <div className="dv-topbar-info">
          <div className="dv-topbar-title">{title}</div>
          {commits.length === 1 && (
            <div className="dv-topbar-meta">
              <span className="dv-topbar-hash">{commits[0]!.shortHash}</span>
              <span className="dv-topbar-sep">&middot;</span>
              <span>{commits[0]!.author}</span>
              <span className="dv-topbar-sep">&middot;</span>
              <span>{formatRelativeDate(commits[0]!.date)}</span>
            </div>
          )}
        </div>
        <button type="button" className="dv-close-btn" onClick={handleClose} title="Close">
          &#x2715;
        </button>
      </div>

      {loading ? (
        <div className="dv-loading">Loading diff...</div>
      ) : (
        <>
          <div className="dv-summary">
            {fileDiffs.length} file{fileDiffs.length !== 1 ? "s" : ""} changed
            {totalAdd > 0 && <>{" "}<span className="dv-summary-add">+{totalAdd}</span></>}
            {totalDel > 0 && <>{" "}<span className="dv-summary-del">-{totalDel}</span></>}
          </div>
          <div className="dv-scroll">
            {fileDiffs.map((f, i) => (
              <FileDiffCard key={`${f.path}-${i}`} file={f} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export default App;
