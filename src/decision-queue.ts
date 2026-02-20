/**
 * Decision queue for hemline's parallel organization pass.
 *
 * Solves the race condition where the arbiter issues a MERGE and a DELETE
 * for the same source file simultaneously.  The MERGE must complete (worker
 * reads source → writes merged target) before the DELETE removes the source.
 *
 * ## How it works
 *
 * 1. **MERGE src INTO dst** — relayed immediately.  The queue records that
 *    `src` has a pending read (the merge worker needs to read it).
 *    A filesystem watcher on `dst` waits for the merged file to appear.
 *
 * 2. **DELETE filepath** — if `filepath` has a pending MERGE read, the
 *    DELETE is queued.  Otherwise it's relayed immediately.
 *
 * 3. **UPDATE-LINKS / free-form** — always relayed immediately (graceful
 *    degradation for unparsed decisions).
 *
 * ## Release triggers
 *
 * - **Filesystem watcher** (`fs.watch`) detects when the merge target file
 *   is written, releasing queued DELETEs for the corresponding source.
 * - **Worker completion** — when a worker's `promptAndWait` resolves, any
 *   decisions still blocked on that worker's actions are released.
 * - **Timeout** — queued decisions are released after a configurable
 *   deadline (default 60 s) to prevent permanent blocking.
 *
 * The watcher uses `node:fs` callback-based `watch()` (not the async
 * iterator from `node:fs/promises`) so we can `.close()` it cleanly.
 */

import { watch, type FSWatcher } from "node:fs";
import { resolve, relative } from "node:path";

// ── Constants ───────────────────────────────────────────────────────────

/** Default timeout (ms) after which a queued decision is released regardless. */
export const QUEUE_TIMEOUT_MS = 60_000;

// ── Parsing ─────────────────────────────────────────────────────────────

/**
 * Parsed DECISION variants.
 *
 * - `merge`        — MERGE <src> INTO <dst>
 * - `delete`       — DELETE <filepath>
 * - `update-links` — UPDATE-LINKS <filepath>
 * - `freeform`     — anything else addressed to @org-worker-N
 */
export type DecisionAction =
  | { kind: "merge"; worker: string; src: string; dst: string }
  | { kind: "delete"; worker: string; filePath: string }
  | { kind: "update-links"; worker: string; filePath: string }
  | { kind: "freeform"; worker: string };

/** Regex patterns for structured DECISION parsing. */
const RE_MERGE = /^DECISION:\s*@(org-worker-\d+)\s+MERGE\s+(\S+)\s+INTO\s+(\S+)/i;
const RE_DELETE = /^DECISION:\s*@(org-worker-\d+)\s+DELETE\s+(\S+)/i;
const RE_UPDATE_LINKS = /^DECISION:\s*@(org-worker-\d+)\s+UPDATE-LINKS\s+(\S+)/i;
const RE_FREEFORM = /^DECISION:\s*@(org-worker-\d+)/i;

/**
 * Parse a DECISION message into a structured action.
 * Returns `undefined` if the message is not a DECISION.
 *
 * NOTE: `@all-workers` decisions intentionally return `undefined` here
 * because the regex only matches `@org-worker-\d+`. This is correct —
 * `@all-workers` decisions are broadcast to all workers by the SSE relay
 * routing logic and do not need file-based sequencing via DecisionQueue.
 */
export function parseDecision(message: string): DecisionAction | undefined {
  let m: RegExpMatchArray | null;

  m = message.match(RE_MERGE);
  if (m) return { kind: "merge", worker: m[1]!, src: m[2]!, dst: m[3]! };

  m = message.match(RE_DELETE);
  if (m) return { kind: "delete", worker: m[1]!, filePath: m[2]! };

  m = message.match(RE_UPDATE_LINKS);
  if (m) return { kind: "update-links", worker: m[1]!, filePath: m[2]! };

  m = message.match(RE_FREEFORM);
  if (m) return { kind: "freeform", worker: m[1]! };

  return undefined;
}

// ── Queued decision ─────────────────────────────────────────────────────

