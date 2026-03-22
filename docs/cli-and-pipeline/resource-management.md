# Resource Management

The resource management module (`src/resources.ts`) computes safe concurrency
limits from system resources at runtime. It prevents Hem from overcommitting
memory or CPU when running multiple LLM sessions in parallel, while maintaining
a floor that avoids unnecessary serialization when using cloud-hosted models. The computed concurrency values are consumed by the [orchestrator](./orchestrator.md) for exploration and documentation phases, and by the [cross-reference parallel orchestration](../cross-references/parallel-orchestration.md) for worker count decisions.

## Why resource-aware concurrency matters

Each OpenCode session consumes approximately 500 MB of memory. On a machine
with 4 GB free, running 16 sessions concurrently would exhaust memory and
trigger OS-level swapping or OOM kills. Conversely, on a machine with 32 GB
free and 16 cores, limiting to 2 sessions would waste most of the available
parallelism.

The resource module bridges this gap by probing actual system resources at
startup and computing a ceiling that matches the machine's capacity.

## Concurrency computation

### `computeMaxConcurrency()`

The primary concurrency function (`src/resources.ts:63-72`) computes the
effective concurrency as:

```
effective = max(CONCURRENCY_FLOOR, min(maxByMemory, maxByCpu))
```

Where:

| Variable | Formula | Meaning |
|----------|---------|---------|
| `maxByMemory` | `max(1, floor(freemem() / 500MB))` | Sessions the free memory can sustain |
| `maxByCpu` | `max(1, cpus().length)` | Sessions the CPU cores can sustain (1 per logical core) |
| `CONCURRENCY_FLOOR` | 4 | Minimum concurrency regardless of resources |

When the user provides `--concurrency N`, the value is clamped **down** to the
resource ceiling:

```
result = min(userRequested, resourceLimit)
```

The user cannot raise concurrency above the system ceiling. However, the floor
ensures that even resource-constrained machines run at least 4 sessions, because
cloud-hosted LLMs do not consume local CPU or memory proportionally.

### Question: What happens with `--concurrency 1`?

The floor of 4 only applies to the **resource ceiling** calculation. When the
user explicitly passes `--concurrency 1`, the clamping formula returns
`min(1, resourceLimit)` = 1. The floor does not override an explicit user
request for lower concurrency. This is the correct behavior for running a local
model on a constrained machine where even 4 parallel sessions would be
problematic.

### Question: What are the actual memory and CPU requirements?

The 500 MB per session figure (`BYTES_PER_SESSION`) is based on the OpenCode
server's memory footprint when hosting an active LLM session. For cloud-hosted
models, the actual local memory usage is lower (mostly HTTP client buffers and
response parsing), but the conservative estimate prevents issues when running
local models via Ollama or similar backends.

**Minimum system requirements** (derived from constants):

| Resource | Minimum | Basis |
|----------|---------|-------|
| Free memory | 500 MB | 1 session at 500 MB each |
| CPU cores | 1 | 1 core per session |
| Node.js | 20+ | `engines` field in `package.json` |

**Recommended for typical projects** (10--30 file groups):

| Resource | Recommended | Basis |
|----------|-------------|-------|
| Free memory | 4 GB | 8 concurrent sessions |
| CPU cores | 4+ | Matches concurrency floor |

## Multi-agent scaling

Three scaling functions serve different pipeline phases, each computing the
number of parallel agents appropriate for its workload:

```mermaid
flowchart TB
    files["Total source files"]
    docs["Doc files count"]

    files -->|"> 200"| multiAgent["Multi-agent mode"]
    files -->|"<= 200"| singleAgent["Single agent per group"]

    multiAgent --> explore["computeAgentsPerGroup()\n4-8 agents per group"]
    multiAgent --> docGen["computeAgentsPerGroup()\n4-8 agents per group"]

    docs -->|"> 8"| parallel["Parallel org mode"]
    docs -->|"<= 8"| single["Single org agent"]

    parallel --> org["computeOrgWorkers()\n4-7 workers"]
```

### `computeAgentsPerGroup()`

Used by exploration and documentation phases (`src/resources.ts:119-142`).

| File count | Agents per group |
|------------|------------------|
| <= 200 | 1 (no splitting) |
| 201--400 | 4 (minimum) |
| 401--1000 | 4--8 (linear interpolation) |
| > 1000 | 8 (capped, then clamped to resource ceiling) |

