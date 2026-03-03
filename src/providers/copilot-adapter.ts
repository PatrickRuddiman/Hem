/**
 * Copilot SDK session adapter for Hem.
 *
 * Bridges the Copilot SDK's event-driven API to Hem's polling-based
 * {@link SessionClient} contract. The adapter wraps a `CopilotClient`
 * instance, maintains an in-memory session registry and status tracking,
 * stores completed session messages, and provides an `event.subscribe()`
 * implementation that yields `session.created` events from the Copilot
 * client's lifecycle events.
 *
 * Agents interact with the adapter through the same `SessionClient`
 * interface used by the OpenCode provider — no agent code needs to
 * change when switching backends.
 */

import type { SessionClient, SessionStatus, MessagePart, SseEvent } from "../session.js";

// ── Copilot SDK Interfaces ──────────────────────────────────────────────

/**
 * Minimal interface for a Copilot session, matching the subset of
 * `CopilotSession` from `@github/copilot-sdk` used by the adapter.
 */
export interface CopilotSessionLike {
  sessionId: string;
  send(options: { prompt: string }): Promise<string>;
  abort(): Promise<void>;
  destroy(): Promise<void>;
  getMessages(): Promise<Array<{ type: string; data?: { content?: string } }>>;
  on(eventType: string, handler: (...args: unknown[]) => void): () => void;
}

/**
 * Minimal interface for a Copilot client, matching the subset of
 * `CopilotClient` from `@github/copilot-sdk` used by the adapter.
 */
export interface CopilotClientLike {
  createSession(config?: {
    model?: string;
    onPermissionRequest?: (request: { allow(): void; deny(): void }) => void;
  }): Promise<CopilotSessionLike>;
  deleteSession(sessionId: string): Promise<void>;
  on(eventType: string, handler: (...args: unknown[]) => void): () => void;
}

// ── Message Conversion Helper ───────────────────────────────────────────

/**
 * Converts Copilot SDK `SessionEvent[]` (from `getMessages()`) to Hem's
 * `MessagePart[]` format.
 *
 * Maps `assistant.message` events to text parts and `tool.execution_complete`
 * events to tool parts with completed status.
 */
function convertCopilotMessages(
  events: Array<{ type: string; data?: { content?: string } }>,
): MessagePart[] {
  const parts: MessagePart[] = [];
  for (const event of events) {
    if (event.type === "assistant.message" && event.data?.content) {
      parts.push({ type: "text", text: event.data.content });
    }
    // Map tool events to tool parts if present
    if (event.type === "tool.execution_complete" && event.data) {
      const data = event.data as Record<string, unknown>;
      parts.push({
        type: "tool",
        tool: (data.toolName as string) ?? undefined,
        state: {
          status: "completed",
          output: typeof data.result === "string" ? data.result : JSON.stringify(data.result),
        },
      });
    }
  }
  return parts;
}

// ── Copilot Session Adapter ─────────────────────────────────────────────

/**
 * Adapter that implements the {@link SessionClient} interface by wrapping
 * a `CopilotClient` instance from the Copilot SDK.
 *
 * Maintains an in-memory session registry (`_sessions`), per-session
 * status tracking (`_statusMap`), and a message store (`_messageStore`)
 * populated when sessions complete. The `SessionTracker` polls
 * `session.status()` and treats absence from the status map as "done".
 *
 * @example
 * ```ts
 * const adapter = new CopilotSessionAdapter(copilotClient, "gpt-5");
 * const { data } = await adapter.session.create();
 * // ... use adapter as a SessionClient ...
 * ```
 */
export class CopilotSessionAdapter implements SessionClient {
  public readonly session: SessionClient["session"];
  public readonly event: SessionClient["event"];

  private _client: CopilotClientLike;
  private _model: string;
  private _sessions: Map<string, CopilotSessionLike>;
  private _statusMap: Map<string, SessionStatus>;
  private _messageStore: Map<string, MessagePart[]>;