/** A DELETE decision waiting for a MERGE to complete. */
export interface QueuedDecision {
  /** Relay target (worker session). */
  target: { id: string; label: string };
  /** Full relay text to send when released. */
  relayText: string;
  /** Always "DELETE" — only DELETEs are queued. */
  action: "DELETE";
  /** The file this DELETE operates on (the merge source). */
  filePath: string;
  /** The merge target file we're waiting to see written. */
  blockedBy: string;
  /** Timestamp (ms) when the decision was queued. */
  queuedAt: number;
  /** Timeout handle — cleared when the decision is released. */
  timer: ReturnType<typeof setTimeout>;
}

// ── Relay callback ──────────────────────────────────────────────────────

/**
 * Callback that the queue invokes to relay a decision to a worker.
 * The caller provides the actual `promptAsync` call.
 */
export type RelayFn = (
  target: { id: string; label: string },
  relayText: string,
) => Promise<void>;

// ── DecisionQueue ───────────────────────────────────────────────────────

/**
 * Filesystem-watched decision queue.
 *
 * Instantiated once per `runParallel()` invocation.  Call `start()` before
 * the SSE relay loop and `stop()` in the `finally` block.
 */
export class DecisionQueue {
  /** Files that have a pending MERGE read (source → merge-target). */
  private pendingReads = new Map<string, string>();

  /** Queued DELETE decisions blocked on a pending MERGE. */
  private queue: QueuedDecision[] = [];

  /** The filesystem watcher (recursive), or null if not started. */
  private watcher: FSWatcher | null = null;

  /** Absolute path to the documentation destination directory. */
  private readonly destPath: string;

  /** Timeout in ms for queued decisions. */
  private readonly timeoutMs: number;

  /** Relay callback provided by the caller. */
  private readonly relay: RelayFn;

  /** Optional verbose logger. */
  private readonly verbose?: (msg: string) => void;

  constructor(opts: {
    destPath: string;
    relay: RelayFn;
    timeoutMs?: number;
    verbose?: (msg: string) => void;
  }) {
    this.destPath = resolve(opts.destPath);
    this.relay = opts.relay;
    this.timeoutMs = opts.timeoutMs ?? QUEUE_TIMEOUT_MS;
    this.verbose = opts.verbose;
  }

  // ── Lifecycle ───────────────────────────────────────────────────────

  /**
   * Start the filesystem watcher on the destination directory.
   * Must be called before processing any decisions.
   */
  start(): void {
    if (this.watcher) return; // already running

    try {
      this.watcher = watch(
        this.destPath,
        { recursive: true },
        (_eventType, filename) => {
          if (!filename) return;
          // Normalize: fs.watch may return OS-native separators
          const relPath = filename.replace(/\\/g, "/");
          this.onFileChange(relPath);
        },
      );

      // Suppress watcher errors (e.g., ENOENT if dir is deleted)
      this.watcher.on("error", () => {});

      if (this.verbose) {
        this.verbose(`[decision-queue] Watcher started on ${this.destPath}`);
      }
    } catch {
      // If fs.watch fails (e.g., dir doesn't exist yet), proceed without
      // it — timeouts and worker completion will still release queued items.
      if (this.verbose) {
        this.verbose(`[decision-queue] Could not start watcher — using timeout fallback`);
      }
    }
  }

  /**
   * Stop the filesystem watcher and release all queued decisions.
   * Call in the `finally` block of `runParallel()`.
   */
  stop(): void {
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }

