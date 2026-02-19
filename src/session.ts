/**
 * OpenCode session utilities for hemline.
 *
 * Provides the `SessionClient` interface, the centralized `SessionTracker`
 * for monitoring session completion, the shared `promptAndWait()` helper
 * for sending prompts, JSON extraction, and manifest parsing helpers
 * used by agent classes.
 *
 * `promptAndWait()` uses the async prompt flow:
 *   1. `session.promptAsync()` — fire the prompt without blocking
 *   2. Register the session with the centralized `SessionTracker`
 *   3. Wait for the tracker to resolve (session disappears from the
 *      server's status map, meaning it has completed)
 *   4. Read `session.messages()` to extract the response
 *   5. If the hard ceiling is hit, recover file list from tool history
 *      (PatchPart.files entries written by the edit tool)
 *
 * LLM-specific prompt building and session orchestration have been
 * extracted into dedicated agent classes under `src/agents/`.
 */

import type { AgentManifest } from "./types.js";
import { isAuthExpired, AuthExpiredError } from "./auth.js";

// ── Constants ───────────────────────────────────────────────────────────

/** How often the tracker polls session status (ms). */
export const POLL_INTERVAL_MS = 1_000;

/** Hard ceiling timeout — if a session hasn't completed after this long,
 *  give up and recover from tool history (ms). */
export const MAX_PROMPT_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes

// ── Types ───────────────────────────────────────────────────────────────

/**
 * Status of an individual session as reported by the OpenCode server.
 */
export interface SessionStatus {
  type: "idle" | "busy" | "retry";
  /** Present when type is "retry". */
  attempt?: number;
  message?: string;
  next?: number;
}

/**
 * A part from a message response. This is the union of all part types
 * the SDK may return. We keep it loose to avoid coupling to every SDK
 * part variant — callers inspect `type` to narrow.
 */
export interface MessagePart {
  type: string;
  text?: string;
  /** Present on "patch" parts — lists file paths the edit tool touched. */
  files?: string[];
  /** Present on "tool" parts — name of the tool invoked. */
  tool?: string;
  /** Present on "tool" parts — tool call state with input/output. */
  state?: {
    status?: string;
    input?: Record<string, unknown>;
    output?: string;
  };
}

/**
 * Minimal client interface required by agents.
 *
 * Mirrors the subset of `OpencodeClient` used for session creation,
 * async prompting, status polling, and message retrieval.
 * Easy to mock in tests without importing the SDK.
 */
export interface SessionClient {
  session: {
    create(options?: {
      body?: { title?: string };
    }): Promise<{ data?: { id: string }; error?: unknown }>;

    promptAsync(options: {
      path: { id: string };
      body: {
        parts: Array<{ type: "text"; text: string }>;
        agent?: string;
      };
    }): Promise<{ data?: void; error?: unknown }>;

    status(options?: {
      query?: { directory?: string };
    }): Promise<{
      data?: Record<string, SessionStatus>;
      error?: unknown;
    }>;

    messages(options: {
      path: { id: string };
    }): Promise<{
      data?: Array<{
        info: { role: string };
        parts: Array<MessagePart>;
      }>;
      error?: unknown;
    }>;

    abort(options: {
      path: { id: string };
    }): Promise<{ data?: boolean; error?: unknown }>;

    delete(options: {
      path: { id: string };
    }): Promise<{ data?: boolean; error?: unknown }>;
  };

  event: {
    subscribe(options?: {
      query?: { directory?: string };
    }): Promise<{
      stream: AsyncGenerator<SseEvent, void, unknown>;
    }>;
  };
}

// ── SSE Event Types ──────────────────────────────────────────────────────

/**
 * Minimal SSE event type for broadcast interception.
 * We only need to match `message.part.updated` and `session.created` events.
 */
export interface SseEvent {
  type: string;
  properties: Record<string, unknown>;
}

// ── Session Tracker ─────────────────────────────────────────────────────

/** Internal state for a tracked session. */
interface TrackedSession {
  label: string;
  startedAt: number;
  deadline: number;
  resolve: (result: "done" | "timeout") => void;
  reject: (error: Error) => void;
}

