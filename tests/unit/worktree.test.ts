import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getRepoRoot,
  getCurrentBranch,
  generateWorktreeBranch,
  ensureGitignored,
  setupWorktree,
  commitWorktree,
  cleanupWorktree,
} from "../../src/worktree.js";

/*
 * Tests for src/worktree.ts
 *
 * Real git operations against a tmp repo. We don't push to a remote, so
 * pushWorktree is not exercised here.
 */

function initRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "hem-worktree-test-"));
  // Use -c to avoid mutating user's global git config
  execSync(
    `git -c init.defaultBranch=main -c user.email=t@t -c user.name=tester init`,
    { cwd: dir, stdio: "pipe" },
  );
  execSync(`git config user.email "test@example.com"`, { cwd: dir, stdio: "pipe" });
  execSync(`git config user.name "Tester"`, { cwd: dir, stdio: "pipe" });
  // commit something so HEAD is valid
  writeFileSync(join(dir, "README.md"), "hello\n");
  execSync(`git add README.md`, { cwd: dir, stdio: "pipe" });
  execSync(`git commit -m "initial"`, { cwd: dir, stdio: "pipe" });
  return dir;
}

function cleanupRepo(dir: string): void {
  // Remove any worktrees first to avoid stale references
  try {
    execSync(`git worktree list --porcelain`, { cwd: dir, stdio: "pipe" });
    // best-effort: try to prune
    execSync(`git worktree prune`, { cwd: dir, stdio: "pipe" });
  } catch {
    // ignore
  }
  rmSync(dir, { recursive: true, force: true });
}

describe("worktree — generateWorktreeBranch", () => {
  it("produces hem/<base>-<datetime> format", () => {
    const branch = generateWorktreeBranch("main");
    expect(branch).toMatch(/^hem\/main-\d{8}-\d{6}$/);
  });

  it("sanitises slashes from the base branch", () => {
    const branch = generateWorktreeBranch("feature/foo-bar");
    expect(branch).toMatch(/^hem\/feature-foo-bar-\d{8}-\d{6}$/);
  });

  it("collapses runs of dashes after sanitisation", () => {
    const branch = generateWorktreeBranch("feature///bar");
    expect(branch).not.toMatch(/--/);
  });

  it("strips leading and trailing dashes", () => {
    const branch = generateWorktreeBranch("/leading-and-trailing/");
    expect(branch).toMatch(/^hem\/leading-and-trailing-\d{8}-\d{6}$/);
  });

  it("zero-pads single-digit date and time components", () => {
    const branch = generateWorktreeBranch("main");
    // Format is hem/main-YYYYMMDD-HHmmss; check that all 14 timestamp digits are present.
    const match = branch.match(/^hem\/main-(\d{8})-(\d{6})$/);
    expect(match).not.toBeNull();
    const [, date, time] = match!;
    expect(date!.length).toBe(8);
    expect(time!.length).toBe(6);
  });
});

describe("worktree — getRepoRoot / getCurrentBranch", () => {
  let repo: string;

  beforeEach(() => {
    repo = initRepo();
  });

  afterEach(() => {
    cleanupRepo(repo);
  });

  it("returns the repo root from inside the working tree", () => {
    // realpath because macOS tmpdir is symlinked
    const expected = execSync("git rev-parse --show-toplevel", {
      cwd: repo,
      encoding: "utf-8",
    }).trim();
    expect(getRepoRoot(repo)).toBe(expected);
  });

  it("returns the current branch name", () => {
    expect(getCurrentBranch(repo)).toBe("main");
  });

  it("throws when called outside a git repo", () => {
    const nonRepo = mkdtempSync(join(tmpdir(), "hem-not-a-repo-"));
    try {
      expect(() => getRepoRoot(nonRepo)).toThrow();
    } finally {
      rmSync(nonRepo, { recursive: true, force: true });
    }
  });
});

