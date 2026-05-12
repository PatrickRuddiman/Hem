/**
 * Shared base class for Hem's parallel-pass coordinator agents.
 *
 * Both {@link ArbiterAgent} (organization pass) and
 * {@link CrossRefArbiterAgent} (cross-reference pass) follow the same
 * two-phase lifecycle:
 *
 *   1. `run()`     — create the session and fire the initial prompt via
 *                    `promptAsync` (fire-and-forget). Returns `{ sessionId }`
 *                    so the caller can register it in the SSE relay map.
 *   2. `wrapUp()`  — send a final prompt asking the arbiter to issue any
 *                    remaining DECISION messages. Intentionally non-fatal:
 *                    workers have already produced their edits.
 *
 * The only differences between the two arbiters are:
 *   - log tag (`arbiter` vs `xref-arbiter`)
 *   - session title (`Hem: arbiter` vs `Hem: xref-arbiter`)
 *   - OpenCode agent field (`hem-org` vs `hem-xref`)
 *   - the body of the initial prompt (provided by subclass `makePrompt`)
 *
 * `BaseArbiter` factors out the lifecycle skeleton; subclasses provide
 * the four configuration values above.
 */

import type { Provider } from "../providers/types.js";
import { isAuthExpired, AuthExpiredError } from "../auth.js";
import { BaseAgent } from "./base-agent.js";
import type { WorkerAssignment } from "./organization-agent.js";

/**
 * Shared shape for arbiter prompt parameters. Both
 * {@link ArbiterPromptParams} and {@link CrossRefArbiterPromptParams}
 * are structural aliases for this type.
 */
export interface BaseArbiterPromptParams {
  /** Project name. */
  projectName: string;
  /** Absolute path to the destination directory. */
  destinationPath: string;
  /** ALL documentation files (for full awareness). */
  allDocFiles: string[];
  /** Worker assignments mapping each worker label to its owned files. */
  workerAssignments: WorkerAssignment[];
}

/**
 * Abstract base for arbiter coordinator agents. Concrete subclasses
 * override the four `protected` configuration fields and `makePrompt`.
 */
export abstract class BaseArbiter<
  P extends BaseArbiterPromptParams = BaseArbiterPromptParams,
> extends BaseAgent {
  /** Short tag used in verbose log lines. */
  protected abstract readonly tag: string;
  /** Human-readable session title shown in the OpenCode session UI. */
  protected abstract readonly sessionTitle: string;
  /** OpenCode agent name routed to in `body.agent`. */
  protected abstract readonly agentField: string;

  constructor(provider: Provider) {
    super(provider);
  }

  /**
   * Subclass hook: build the initial prompt body. Called once from {@link run}.
   */
  protected abstract makePrompt(params: P): string;

  /**
   * Create the arbiter session and fire its initial prompt.
   *
   * The initial prompt uses `promptAsync` (fire-and-forget) because the
   * arbiter sits idle until it receives broadcasts from workers.
   *
   * @returns `{ sessionId }` so the caller can register the session for
   *   SSE relaying and later call {@link wrapUp}.
   * @throws {AuthExpiredError} If session creation or the initial prompt
   *   fails due to authentication expiry.
   */
  async run(params: P, verbose?: (msg: string) => void): Promise<{ sessionId: string }> {
    const prompt = this.makePrompt(params);
    if (verbose) {
      verbose(`[${this.tag}] prompt ${prompt.length.toLocaleString()} chars`);
    }

    const sessionId = await this.createSession(this.sessionTitle);
    if (verbose) {
      verbose(`[${this.tag}] session ${sessionId}`);
    }

    try {
      await this.provider.session.promptAsync({
        path: { id: sessionId },
        body: {
          parts: [{ type: "text" as const, text: prompt }],
          agent: this.agentField,
        },
      });
    } catch (err: unknown) {
      if (isAuthExpired(err)) {
        throw new AuthExpiredError("the configured provider", err);
      }
      throw err;
    }

    if (verbose) {
      verbose(`[${this.tag}] initial prompt sent (listening for broadcasts)`);
    }

    return { sessionId };
  }

  /**
   * Send the wrap-up prompt after all workers have completed.
   *
   * Asks the arbiter to issue any remaining DECISION messages and emit
   * its final `{ "status": "complete" }` response.
   *
   * Intentionally **non-fatal** — workers have already made their edits;
   * a wrap-up failure does not block the pipeline.
   */
  async wrapUp(sessionId: string, verbose?: (msg: string) => void): Promise<void> {
    if (verbose) {
      verbose(`[${this.tag}] all workers done, sending wrap-up prompt`);
    }

    try {
      const wrapUpResponse = await this.provider.prompt(
        sessionId,
        "All workers have completed their tasks. If you have any remaining " +
          "DECISION messages to issue, broadcast them now. Otherwise, output your " +
          'final `{ "status": "complete" }` response.',
        { agent: this.agentField },
      );
      if (verbose) {
        verbose(`[${this.tag}] wrap-up response (${(wrapUpResponse ?? "").length} chars)`);
      }
    } catch (err: unknown) {
      if (verbose) {
        verbose(`[${this.tag}] ⚠ wrap-up failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}