  constructor(client: CopilotClientLike, model: string) {
    this._client = client;
    this._model = model;
    this._sessions = new Map();
    this._statusMap = new Map();
    this._messageStore = new Map();

    // Capture `this` for use in closures
    const self = this;

    this.session = {
      create: async (_options) => {
        try {
          const copilotSession = await self._client.createSession({
            model: self._model || undefined,
            onPermissionRequest: (req) => req.allow(),
          });
          const sessionId = copilotSession.sessionId;

          // Register in session registry
          self._sessions.set(sessionId, copilotSession);

          // Set initial status to idle
          self._statusMap.set(sessionId, { type: "idle" });

          // Listen for session completion — remove from status map to signal
          // the SessionTracker that the session is done, then fetch all
          // messages and store them for later retrieval.
          copilotSession.on("session.idle", () => {
            self._statusMap.delete(sessionId);

            // Fetch and store the definitive message set
            void copilotSession.getMessages().then((events) => {
              self._messageStore.set(
                sessionId,
                convertCopilotMessages(events),
              );
            });
          });

          return { data: { id: sessionId } };
        } catch (error: unknown) {
          return { error };
        }
      },

      promptAsync: async (options) => {
        try {
          const sessionId = options.path.id;
          const copilotSession = self._sessions.get(sessionId);
          if (!copilotSession) {
            return { error: "Session not found" };
          }

          // Concatenate all text parts into a single prompt string
          const prompt = options.body.parts
            .map((part) => part.text)
            .join("\n");

          // Mark session as busy
          self._statusMap.set(sessionId, { type: "busy" });

          // Fire-and-forget — the session.idle handler handles completion
          await copilotSession.send({ prompt });

          return { data: undefined };
        } catch (error: unknown) {
          return { error };
        }
      },

      status: async (_options) => {
        return { data: Object.fromEntries(self._statusMap) };
      },

      messages: async (options) => {
        const sessionId = options.path.id;
        const storedParts = self._messageStore.get(sessionId);
        if (storedParts && storedParts.length > 0) {
          return {
            data: [{ info: { role: "assistant" }, parts: storedParts }],
          };
        }
        return { data: [] };
      },

      abort: async (options) => {
        const sessionId = options.path.id;
        const copilotSession = self._sessions.get(sessionId);
        if (!copilotSession) {
          return { data: false };
        }
        try {
          await copilotSession.abort();
          self._statusMap.delete(sessionId);
          return { data: true };
        } catch (error: unknown) {
          return { error };
        }
      },

      delete: async (options) => {
        const sessionId = options.path.id;
        const copilotSession = self._sessions.get(sessionId);
        if (!copilotSession) {
          return { data: false };
        }
        try {
          await copilotSession.destroy();
          await self._client.deleteSession(sessionId);

          // Clean up all internal state
          self._sessions.delete(sessionId);
          self._statusMap.delete(sessionId);
          self._messageStore.delete(sessionId);

          return { data: true };
        } catch (error: unknown) {
          return { error };
        }
      },
    };

    this.event = {
      subscribe: async (_options) => {
        const eventQueue: SseEvent[] = [];
        let waiting: ((value: void) => void) | null = null;

        // Subscribe to session lifecycle events from the Copilot client
        const unsubscribe = self._client.on("session.created", (...args: unknown[]) => {
          const event = args[0] as { sessionId?: string } | undefined;
          const sessionId = event?.sessionId;
          if (sessionId) {
            eventQueue.push({
              type: "session.created",
              properties: {
                session: { id: sessionId, parentID: undefined },
              },
            });
            waiting?.();
            waiting = null;
          }
        });

        const stream: AsyncGenerator<SseEvent, void, unknown> = (async function* () {
          try {
            while (true) {
              while (eventQueue.length > 0) {
                yield eventQueue.shift()!;
              }
              await new Promise<void>((resolve) => {
                waiting = resolve;
              });
            }
          } finally {
            unsubscribe();
          }
        })();

        return { stream };
      },
    };
  }
}

// ── Factory Function ────────────────────────────────────────────────────

/**
 * Creates a {@link CopilotSessionAdapter} wrapping the given Copilot client.
 *
 * @param client - A `CopilotClient` instance (or compatible mock).
 * @param model  - The model ID to use for session creation (e.g., "gpt-5").
 * @returns A `SessionClient`-compatible adapter.
 */
export function createCopilotAdapter(
  client: CopilotClientLike,
  model: string,
): CopilotSessionAdapter {
  return new CopilotSessionAdapter(client, model);
}
