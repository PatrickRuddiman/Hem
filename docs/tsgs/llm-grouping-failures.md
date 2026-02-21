# TSG: LLM Grouping Failures

This troubleshooting guide covers failures in the LLM-assisted grouping agent
(`src/agents/grouping-agent.ts`). When the LLM path fails, Hem automatically
falls back to [heuristic grouping](../file-grouping.md), so these failures
are typically non-fatal — but understanding them helps diagnose suboptimal
documentation structure.

## Symptoms

- Verbose logs show `[grouping] LLM grouping unavailable, using heuristic fallback`.
- Documentation groups are purely suffix/directory-based rather than
  semantically meaningful.
- Verbose logs show specific `[grouping-agent] Error: ...` messages.

## Diagnosis flowchart

```mermaid
flowchart TD
    A["LLM grouping returned null"] --> B{"Check verbose logs"}
    B --> C["Session creation failed"]
    B --> D["Failed to parse JSON"]
    B --> E["No valid groups after mapping"]
    B --> F["Error: <message>"]

    C --> C1{"Auth error?"}
    C1 -->|Yes| C2["AuthExpiredError thrown\n→ re-authenticate"]
    C1 -->|No| C3["Check server status\nand provider config"]

    D --> D1["LLM returned non-JSON\nor malformed JSON"]
    D1 --> D2["Retry, or check model\nquality/temperature"]

    E --> E1["All file paths hallucinated\nor all groups < 2 files"]
    E1 --> E2["Likely model quality issue\n→ try different model"]

    F --> F1["Unexpected runtime error\n→ check stack trace"]
```

## Common failures

### 1. Session creation failed (non-auth)

**Log**: `[grouping-agent] Session creation failed: <error>`

**Cause**: The OpenCode server is not running, not reachable, or the provider
is misconfigured.

**Diagnosis**:

1. Check that the OpenCode server is healthy:

        curl http://localhost:4096/global/health

2. Verify the configured provider is connected:

        curl http://localhost:4096/config/providers

3. Check if the model specified via `--model` is available.

**Resolution**: Ensure the OpenCode server is running (Hem starts it
automatically via the orchestrator), the provider has valid credentials, and
the model ID is correct.

### 2. Authentication expired

**Log**: Pipeline halts with `AuthExpiredError`.

**Cause**: The configured LLM provider credentials have expired or been
revoked. This is the only error that is NOT caught by the fallback — it
propagates up to stop the pipeline.

**Diagnosis**: Check the provider's auth status. For API key auth, verify
the key is still valid. For OAuth, the token may need refreshing.

**Resolution**:

- Re-run with a fresh API key: `hem --api-key <new-key>`
- Re-authenticate via `hem auth login`
- If using `--model` with a paid provider, ensure the API key matches the
  provider.

### 3. JSON parse failure

**Log**: `[grouping-agent] Failed to parse JSON from response`

**Cause**: The LLM returned a response that does not contain valid JSON. This
can happen when:

- The model returns conversational text instead of structured JSON.
- The JSON is syntactically invalid (missing comma, unclosed bracket).
- The response was truncated due to token limits.

**Diagnosis**: Enable verbose mode and examine the raw response length logged
at `[grouping-agent] Response: N chars`. Very short responses suggest the
model did not understand the task. Very long responses may indicate the model
included extraneous text.

**Resolution**:

- Try a different model (e.g., a more capable model).
- If the prompt is very large (many files), reduce the file set with a more
  specific `--files` pattern.

### 4. All file paths hallucinated

**Log**: `[grouping-agent] No valid groups after mapping (all file paths unrecognized?)`

**Cause**: The LLM returned JSON with file paths that do not match any
discovered files. The hallucination guard at
`src/agents/grouping-agent.ts:434-441` checks every path against the known
file set.

Common hallucination patterns:

- The LLM invents plausible-looking file paths that do not exist.
- The LLM uses absolute paths instead of relative paths.
- The LLM changes file extensions (e.g., `.ts` → `.js`).

**Diagnosis**: Examine verbose logs for the group details. If the log says
"Parsed N groups from LLM" but then "No valid groups after mapping", the
LLM produced groups but with invalid paths.

**Resolution**: Try a more capable model. The prompt includes exact relative
paths under `## File Summaries`, so higher-quality models reproduce paths
accurately.

### 5. Groups too small after hallucination filtering

**Cause**: The LLM returned valid file paths, but after removing hallucinated
ones, some groups had fewer than 2 files. These are silently dropped at
`src/agents/grouping-agent.ts:444`.

**Diagnosis**: Verbose logs show "Parsed N groups from LLM" but the final
group count is lower. The difference indicates groups that were dropped.

**Resolution**: This is usually acceptable — the remaining valid groups are
used if any exist. If all groups are dropped, heuristic fallback activates.

### 6. Import analysis misses `.js`→`.ts` resolution

**Symptom**: The import dependency graph in the prompt is incomplete,
leading to suboptimal grouping.

**Cause**: The `resolveImportPath()` function at
`src/agents/grouping-agent.ts:469-505` handles the common `.js`→`.ts`
resolution, but it may miss:

- Index file resolution (`./foo` → `./foo/index.ts`).
- Path aliases (`@/utils` → `src/utils`).
- Non-standard extensions (`.mts`, `.cts`).

**Impact**: The LLM still sees the file summaries (first 40 lines), so it
can infer relationships from import statements in the code even if the
dependency graph is incomplete. This is a minor quality degradation, not a
failure.

**Workaround**: No action needed. The LLM compensates through content
analysis.

## When is fallback acceptable?

Heuristic fallback produces reasonable documentation for codebases that
follow standard naming conventions. The main loss is semantic understanding —
files that are functionally related but live in different directories or
lack naming conventions will end up in the "Other" group.

For codebases with unconventional structure, LLM grouping significantly
improves documentation quality. If LLM grouping consistently fails, ensure:

1. A capable model is configured (e.g., `claude-sonnet-4` or equivalent).
2. Provider credentials are valid and not rate-limited.
3. The file set is not so large that the prompt exceeds token limits.

## Related pages

- [LLM-Assisted Grouping Agent](../llm-grouping-agent.md)
- [OpenCode Session API Integration](../integrations/opencode-session-api.md)
- [Heuristic File Grouping](../file-grouping.md) — the fallback path
- [Authentication & User Preferences](../authentication-and-preferences/overview.md)
