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
 *   - Floor:  at least {@link CONCURRENCY_FLOOR} regardless of resources.
 *   - Effective limit: `max(floor, min(cpuCount, floor(freeMem_MB / 500)))`.
 *
 * The floor exists because when using cloud-hosted LLMs the local memory and
 * CPU are not the bottleneck; overly conservative limits would serialize work
 * that can safely run in parallel. Use `--concurrency 1` to restrict when
 * running a local model on a constrained machine.
 *
 * The user's `--concurrency` flag (if provided) is clamped to this ceiling.
 */

import { freemem, cpus } from "node:os";

/** Bytes of free memory required per concurrent session. */
const BYTES_PER_SESSION = 500 * 1024 * 1024; // 500 MB

/** CPU cores required per concurrent session. */
const CORES_PER_SESSION = 1;

/**
 * Minimum concurrency regardless of available system resources.
 * Prevents over-serialization when using cloud-hosted LLMs where local
 * memory and CPU are not the throughput bottleneck.
 */
const CONCURRENCY_FLOOR = 4;

// ── Large-project scaling ───────────────────────────────────────────────

/**
 * File count above which Hem activates multi-agent scaling.
 *
 * When a project has more files than this threshold, exploration and
 * documentation phases distribute work across multiple agents per group.
 */
export const LARGE_PROJECT_THRESHOLD = 200;

/** Minimum agents per group when multi-agent scaling is active. */
const MIN_AGENTS_PER_GROUP = 4;

/** Maximum agents per group when multi-agent scaling is active. */
const MAX_AGENTS_PER_GROUP = 8;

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
  const resourceLimit = Math.max(CONCURRENCY_FLOOR, Math.min(maxByMemory, maxByCpu));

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

  const resourceFloor = effective === CONCURRENCY_FLOOR && Math.min(maxByMemory, maxByCpu) < CONCURRENCY_FLOOR
    ? ` (floor=${CONCURRENCY_FLOOR})`
    : "";
  const parts = [
    `free_mem=${freeGiB}GB (limit ${maxByMemory})`,
    `cpus=${cpuCount} (limit ${maxByCpu})`,
    `effective=${effective}${resourceFloor}`,
  ];

  if (userRequested != null && userRequested > effective) {
    parts.push(`user_requested=${userRequested} (clamped)`);
  }

  return parts.join(", ");
}

// ── Multi-agent scaling ─────────────────────────────────────────────────

/**
 * Compute the effective number of agents to run per group.
 *
 * For small projects (≤ {@link LARGE_PROJECT_THRESHOLD} files) this returns 1
 * (single-agent-per-group, the current default).
 *
 * For larger projects the count scales linearly from
 * {@link MIN_AGENTS_PER_GROUP} to {@link MAX_AGENTS_PER_GROUP} based on file
 * count, then is clamped to the resource ceiling so the machine is not
 * over-committed.
 *
 * @param fileCount       - Total number of source files in the project.
 * @param resourceCeiling - Maximum concurrent sessions the system can sustain.
 *                          Defaults to {@link computeMaxConcurrency}().
 * @returns Agents per group — 1 for small projects, 4-8 for large ones.
 */
export function computeAgentsPerGroup(
  fileCount: number,
  resourceCeiling?: number,
): number {
  if (fileCount <= LARGE_PROJECT_THRESHOLD) return 1;

  const ceiling =
    resourceCeiling != null && resourceCeiling > 0
      ? resourceCeiling
      : computeMaxConcurrency();

  // Linear interpolation: 4 at threshold, 8 at 5× threshold (1000 files).
  const span = LARGE_PROJECT_THRESHOLD * 4; // 800 files of range
  const ratio = Math.min(
    1,
    (fileCount - LARGE_PROJECT_THRESHOLD) / span,
  );
  const desired = Math.round(
    MIN_AGENTS_PER_GROUP + ratio * (MAX_AGENTS_PER_GROUP - MIN_AGENTS_PER_GROUP),
  );

  // Clamp to resource ceiling, but always return at least MIN_AGENTS_PER_GROUP.
  return Math.max(MIN_AGENTS_PER_GROUP, Math.min(desired, ceiling));
}

// ── Organization worker scaling ─────────────────────────────────────────

/** Minimum org workers when parallel mode is active. */
const MIN_ORG_WORKERS = 4;

/** Maximum org workers when parallel mode is active. */
const MAX_ORG_WORKERS = 7;

/**
 * Compute the effective number of parallel organization workers.
 *
 * Scales linearly from {@link MIN_ORG_WORKERS} (4) to {@link MAX_ORG_WORKERS}
 * (7) based on the number of documentation files, then clamps to the resource
 * ceiling so the machine is not over-committed.
 *
 * The scaling range is 9–50 files (9 is the minimum for parallel mode,
 * 50 files reaches the maximum worker count).
 *
 * @param fileCount       - Number of documentation files to organize.
 * @param resourceCeiling - Maximum concurrent sessions the system can sustain.
 *                          Defaults to {@link computeMaxConcurrency}().
 * @returns Worker count — 4 to 7, clamped to resource ceiling (but always ≥ 1).
 */
export function computeOrgWorkers(
  fileCount: number,
  resourceCeiling?: number,
): number {
  const ceiling =
    resourceCeiling != null && resourceCeiling > 0
      ? resourceCeiling
      : computeMaxConcurrency();

  // Below parallel threshold, caller should use single-agent path;
  // but if called, return 1 as a safe fallback.
  if (fileCount <= 8) return 1;

  // Linear interpolation: 4 workers at 9 files, 7 workers at 50 files.
  const scaleStart = 9;
  const scaleEnd = 50;
  const span = scaleEnd - scaleStart;
  const ratio = Math.min(1, Math.max(0, (fileCount - scaleStart) / span));
  const desired = Math.round(
    MIN_ORG_WORKERS + ratio * (MAX_ORG_WORKERS - MIN_ORG_WORKERS),
  );

  return Math.max(1, Math.min(desired, ceiling));
}
