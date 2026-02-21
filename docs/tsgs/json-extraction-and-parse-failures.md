# TSG: JSON Extraction & Parse Failures

This guide covers diagnosis and resolution for failures in extracting and
parsing structured JSON from LLM responses in the Hem exploration pipeline.

## extractJSON() returns invalid JSON

### Symptom

The exploration agent fails with an error like:

```
Model did not return valid ExplorationFindings JSON for group "my-group"
```

Or the parsed JSON is missing required fields.

### How extractJSON() works

The `extractJSON()` function at `src/session.ts:524-557` tries three
extraction strategies in order:

1.  **Fenced code block**: Matches `` ```json ... ``` `` fences using the
    pattern `/```(?:json)?\s*\n([\s\S]*?)\n```/`. Returns the content
    inside the fence.
2.  **First brace/bracket**: Finds the first `{` or `[` in the response
    and the **last** matching `}` or `]`. Returns the substring between
    them (inclusive).
3.  **Entire string**: Falls back to returning the full input. The caller's
    `JSON.parse()` call will determine whether it is valid.

### Common failure modes

| Failure mode | Strategy affected | Cause |
|---|---|---|
| LLM wraps JSON in non-json fence (e.g., `` ```text ``) | Strategy 1 misses it | Falls through to strategy 2, usually succeeds |
| LLM produces commentary with `{` before the JSON | Strategy 2 | Picks up the wrong opening brace; extracted string is not valid JSON |
| LLM produces nested fences | Strategy 1 | The non-greedy `*?` match stops at the first `` ``` ``, potentially truncating |
| LLM produces valid JSON with trailing text | Strategy 2 | Usually succeeds — `lastIndexOf` finds the correct closing brace |
| LLM returns empty response (timeout) | All strategies | Strategy 3 returns empty string; `JSON.parse("")` throws |
| LLM returns markdown instead of JSON | All strategies | Strategy 2 may find incidental braces; parsed result fails validation |

### Diagnosis

1.  **Enable verbose mode** to see the raw response length:
    ```
    [opencode] Response received (4523 chars)
    ```
2.  **Check for empty responses** — if the char count is 0 or very small,
    the session likely timed out or produced no output.
3.  **Check for the specific error message** — `parseResponse()` logs the
    reason for failure when run in verbose mode.

### Resolution

1.  **Re-run the pipeline** — LLM responses are non-deterministic, and a
    retry often produces well-formed JSON.
2.  **Check the model** — smaller or less capable models may not reliably
    produce valid JSON. Ensure you are using a model with strong structured
    output capabilities.
3.  **Check token limits** — if the response is truncated, the model may
    have hit its output token limit. The JSON will be malformed at the
    truncation point.

## parseResponse() returns null

### Symptom

The exploration fails for a specific group even though the LLM produced
a response. The error message indicates invalid JSON or missing fields.

### How parseResponse() works

The static `ExplorationAgent.parseResponse()` method at
`exploration-agent.ts:439-537` performs strict validation after
`extractJSON()` and `JSON.parse()` succeed. It returns `null` (causing the
caller to throw) if any of the following checks fail:

### Validation checklist

| Check | What is validated | Line reference |
|---|---|---|
| Top-level type | Must be a non-null object | `exploration-agent.ts:456-460` |
| `questions` | Must be present and an array | `exploration-agent.ts:463` |
| `integrations` | Must be present and an array | `exploration-agent.ts:464` |
| `complexitySignals` | Must be present and an array | `exploration-agent.ts:465` |
| `crossGroupDependencies` | Must be present and an array | `exploration-agent.ts:466` |
| `styleGuides` | Must be present and an array | `exploration-agent.ts:467` |
| `summary` | Must be present and a string | `exploration-agent.ts:469-472` |
| Each question | Must have `question`, `context`, and `category` (all strings) | `exploration-agent.ts:478-486` |
| Question category | Must be one of: `operational`, `conceptual`, `architectural`, `troubleshooting` | `exploration-agent.ts:488-495` |
| Each integration | Must have `name`, `type`, `sourceLocations`, `operationalQuestions` | `exploration-agent.ts:500-508` |
| Integration type | Must be one of: `api`, `database`, `queue`, `cache`, `storage`, `auth`, `other` | `exploration-agent.ts:510-516` |
| Each complexity signal | Must have `type`, `description`, `involvedFiles`, `diagramType` | `exploration-agent.ts:519-524` |
| Each cross-group dep | Must be a string | `exploration-agent.ts:527` |
| Each style guide | Must have `name`, `filePath`, `type`, `description` | `exploration-agent.ts:530-534` |
| `groupId` | If present, uses the LLM's value; if absent, falls back to expected group ID | `exploration-agent.ts:474-476` |

### Common validation failures

| Failure | Typical cause | Fix |
|---|---|---|
| Missing `questions` array | LLM used a different field name (e.g., `"codeQuestions"`) | Retry — the prompt explicitly requests these field names |
| Invalid question category | LLM invented a category (e.g., `"design"`) | Parser silently drops these; if ALL questions have invalid categories, the group fails |
| Missing `summary` | LLM omitted the field or returned it as a nested object | Retry |
| Integration type not recognized | LLM used a free-form type (e.g., `"messaging"`) | Parser silently drops these entries |
| `crossGroupDependencies` contains objects | LLM returned `[{id: "..."}]` instead of `["..."]` | Parser rejects; retry |

### Diagnosis

1.  **Check verbose logs** for the specific validation failure message.
2.  **Examine the group** — groups with unusual file combinations may
    confuse the LLM about the expected output format.
3.  **Check model capability** — structured JSON output requires a model
    that can follow complex schema instructions.

### Resolution

1.  **Re-run the pipeline** — the non-deterministic nature of LLMs means
    a retry often succeeds.
2.  **Check the model** — ensure you are using a model with strong
    instruction-following capabilities.
3.  **Reduce group complexity** — very large groups with many unrelated
    files may produce confused output.

## Pipeline behavior after parse failure

### What happens downstream

When `parseResponse()` returns `null`:

1.  `ExplorationAgent.run()` throws an error for that group.
2.  The orchestrator catches the error and marks the group's exploration as
    failed.
3.  The per-group gate resolves with `undefined` (not rejected).
4.  The `DocumentationAgent` still launches for the group but receives
    `context.groupFindings = undefined`.
5.  The doc agent's prompt includes a fallback message:
    "No exploration findings available for this group. Use tools to read
    and analyze the source files directly."
6.  The doc agent produces documentation by exploring the codebase
    independently, without the benefit of pre-discovered questions and
    integrations.

This graceful degradation ensures documentation is generated even when
exploration fails. The quality may be lower (no targeted questions or
integration-specific operational guides) but the group is not skipped.

## Related pages

-   [Exploration Agent](../exploration-and-documentation/exploration-agent.md) — parseResponse() details
-   [Session Infrastructure](../exploration-and-documentation/session-infrastructure.md) — extractJSON() details
-   [Session Timeout & Completion](./session-timeout-and-completion.md)
-   [Authentication Failures During Sessions](./authentication-failures-during-sessions.md)
