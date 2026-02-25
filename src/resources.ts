/**
 * Resource-aware concurrency limits.
 *
 * OpenCode runs as a single server process with multiple sessions sharing
 * memory (~500 MB per session). Sessions are CPU-intensive.
 * This module inspects system resources at runtime to compute a safe upper
 * bound on the number of concurrent sessions Hem should run.
 *
 * Rules:
 *   - Memory: 1 session per 500 MB of **free** system memory.
 *   - CPU:    1 session per CPU core.
 *   - Effective limit: `min(cpuCount, floor(freeMem_MB / 500))`, at least 1.
 *
 * The user's `--concurrency` flag (if provided) is clamped to this ceiling.
 */

import { freemem, cpus } from "node:os";

/** Bytes of free memory required per concurrent session. */
const BYTES_PER_SESSION = 500 * 1024 * 1024; // 500 MB

/** CPU cores required per concurrent session. */
const CORES_PER_SESSION = 1;

/**
 * Compute the maximum safe concurrency based on system resources.
 *
 * @param userRequested - Optional user-provided `--concurrency` value.
 *                        When supplied the result is clamped to the resource
 *                        ceiling; when omitted the resource ceiling itself is
 *                        returned.
 * @returns The effective concurrency (always ≥ 1).
 */
export function computeMaxConcurrency(userRequested?: number): number {
  const maxByMemory = Math.max(1, Math.floor(freemem() / BYTES_PER_SESSION));
  const maxByCpu = Math.max(1, Math.floor(cpus().length / CORES_PER_SESSION));
  const resourceLimit = Math.min(maxByMemory, maxByCpu);

  if (userRequested != null && userRequested > 0) {
    return Math.min(userRequested, resourceLimit);
  }
  return resourceLimit;
}

/**
 * Return a human-readable summary of the resource snapshot used for
 * concurrency decisions.  Useful for verbose / debug logging.
 */
export function describeResourceLimits(userRequested?: number): string {
  const freeGiB = (freemem() / (1024 * 1024 * 1024)).toFixed(1);
  const cpuCount = cpus().length;
  const maxByMemory = Math.max(1, Math.floor(freemem() / BYTES_PER_SESSION));
  const maxByCpu = Math.max(1, Math.floor(cpuCount / CORES_PER_SESSION));
  const effective = computeMaxConcurrency(userRequested);

  const parts = [
    `free_mem=${freeGiB}GB (limit ${maxByMemory})`,
    `cpus=${cpuCount} (limit ${maxByCpu})`,
    `effective=${effective}`,
  ];

  if (userRequested != null && userRequested > effective) {
    parts.push(`user_requested=${userRequested} (clamped)`);
  }

  return parts.join(", ");
}