/**
 * Centralized session completion tracker.
 *
 * Runs a single poll loop that calls `GET /session/status` once per
 * interval and resolves individual session promises as they disappear
 * from the server's status map (meaning they have completed).
 *
 * The OpenCode server only reports actively-processing sessions in the
 * status map — completed sessions are removed entirely. The tracker
 * exploits this: "present in map" = busy, "absent from map" = done.
 *
 * The poll loop is lazy: it starts on the first `track()` call and
 * pauses when the tracked set becomes empty.
 */
export interface SessionTracker {
  /**
   * Register a session ID to track.
   *
   * @param sessionId - The session to monitor.
   * @param label     - Human-readable label for logging (e.g., group ID).
   *                    Defaults to truncated session ID.
   * @returns A promise that resolves to `"done"` when the session completes,
   *          or `"timeout"` if the per-session deadline is exceeded.
   */
  track(sessionId: string, label?: string): Promise<"done" | "timeout">;

  /** Stop the poll loop and clean up. */
  stop(): void;
}

/**
 * Format elapsed time as a compact human-readable string.
 * @internal
 */
function formatElapsedCompact(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds}s`;
}

/**
 * Creates a centralized session tracker.
 *
 * @param client  - The OpenCode SDK client (for `session.status()`).
 * @param options - Configuration: verbose logger, poll interval, per-session timeout.
 * @returns A `SessionTracker` instance.
 */
export function createSessionTracker(
  client: SessionClient,
  options?: {
    verbose?: (msg: string) => void;
    pollIntervalMs?: number;
    maxTimeoutMs?: number;
  },
): SessionTracker {
  const verbose = options?.verbose;
  const interval = options?.pollIntervalMs ?? POLL_INTERVAL_MS;
  const ceiling = options?.maxTimeoutMs ?? MAX_PROMPT_TIMEOUT_MS;

  const tracked = new Map<string, TrackedSession>();
  let intervalHandle: ReturnType<typeof setInterval> | null = null;

  function startLoop(): void {
    if (intervalHandle !== null) return;
    intervalHandle = setInterval(pollOnce, interval);
  }

  function stopLoop(): void {
    if (intervalHandle !== null) {
      clearInterval(intervalHandle);
      intervalHandle = null;
    }
  }

  async function pollOnce(): Promise<void> {
    if (tracked.size === 0) {
      stopLoop();
      return;
    }

    let statusMap: Record<string, SessionStatus> = {};

    try {
      const result = await client.session.status();

      if (result.error) {
        if (isAuthExpired(result.error)) {
          // Auth expired — reject ALL tracked sessions
          const err = new AuthExpiredError("the configured provider", result.error);
          for (const [id, entry] of tracked) {
            entry.reject(err);
            tracked.delete(id);
          }
          stopLoop();
          return;
        }
        // Transient error — skip this poll cycle
        if (verbose) verbose(`[tracker] Status poll error: ${String(result.error)}`);
        return;
      }

      statusMap = result.data ?? {};
    } catch (err: unknown) {
      if (isAuthExpired(err)) {
        const authErr = new AuthExpiredError("the configured provider", err);
        for (const [id, entry] of tracked) {
          entry.reject(authErr);
          tracked.delete(id);
        }
        stopLoop();
        return;
      }
      // Transient error — skip this poll cycle
      if (verbose) verbose(`[tracker] Status poll error: ${String(err)}`);
      return;
    }

    const now = Date.now();

    for (const [sessionId, entry] of tracked) {
      // Check timeout first
      if (now >= entry.deadline) {
        const elapsed = formatElapsedCompact(now - entry.startedAt);
        if (verbose) {
          verbose(
            `[tracker] \u2717 "${entry.label}" timed out (${tracked.size - 1} active, ${elapsed})`,
          );
        }
        entry.resolve("timeout");
        tracked.delete(sessionId);
        continue;
      }

      // If session is NOT in the status map, it has completed
      const status = statusMap[sessionId];
      if (!status) {
        const elapsed = formatElapsedCompact(now - entry.startedAt);
        if (verbose) {
          verbose(
            `[tracker] \u2713 "${entry.label}" done (${tracked.size - 1} active, ${elapsed})`,
          );
        }
        entry.resolve("done");
        tracked.delete(sessionId);
      }
      // If present as "busy" or "retry", still working — do nothing
    }

    // Pause poll loop if no sessions remain
    if (tracked.size === 0) {
      stopLoop();
    }
  }

  return {
    track(sessionId: string, label?: string): Promise<"done" | "timeout"> {
      const displayLabel = label ?? sessionId.slice(0, 20) + "...";

      return new Promise<"done" | "timeout">((resolve, reject) => {
        tracked.set(sessionId, {
          label: displayLabel,
          startedAt: Date.now(),
          deadline: Date.now() + ceiling,
          resolve,
          reject,
        });

        if (verbose) {
          verbose(
            `[tracker] \u00B7 Tracking "${displayLabel}" (${tracked.size} active)`,
          );
        }

        startLoop();
      });
    },

    stop(): void {
      stopLoop();
      // Resolve any remaining tracked sessions as timeout
      for (const [id, entry] of tracked) {
        entry.resolve("timeout");
        tracked.delete(id);
      }
    },
  };
}

// ── Prompt helper ────────────────────────────────────────────────────────

/**
 * Sends a prompt to an OpenCode session and returns the complete response.
 *
 * Uses the async prompt flow:
 *   1. `session.promptAsync()` fires the prompt without blocking.
 *   2. Registers the session with the centralized `SessionTracker` and
 *      waits for it to complete (disappear from the status map).
 *   3. Reads `session.messages()` to extract the assistant's response.
 *   4. If the hard ceiling is hit, recovers file paths from tool history.
 *
 * @param client    - The OpenCode SDK client.
 * @param sessionId - The session to prompt.
 * @param parts     - The message parts to send.
 * @param options   - Settings: tracker (required), verbose callback, agent selection.
 * @returns The response parts from the assistant message.
 * @throws {AuthExpiredError} If auth expires during the API call.
 * @throws {Error} If the prompt fails to be accepted.
 */
export async function promptAndWait(
  client: SessionClient,
  sessionId: string,
  parts: Array<{ type: "text"; text: string }>,
  options: {
    verbose?: (msg: string) => void;
    agent?: string;
    tracker: SessionTracker;
    /** Human-readable label for tracker logging. */
    label?: string;
  },
): Promise<Array<MessagePart>> {
  const verbose = options.verbose;

  // ── Step 1: Fire the prompt asynchronously ─────────────────────────
  if (verbose) verbose(`[opencode] Sending prompt to session ${sessionId}...`);

  try {
    const asyncResult = await client.session.promptAsync({
      path: { id: sessionId },
      body: { parts, agent: options.agent },
    });

    if (asyncResult.error) {
      if (isAuthExpired(asyncResult.error)) {
        throw new AuthExpiredError("the configured provider", asyncResult.error);
      }
      throw new Error(`Prompt rejected: ${String(asyncResult.error)}`);
    }
  } catch (err: unknown) {
    if (err instanceof AuthExpiredError) throw err;
    if (isAuthExpired(err)) {
      throw new AuthExpiredError("the configured provider", err);
    }
    throw err;
  }

  // ── Step 2: Wait for session to complete via centralized tracker ────
  const trackResult = await options.tracker.track(sessionId, options.label);

  // ── Step 3: Read messages ──────────────────────────────────────────
  const messages = await readSessionMessages(client, sessionId);
  const lastAssistant = findLastAssistantMessage(messages);

  if (!lastAssistant) {
    if (verbose) verbose(`[opencode] No assistant message found in session ${sessionId}`);
    return [];
  }

  const responseParts = lastAssistant.parts;

  if (trackResult === "timeout") {
    // ── Step 4: Timeout — recover from tool history ──────────────────
    if (verbose) {
      verbose(`[opencode] Session ${sessionId} timed out, recovering from tool history...`);
    }
    const recoveredFiles = extractFilesFromToolHistory(messages);

    if (recoveredFiles.length > 0) {
      if (verbose) {
        verbose(`[opencode] Recovered ${recoveredFiles.length} file(s) from tool history`);
      }
      // Return a synthetic text part containing the recovered manifest
      return [{
        type: "text",
        text: JSON.stringify({ filesWritten: recoveredFiles }),
      }];
    }

    // No files recovered — return whatever response parts exist (may be empty)
    if (verbose) {
      verbose(`[opencode] No files recovered from tool history`);
    }
  }

  if (verbose) {
    const textLen = responseParts
      .filter((p) => p.type === "text")
      .reduce((sum, p) => sum + (p.text?.length ?? 0), 0);
    verbose(`[opencode] Response received (${textLen} chars)`);
  }

  return responseParts;
}

// ── Message reading helpers ─────────────────────────────────────────────

/**
 * Reads all messages from a session.
 *
 * @throws {AuthExpiredError} If auth expires during the API call.
 */
async function readSessionMessages(
  client: SessionClient,
  sessionId: string,
): Promise<Array<{ info: { role: string }; parts: Array<MessagePart> }>> {
  let result: Awaited<ReturnType<typeof client.session.messages>>;
  try {
    result = await client.session.messages({ path: { id: sessionId } });
  } catch (err: unknown) {
    if (isAuthExpired(err)) {
      throw new AuthExpiredError("the configured provider", err);
    }
    throw err;
  }

  if (result.error) {
    if (isAuthExpired(result.error)) {
      throw new AuthExpiredError("the configured provider", result.error);
    }
    throw new Error(`Failed to read messages: ${String(result.error)}`);
  }

  return result.data ?? [];
}

/**
 * Finds the last assistant message in a message list.
 */
function findLastAssistantMessage(
  messages: Array<{ info: { role: string }; parts: Array<MessagePart> }>,
): { info: { role: string }; parts: Array<MessagePart> } | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.info.role === "assistant") {
      return messages[i];
    }
  }
  return undefined;
}

// ── Tool history extraction ─────────────────────────────────────────────

/**
 * Extracts file paths from tool call history in session messages.
 *
 * Looks for `PatchPart` entries (type `"patch"`) which contain a
 * `files` array of paths the edit tool wrote. This is the fallback
 * when the agent wrote files but didn't produce a JSON manifest.
 *
 * @param messages - All messages from the session.
 * @returns Deduplicated array of file paths.
 */
export function extractFilesFromToolHistory(
  messages: Array<{ info: { role: string }; parts: Array<MessagePart> }>,
): string[] {
  const files = new Set<string>();

  for (const msg of messages) {
    for (const part of msg.parts) {
      // PatchPart — has files array
      if (part.type === "patch" && Array.isArray(part.files)) {
        for (const f of part.files) {
          if (typeof f === "string" && f.endsWith(".md")) {
            files.add(f);
          }
        }
      }
    }
  }

  return [...files].sort();
}

// ── Sleep helper ────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * Extracts the Markdown content from the OpenCode prompt response.
 *
 * Concatenates all text parts from the response, stripping any wrapping
 * code fences if the LLM returned the content inside a fenced block.
 *
 * @param parts - The response parts from `promptAndWait()`.
 * @returns The extracted Markdown string.
 */
export function extractMarkdown(
  parts: Array<MessagePart>,
): string {
  const textParts = parts.filter(
    (p): p is MessagePart & { text: string } =>
      p.type === "text" && typeof p.text === "string",
  );

  let content = textParts.map((p) => p.text).join("\n");

  // Strip wrapping ```markdown ... ``` fences if present
  const fencePattern = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/;
  const match = content.match(fencePattern);
  if (match) {
    content = match[1]!;
  }

  // Strip preamble text before the first Markdown heading.
  // LLMs sometimes produce commentary like "Now I have a thorough
  // understanding of the codebase..." before the actual document.
  const h1Match = content.search(/^# .+/m);
  if (h1Match > 0) {
    content = content.slice(h1Match);
  }

  return content.trim();
}

/**
 * Extracts a JSON string from an LLM response that may contain preamble text.
 *
 * LLMs often prepend commentary (e.g., "Now I have all the information I need.")
 * before the actual JSON payload.  This function tries three strategies in order:
 *
 * 1. Fenced code block — extracts content from `` ```json ... ``` `` fences.
 * 2. First brace / bracket — locates the first `{` or `[` and the last matching
 *    `}` or `]` to isolate the JSON object/array from surrounding text.
 * 3. Entire string — falls back to returning the full input (for responses that
 *    are already pure JSON).
 *
 * @param response - The raw LLM response string.
 * @returns The extracted JSON substring (not yet parsed).
 */
export function extractJSON(response: string): string {
  // Strategy 1: fenced ```json block
  const fencePattern = /```(?:json)?\s*\n([\s\S]*?)\n```/;
  const fenceMatch = response.match(fencePattern);
  if (fenceMatch) {
    return fenceMatch[1]!;
  }

  // Strategy 2: locate first { or [ and matching last } or ]
  const braceIdx = response.indexOf("{");
  const bracketIdx = response.indexOf("[");

  let startChar: "{" | "[" | null = null;
  let startIdx = -1;

  if (braceIdx >= 0 && (bracketIdx < 0 || braceIdx < bracketIdx)) {
    startChar = "{";
    startIdx = braceIdx;
  } else if (bracketIdx >= 0) {
    startChar = "[";
    startIdx = bracketIdx;
  }

  if (startChar !== null && startIdx >= 0) {
    const endChar = startChar === "{" ? "}" : "]";
    const endIdx = response.lastIndexOf(endChar);
    if (endIdx > startIdx) {
      return response.slice(startIdx, endIdx + 1);
    }
  }

  // Strategy 3: return full string (caller's JSON.parse will validate)
  return response;
}