describe("worktree — ensureGitignored", () => {
  let repo: string;

  beforeEach(() => {
    repo = initRepo();
  });

  afterEach(() => {
    cleanupRepo(repo);
  });

  it("creates .gitignore when absent", async () => {
    const gitignorePath = join(repo, ".gitignore");
    expect(existsSync(gitignorePath)).toBe(false);

    await ensureGitignored(repo, ".hem/worktree/");

    const content = readFileSync(gitignorePath, "utf-8");
    expect(content).toContain(".hem/worktree/");
  });

  it("appends to an existing .gitignore", async () => {
    const gitignorePath = join(repo, ".gitignore");
    writeFileSync(gitignorePath, "node_modules/\ndist/\n");

    await ensureGitignored(repo, ".hem/worktree/");

    const content = readFileSync(gitignorePath, "utf-8");
    expect(content).toContain("node_modules/");
    expect(content).toContain("dist/");
    expect(content).toContain(".hem/worktree/");
  });

  it("is idempotent — does not double-add an existing pattern", async () => {
    const gitignorePath = join(repo, ".gitignore");
    writeFileSync(gitignorePath, ".hem/worktree/\n");

    await ensureGitignored(repo, ".hem/worktree/");
    await ensureGitignored(repo, ".hem/worktree/");

    const content = readFileSync(gitignorePath, "utf-8");
    const occurrences = content.split(".hem/worktree/").length - 1;
    expect(occurrences).toBe(1);
  });

  it("adds a trailing newline before appending if missing", async () => {
    const gitignorePath = join(repo, ".gitignore");
    writeFileSync(gitignorePath, "node_modules/"); // no trailing newline

    await ensureGitignored(repo, ".hem/worktree/");

    const content = readFileSync(gitignorePath, "utf-8");
    expect(content).toBe("node_modules/\n.hem/worktree/\n");
  });
});

describe("worktree — setupWorktree / commitWorktree / cleanupWorktree", () => {
  let repo: string;

  beforeEach(() => {
    repo = initRepo();
  });

  afterEach(() => {
    cleanupRepo(repo);
  });

  it("setupWorktree creates a worktree on a new branch", () => {
    const branch = `hem/test-${Date.now()}`;
    const path = setupWorktree(repo, branch);

    expect(path).toBe(join(repo, ".hem", "worktree"));
    expect(existsSync(path)).toBe(true);
    // README from initial commit should be present
    expect(existsSync(join(path, "README.md"))).toBe(true);
    // The worktree should be on the new branch
    expect(getCurrentBranch(path)).toBe(branch);
  });

  it("setupWorktree replaces a stale worktree", () => {
    const branch1 = `hem/test1-${Date.now()}`;
    const path1 = setupWorktree(repo, branch1);
    writeFileSync(join(path1, "stale.txt"), "leftover");
    expect(existsSync(join(path1, "stale.txt"))).toBe(true);

    const branch2 = `hem/test2-${Date.now()}`;
    const path2 = setupWorktree(repo, branch2);

    expect(path2).toBe(path1);
    expect(existsSync(join(path2, "stale.txt"))).toBe(false);
    expect(getCurrentBranch(path2)).toBe(branch2);
  });

  it("commitWorktree is a no-op on a clean tree", () => {
    const branch = `hem/test-${Date.now()}`;
    const path = setupWorktree(repo, branch);

    const before = execSync("git rev-parse HEAD", {
      cwd: path,
      encoding: "utf-8",
    }).trim();
    commitWorktree(path, "should be a no-op");
    const after = execSync("git rev-parse HEAD", {
      cwd: path,
      encoding: "utf-8",
    }).trim();

    expect(after).toBe(before);
  });

  it("commitWorktree commits dirty changes", () => {
    const branch = `hem/test-${Date.now()}`;
    const path = setupWorktree(repo, branch);
    writeFileSync(join(path, "new.txt"), "fresh content");

    commitWorktree(path, "test commit");

    const log = execSync("git log -1 --format=%s", {
      cwd: path,
      encoding: "utf-8",
    }).trim();
    expect(log).toBe("test commit");
  });

  it("commitWorktree escapes double quotes in the message", () => {
    const branch = `hem/test-${Date.now()}`;
    const path = setupWorktree(repo, branch);
    writeFileSync(join(path, "x.txt"), "x");

    commitWorktree(path, 'message with "quotes"');

    const log = execSync("git log -1 --format=%s", {
      cwd: path,
      encoding: "utf-8",
    }).trim();
    expect(log).toBe('message with "quotes"');
  });

  it("cleanupWorktree removes the worktree", () => {
    const branch = `hem/test-${Date.now()}`;
    const path = setupWorktree(repo, branch);
    expect(existsSync(path)).toBe(true);

    cleanupWorktree(repo, path);

    expect(existsSync(path)).toBe(false);
  });

  it("cleanupWorktree is best-effort and does not throw on missing worktree", () => {
    const phantomPath = join(repo, ".hem", "worktree");
    expect(() => cleanupWorktree(repo, phantomPath)).not.toThrow();
  });
});
