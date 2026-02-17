import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { cleanupIndex } from "../../../src/dedup.js";

/** Tracked temp directories for cleanup after tests. */
export const tempDirs: string[] = [];

/** Creates a unique temp dir for testing and tracks it for cleanup. */
export function makeTempDir(): string {
  const dir = join(
    tmpdir(),
    `hemline-test-dedup-${randomBytes(8).toString("hex")}`,
  );
  tempDirs.push(dir);
  return dir;
}

/** Shared afterEach cleanup — call from each test file's top-level afterEach. */
export async function cleanupTempDirs(): Promise<void> {
  for (const dir of tempDirs) {
    try {
      await cleanupIndex(dir);
    } catch {
      // ignore
    }
  }
  tempDirs.length = 0;
}
