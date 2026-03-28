import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const GIT_MAX_BUFFER = 50 * 1024 * 1024;

async function git(
  args: string[],
  cwd: string,
): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    maxBuffer: GIT_MAX_BUFFER,
  });
  return stdout;
}

/**
 * Clone a git repository into destPath.
 */
export async function cloneRepo(
  url: string,
  destPath: string,
): Promise<void> {
  await execFileAsync("git", ["clone", url, destPath], {
    maxBuffer: GIT_MAX_BUFFER,
  });
}

/**
 * Create a git worktree for a new branch.
 * Runs from repoRootPath (the Root checkout) and creates the worktree
 * at worktreePath with a new branch named branchName.
 */
export async function createWorktree(
  repoRootPath: string,
  branchName: string,
  worktreePath: string,
): Promise<void> {
  await git(
    ["worktree", "add", worktreePath, "-b", branchName],
    repoRootPath,
  );
}

/**
 * Remove a git worktree.
 */
export async function removeWorktree(
  repoRootPath: string,
  worktreePath: string,
): Promise<void> {
  await git(
    ["worktree", "remove", worktreePath, "--force"],
    repoRootPath,
  );
}

export interface WorktreeInfo {
  path: string;
  branch: string;
  bare: boolean;
}

/**
 * List all worktrees for a repository.
 */
export async function listWorktrees(
  repoRootPath: string,
): Promise<WorktreeInfo[]> {
  const output = await git(
    ["worktree", "list", "--porcelain"],
    repoRootPath,
  );

  const worktrees: WorktreeInfo[] = [];
  let current: Partial<WorktreeInfo> = {};

  for (const line of output.split("\n")) {
    if (line.startsWith("worktree ")) {
      current.path = line.slice("worktree ".length);
    } else if (line.startsWith("branch ")) {
      // "branch refs/heads/main" → "main"
      const ref = line.slice("branch ".length);
      current.branch = ref.replace("refs/heads/", "");
    } else if (line === "bare") {
      current.bare = true;
    } else if (line === "") {
      if (current.path) {
        worktrees.push({
          path: current.path,
          branch: current.branch ?? "HEAD",
          bare: current.bare ?? false,
        });
      }
      current = {};
    }
  }

  return worktrees;
}

/**
 * Check if a directory is a git repository (has .git file or directory).
 */
export async function isGitRepo(dirPath: string): Promise<boolean> {
  try {
    await access(join(dirPath, ".git"));
    return true;
  } catch {
    return false;
  }
}

/**
 * Extract repository name from a git URL.
 * e.g. "https://github.com/user/repo.git" → "repo"
 *      "git@github.com:user/repo.git" → "repo"
 *      "https://github.com/user/repo" → "repo"
 */
export function getRepoName(url: string): string {
  const cleaned = url.replace(/\/+$/, "").replace(/\.git$/, "");
  const lastSlash = cleaned.lastIndexOf("/");
  const lastColon = cleaned.lastIndexOf(":");

  const afterSep = Math.max(lastSlash, lastColon);
  if (afterSep >= 0) {
    return cleaned.slice(afterSep + 1);
  }
  return cleaned;
}

/**
 * Get the current branch name.
 */
export async function getCurrentBranch(
  repoPath: string,
): Promise<string> {
  const output = await git(
    ["branch", "--show-current"],
    repoPath,
  );
  return output.trim();
}

/**
 * Sanitize a branch name for use as a directory name.
 * Replaces slashes with hyphens and removes unsafe characters.
 */
export function sanitizeBranchName(branch: string): string {
  return branch
    .replace(/\//g, "-")
    .replace(/[^a-zA-Z0-9._-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export interface GitLogEntry {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  subject: string;
}

const GIT_LOG_MAX_COUNT = 200;

/**
 * Get recent commit history for a repository.
 */
export async function getLog(
  repoPath: string,
  maxCount: number = GIT_LOG_MAX_COUNT,
): Promise<GitLogEntry[]> {
  const sep = "<%>";
  const format = [`%H`, `%h`, `%an`, `%aI`, `%s`].join(sep);
  const output = await git(
    ["log", `--max-count=${maxCount}`, `--format=${format}`],
    repoPath,
  );

  return output
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [hash, shortHash, author, date, subject] = line.split(sep);
      return {
        hash: hash!,
        shortHash: shortHash!,
        author: author!,
        date: date!,
        subject: subject!,
      };
    });
}

/**
 * Validate a branch name for git.
 * Returns null if valid, or an error message string.
 */
export function validateBranchName(branch: string): string | null {
  if (!branch || !branch.trim()) {
    return "Branch name cannot be empty";
  }
  if (/\s/.test(branch)) {
    return "Branch name cannot contain spaces";
  }
  if (branch.startsWith("-")) {
    return "Branch name cannot start with a hyphen";
  }
  if (/\.\./.test(branch)) {
    return "Branch name cannot contain '..'";
  }
  if (/[~^:?*\[\\]/.test(branch)) {
    return "Branch name contains invalid characters";
  }
  if (branch.endsWith(".lock") || branch.endsWith(".")) {
    return "Branch name cannot end with '.lock' or '.'";
  }
  return null;
}
