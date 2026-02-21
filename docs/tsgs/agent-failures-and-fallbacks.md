# TSG: Agent Failures and Fallback Handling

This guide covers diagnosing and resolving failures in the ArchitectureAgent
and IndexAgent — the two LLM-driven post-processing agents that generate
structural navigation documents.

## Symptoms

- Warning message: `Architecture overview generation failed: <error>`
- Warning message: `Index page agent failed (using fallback): <error>`
- Missing `architecture.md` in the output
- `index.md` contains only a minimal page count and link list (no narrative)
- Pipeline completes with warnings but documentation lacks structural pages

## How the pipeline handles agent failures

### ArchitectureAgent failure behavior

When the ArchitectureAgent fails (`src/index.ts:521-553`):

1. The error is caught in a try/catch block
2. If the error is an `AuthExpiredError`, it is **re-thrown** — the entire
   pipeline aborts immediately
3. For all other errors, a warning is added to the pipeline state and execution
   continues
4. The documentation set will lack `architecture.md` but all other pages remain
5. No retry is attempted

### IndexAgent failure behavior

When the IndexAgent fails (`src/index.ts:567-605`):

1. The error is caught in an inner try/catch block
2. If the error is an `AuthExpiredError`, it is **re-thrown** — the pipeline
   aborts
3. For other errors, a warning is logged and the `indexWritten` flag remains
   `false`
4. The pipeline falls through to the procedural fallback
5. `generateTableOfContents()` produces a minimal but complete `index.md`
6. No retry is attempted

### Procedural fallback failure

If even the procedural fallback fails (outer try/catch at `src/index.ts:614-623`):

1. `AuthExpiredError` is re-thrown
2. Other errors produce a warning: `Table of contents generation failed`
3. The output will have no `index.md` at all
4. This is extremely rare — it would require filesystem errors during the scan
   or write

## Diagnosing the root cause

### Check verbose logs

Run Hem with verbose logging enabled to see detailed agent output:

```
hem generate --verbose
```

Look for these log patterns:

- `[arch-agent] Prompt: X chars` — Confirms the prompt was built
- `[arch-agent] Session created: <id>` — Confirms the session was created
- `[arch-agent] Agent completed` — Confirms successful completion
- `[index-agent] Failed, falling back to procedural TOC: <message>` — Shows
  the specific failure reason

### Common failure causes

| Cause | Error message pattern | Resolution |
|---|---|---|
| Auth expiration | `AuthExpiredError` | Re-authenticate with `hem auth login` |
| Server unreachable | `Failed to create session` | Check OpenCode server is running; check network |
| Session timeout | Timeout after no activity | Reduce project size or increase timeout |
| LLM rate limit | Provider-specific rate limit error | Wait and retry, or switch to a different model |
| Prompt too large | Context window exceeded | See "Prompt size issues" below |

### Prompt size issues

The ArchitectureAgent logs its prompt size before sending. If you see very large
values (>100K characters), the prompt may exceed the LLM's context window:

```
[arch-agent] Prompt: 250,000 chars
```

To diagnose:
1. Check the model's context window limit (varies by provider)
2. Count the number of file groups and exploration findings
3. Consider whether some groups have unusually verbose findings

There is currently no automatic prompt truncation. If this becomes an issue,
you would need to reduce the number of file groups or simplify exploration
findings.

### Session creation failures

If session creation fails:

1. Verify the OpenCode server is running (the orchestrator should have started
   it)
2. Check that the configured provider is accessible
3. Verify API key validity with `hem auth list`
4. Check for network connectivity issues

### Agent writes nothing

If the agent session completes but no file appears on disk:

1. The LLM may have returned a response without using the edit tool
2. Check verbose logs for the response content
3. This is treated as a success by the pipeline (no error thrown) — the file
   simply does not appear in the next disk scan
4. For the IndexAgent, this means the `readFile` call on `index.md` will fail,
   triggering the procedural fallback

## What the pipeline does NOT do

- **No retry logic**: Neither agent retries on failure. A single failure triggers
  fallback (IndexAgent) or skip (ArchitectureAgent).
- **No partial recovery**: If the ArchitectureAgent writes a partial
  `architecture.md` before failing, that partial file remains on disk. The
  pipeline does not validate content completeness.
- **No content validation**: The pipeline does not check whether the generated
  `architecture.md` or `index.md` meets quality standards — it only checks
  whether the file exists.

## Recovery steps

1. **Re-run the pipeline**: The simplest fix. The destination directory will be
   updated with new agent output.
2. **Check auth status**: Run `hem auth list` to verify provider credentials.
3. **Try a different model**: Use `--model` flag to switch to a model with a
   larger context window.
4. **Manual creation**: If agents consistently fail, create `architecture.md`
   and `index.md` manually in the destination directory.

## Related pages

- [Architecture Agent](../output-and-navigation/architecture-agent.md)
- [Index Agent](../output-and-navigation/index-agent.md)
- [Output & Navigation Overview](../output-and-navigation/overview.md)
- [Filesystem and Path Safety Issues](./filesystem-and-path-safety.md)
