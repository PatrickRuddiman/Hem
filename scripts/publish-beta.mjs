#!/usr/bin/env node
// Publish a beta build of @pruddiman/hem from the local working tree.
//
// Sets package.json version to `<base>-beta-<short-sha>`, builds, publishes
// under the `beta` dist-tag, then restores package.json + package-lock.json
// so the working tree is unchanged. The `latest` dist-tag is never touched.
//
// Usage:  npm run publish:beta

import { execSync } from "node:child_process";
import { copyFileSync, readFileSync, renameSync } from "node:fs";

function capture(cmd) {
  return execSync(cmd, { encoding: "utf-8" }).trim();
}

function run(cmd) {
  execSync(cmd, { stdio: "inherit" });
}

function die(msg, code = 1) {
  console.error(msg);
  process.exit(code);
}

// ── Preflight ──────────────────────────────────────────────────────────────

try {
  capture("git rev-parse --git-dir");
} catch {
  die("Error: not inside a git repository");
}

try {
  execSync("npm whoami", { stdio: "pipe" });
} catch {
  die("Error: not logged in to npm. Run 'npm login' first.");
}

// ── Compute version ────────────────────────────────────────────────────────

const sha = capture("git rev-parse --short HEAD");
const pkg = JSON.parse(readFileSync("package.json", "utf-8"));
const base = pkg.version.replace(/-.*$/, "");
const betaVersion = `${base}-beta-${sha}`;

if (capture("git status --porcelain")) {
  console.error(
    `Warning: working tree has uncommitted changes; published code will`,
  );
  console.error(
    `         include them but be tagged with SHA ${sha}.`,
  );
}

console.log(
  `Publishing ${pkg.name}@${betaVersion} under the 'beta' dist-tag…`,
);

// ── Restore on exit (success, failure, Ctrl+C) ─────────────────────────────

copyFileSync("package.json", "package.json.bak");
copyFileSync("package-lock.json", "package-lock.json.bak");

let restored = false;
function restore() {
  if (restored) return;
  restored = true;
  try { renameSync("package.json.bak", "package.json"); } catch {}
  try { renameSync("package-lock.json.bak", "package-lock.json"); } catch {}
}
process.on("exit", restore);
process.on("SIGINT", () => { restore(); process.exit(130); });
process.on("SIGTERM", () => { restore(); process.exit(143); });

// ── Bump → build → publish ─────────────────────────────────────────────────

try {
  // --no-git-tag-version: no commit, no tag
  // --allow-same-version: tolerate re-running without bumping the base
  execSync(
    `npm version ${betaVersion} --no-git-tag-version --allow-same-version`,
    { stdio: "pipe" },
  );
  run("npm run build");
  run(`npm publish --tag beta --access public`);

  console.log("");
  console.log(`\u2713 Published ${pkg.name}@${betaVersion}`);
  console.log(`  Install with: npm i ${pkg.name}@beta`);
  console.log(`  Or pin exact: npm i ${pkg.name}@${betaVersion}`);
} catch (err) {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`\nPublish failed: ${msg}`);
  process.exitCode = 1;
}