The interpolation range is 800 files (`LARGE_PROJECT_THRESHOLD * 4`). The
result is always clamped to the resource ceiling so the machine is not
overcommitted, but never drops below `MIN_AGENTS_PER_GROUP` (4).

### `computeOrgWorkers()`

Used by the organization and cross-reference phases
(`src/resources.ts:167-189`).

| Doc file count | Workers |
|----------------|---------|
| <= 8 | 1 (single-agent path) |
| 9--50 | 4--7 (linear interpolation) |
| > 50 | 7 (capped, then clamped to resource ceiling) |

The interpolation range is 9--50 files. Below 9, the caller should use the
single-agent organization path; the function returns 1 as a safe fallback.

## Verbose resource diagnostics

`describeResourceLimits()` (`src/resources.ts:78-99`) produces a human-readable
snapshot for `--verbose` output:

```
free_mem=7.2GB (limit 14), cpus=8 (limit 8), effective=8
```

When the user's requested concurrency exceeds the effective limit, the output
includes a clamping notice:

```
free_mem=1.8GB (limit 3), cpus=2 (limit 2), effective=4 (floor=4), user_requested=16 (clamped)
```

This diagnostic is emitted on stderr at the start of the exploration phase.

## Platform considerations

### `os.freemem()` accuracy

The resource module uses `os.freemem()` from Node.js to determine available
memory. This function returns the amount of free system memory in bytes, but
has known limitations:

- **Linux with aggressive caching**: The kernel may report low free memory
  even when significant memory is reclaimable from filesystem caches.
  `os.freemem()` reflects `/proc/meminfo`'s `MemFree` field, not
  `MemAvailable`. This means the computed memory limit may be more
  conservative than necessary.
- **Container environments**: In Docker or cgroup-restricted environments,
  `os.freemem()` may report the host's free memory rather than the
  container's memory limit. This can lead to over-allocation if the container
  has a memory cap lower than the host's free memory.

### `os.cpus()` and logical cores

The module uses `os.cpus().length` to count CPU cores. This returns **logical**
cores (including hyperthreaded virtual cores), not physical cores. On a
4-core/8-thread machine, `cpus().length` returns 8. Node.js documentation
recommends `os.availableParallelism()` (added in Node.js 18.14) for computing
parallelism, but Hem uses `cpus().length` for backward compatibility.

For cloud-hosted LLM workloads, where sessions are I/O-bound (waiting for HTTP
responses), logical core count is an acceptable proxy. For local model
workloads, where sessions are CPU-bound, the overcount may lead to slight
overcommitment on hyperthreaded systems.

## Constants reference

| Constant | Value | Used by |
|----------|-------|---------|
| `BYTES_PER_SESSION` | 500 MB | `computeMaxConcurrency()` |
| `CORES_PER_SESSION` | 1 | `computeMaxConcurrency()` |
| `CONCURRENCY_FLOOR` | 4 | `computeMaxConcurrency()` |
| `LARGE_PROJECT_THRESHOLD` | 200 files | `computeAgentsPerGroup()` |
| `MIN_AGENTS_PER_GROUP` | 4 | `computeAgentsPerGroup()` |
| `MAX_AGENTS_PER_GROUP` | 8 | `computeAgentsPerGroup()` |
| `MIN_ORG_WORKERS` | 4 | `computeOrgWorkers()` |
| `MAX_ORG_WORKERS` | 7 | `computeOrgWorkers()` |
| `MIN_FILES_PER_AGENT` | 3 | `partitionGroupFiles()` |

## Source files

| File | Key exports |
|------|-------------|
| `src/resources.ts` | `computeMaxConcurrency()`, `describeResourceLimits()`, `computeAgentsPerGroup()`, `computeOrgWorkers()`, `LARGE_PROJECT_THRESHOLD` |

## Related documentation

- [Overview](./overview.md) -- CLI `--concurrency` option
- [Orchestrator](./orchestrator.md) -- how concurrency limits are applied to
  exploration and documentation phases
- [Pipeline Phases](./pipeline-phases.md) -- where scaling decisions occur in
  the pipeline sequence
- [Integration Reference](./integration-reference.md) -- Node.js `os` module
  and `p-limit` operational details
- [Parallel Worker Orchestration](../cross-references/parallel-orchestration.md) --
  how `computeMaxConcurrency()` determines cross-reference worker count
- [Organization Agent](../inter-agent-communication/organization-agent.md) --
  how `computeOrgWorkers()` determines organization worker count