    // Release all remaining queued decisions
    this.releaseAll("stop");
  }

  // ── Public API ──────────────────────────────────────────────────────

  /**
   * Process a parsed DECISION and either relay it immediately or queue it.
   *
   * @param action    - Parsed decision action.
   * @param target    - The worker session to relay to.
   * @param relayText - Full relay text string.
   */
  async handleDecision(
    action: DecisionAction,
    target: { id: string; label: string },
    relayText: string,
  ): Promise<void> {
    switch (action.kind) {
      case "merge":
        // Record that the source file has a pending read
        this.pendingReads.set(action.src, action.dst);
        if (this.verbose) {
          this.verbose(
            `[decision-queue] MERGE ${action.src} INTO ${action.dst} — pending read recorded`,
          );
        }
        // Relay the MERGE immediately
        await this.relay(target, relayText);
        break;

      case "delete":
        if (this.pendingReads.has(action.filePath)) {
          // Block this DELETE until the MERGE completes
          const blockedBy = this.pendingReads.get(action.filePath)!;
          this.enqueue(target, relayText, action.filePath, blockedBy);
        } else {
          // No pending MERGE — relay immediately
          await this.relay(target, relayText);
        }
        break;

      case "update-links":
      case "freeform":
        // Always relay immediately
        await this.relay(target, relayText);
        break;
    }
  }

  /**
   * Called when a worker completes.  Releases any queued decisions that
   * were blocked on actions by that worker (identified by label match
   * in the target).
   */
  releaseForWorker(workerLabel: string): void {
    const toRelease = this.queue.filter((q) => {
      // Release decisions targeting this worker OR blocked by files
      // this worker was responsible for merging
      return q.target.label === workerLabel;
    });

    for (const item of toRelease) {
      this.release(item, "worker-complete");
    }
  }

  /**
   * Returns the number of currently queued (blocked) decisions.
   */
  get pendingCount(): number {
    return this.queue.length;
  }

  /**
   * Returns a snapshot of pending reads (source → merge-target).
   * Useful for testing.
   */
  get pendingReadSnapshot(): ReadonlyMap<string, string> {
    return new Map(this.pendingReads);
  }

  // ── Internal ────────────────────────────────────────────────────────

  /** Enqueue a blocked DELETE decision. */
  private enqueue(
    target: { id: string; label: string },
    relayText: string,
    filePath: string,
    blockedBy: string,
  ): void {
    const timer = setTimeout(() => {
      this.release(item, "timeout");
    }, this.timeoutMs);

    const item: QueuedDecision = {
      target,
      relayText,
      action: "DELETE",
      filePath,
      blockedBy,
      queuedAt: Date.now(),
      timer,
    };

    this.queue.push(item);

    if (this.verbose) {
      this.verbose(
        `[decision-queue] DELETE ${filePath} queued — waiting for MERGE target ${blockedBy}`,
      );
    }
  }

  /**
   * Release a single queued decision — relay it and remove from queue.
   */
  private release(item: QueuedDecision, reason: string): void {
    const idx = this.queue.indexOf(item);
    if (idx === -1) return; // already released

    this.queue.splice(idx, 1);
    clearTimeout(item.timer);

    // Remove the pending read since the MERGE is considered done
    this.pendingReads.delete(item.filePath);

    if (this.verbose) {
      this.verbose(
        `[decision-queue] Releasing DELETE ${item.filePath} (${reason})`,
      );
    }

    // Fire-and-forget — don't block the watcher/timer callback
    void this.relay(item.target, item.relayText).catch((err: unknown) => {
      if (this.verbose) {
        this.verbose(
          `[decision-queue] Relay failed for DELETE ${item.filePath}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    });
  }

  /** Release all queued decisions (used during stop/cleanup). */
  private releaseAll(reason: string): void {
    // Copy to avoid mutation during iteration
    const items = [...this.queue];
    for (const item of items) {
      this.release(item, reason);
    }
  }

  /**
   * Filesystem watcher callback.  When a file in the destination directory
   * changes, check if it matches a merge target and release blocked DELETEs.
   */
  private onFileChange(relPath: string): void {
    // Check if any queued DELETE is blocked by this file being written
    const toRelease = this.queue.filter((q) => q.blockedBy === relPath);

    if (toRelease.length > 0 && this.verbose) {
      this.verbose(
        `[decision-queue] File change detected: ${relPath} — releasing ${toRelease.length} queued decision(s)`,
      );
    }

    for (const item of toRelease) {
      this.release(item, "fs-watch");
    }
  }
}