/**
 * Extracts `relatedFiles` from generated Markdown content.
 *
 * Looks for the "Source Files" or "Related Files" section and extracts file
 * paths from backtick-quoted entries (e.g., `` `src/user/controller.ts` ``).
 *
 * @param content - The generated Markdown content.
 * @returns Array of relative file paths found in the Source Files section.
 */
export function parseRelatedFiles(content: string): string[] {
  const files: string[] = [];
  const lines = content.split("\n");
  let inSection = false;

  for (const line of lines) {
    // Detect start of Source Files / Related Files section
    if (/^##\s+(Source|Related) Files/i.test(line)) {
      inSection = true;
      continue;
    }
    // End section at next heading
    if (inSection && /^##\s+/.test(line)) {
      break;
    }
    // Extract file paths from backtick-quoted list items
    if (inSection) {
      const match = line.match(/`([^`]+)`/);
      if (match) {
        files.push(match[1]!);
      }
    }
  }

  return files;
}

/**
 * Converts a heading string to a URL-friendly slug.
 *
 * @param heading - The heading text.
 * @returns A kebab-case slug (e.g., "Related Files" → "related-files").
 */
export function toSlug(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Extracts key concept names from section content.
 *
 * Looks for backtick-quoted identifiers as a heuristic for concepts.
 *
 * @param content - The section body text.
 * @returns Array of unique concept strings.
 */
export function extractConcepts(content: string): string[] {
  const matches = content.match(/`([^`]+)`/g);
  if (!matches) return [];

  const unique = new Set(
    matches
      .map((m) => m.slice(1, -1))
      .filter((c) => c.length > 0 && !/^\s|\s$/.test(c) && !c.includes("  ")),
  );
  return Array.from(unique);
}

// ── Agent Manifest Extraction ───────────────────────────────────────────

/**
 * Extracts an `AgentManifest` from the LLM response text.
 *
 * Agents that write files directly return a JSON manifest:
 *   `{ "filesWritten": ["path1.md", "path2.md"] }`
 *
 * This function extracts the JSON from the response text (which may
 * contain preamble commentary) and parses it into an `AgentManifest`.
 *
 * @param parts - The response parts from `promptAndWait()`.
 * @returns The parsed `AgentManifest`.
 * @throws If the response does not contain a valid manifest.
 */
export function extractFilesWritten(
  parts: Array<MessagePart>,
): AgentManifest {
  const textParts = parts.filter(
    (p): p is MessagePart & { text: string } =>
      p.type === "text" && typeof p.text === "string",
  );

  const raw = textParts.map((p) => p.text).join("\n");

  if (raw.trim().length === 0) {
    return { filesWritten: [] };
  }

  const jsonStr = extractJSON(raw);

  try {
    const parsed = JSON.parse(jsonStr) as Record<string, unknown>;

    if (Array.isArray(parsed.filesWritten)) {
      return {
        filesWritten: parsed.filesWritten.filter(
          (f): f is string => typeof f === "string",
        ),
      };
    }

    // Fallback: if the response is a flat array of strings
    if (Array.isArray(parsed)) {
      return {
        filesWritten: (parsed as unknown[]).filter(
          (f): f is string => typeof f === "string",
        ),
      };
    }

    return { filesWritten: [] };
  } catch {
    // JSON parsing failed — return empty manifest
    return { filesWritten: [] };
  }
}
