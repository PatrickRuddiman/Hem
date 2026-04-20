/**
 * Import graph extraction for Hem.
 *
 * Produces two views of a file set, both built from regex-based import
 * scanning (no AST / compiler API):
 *
 *   - A **local** graph of resolved relative imports between known files,
 *     used by grouping for connected-component clustering.
 *   - An **external** map of bare-specifier imports per file (with line
 *     numbers), used by exploration to match packages against the
 *     integration catalog with file:line citations.
 */

import { readFile } from "node:fs/promises";
import pLimit from "p-limit";
import type { FileInfo } from "./types.js";

/**
 * Files larger than this byte count are skipped when building the import
 * graph. Huge generated files (lockfiles, bundled output) rarely contain
 * useful import edges and reading them can stall the pipeline for minutes.
 */
const MAX_FILE_BYTES = 2 * 1024 * 1024; // 2 MB

/** Parallel file reads when building the graph. */
const READ_CONCURRENCY = 32;

// ── Types ───────────────────────────────────────────────────────────────

/** One observation of an external import in a file. */
export interface ImportOccurrence {
  /** The bare specifier as written (e.g., `"@azure/storage-blob"`, `"react"`). */
  specifier: string;
  /** 1-based line number where the import appears. */
  line: number;
}

/** Two views of the import graph. */
export interface ImportAnalysis {
  /**
   * Undirected-friendly adjacency: file path → list of resolved local file
   * paths it imports. Only includes edges where the target is a known file
   * in the input set.
   */
  localEdges: Map<string, string[]>;
  /**
   * External imports per file (npm / PyPI / Go module / etc. bare
   * specifiers). Each entry carries the original specifier and the line
   * number it was found on so catalog hits can produce file:line citations.
   */
  externalImports: Map<string, ImportOccurrence[]>;
}

// ── Regexes ─────────────────────────────────────────────────────────────

// Static: `import ... from "x"` or `export ... from "x"`
const STATIC_RE = /(?:import|export)\s+[^;'"`]*?\s+from\s+["']([^"']+)["']/g;
// Dynamic: `import("x")` or `require("x")`
const DYNAMIC_RE = /(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;

// ── Public API ──────────────────────────────────────────────────────────

/**
 * Build the import graph for a set of files. Files that fail to read are
 * silently skipped (they contribute no edges). Reads run in parallel with
 * a bounded concurrency to keep wall-clock time low on large projects.
 */
export async function buildImportGraph(
  files: FileInfo[],
): Promise<ImportAnalysis> {
  const known = new Set(files.map((f) => f.path));
  const localEdges = new Map<string, string[]>();
  const externalImports = new Map<string, ImportOccurrence[]>();

  const limit = pLimit(READ_CONCURRENCY);
  await Promise.all(
    files.map((file) =>
      limit(async () => {
        if (file.isBinary) return;
        if (file.size > MAX_FILE_BYTES) return;

        let content: string;
        try {
          content = await readFile(file.absolutePath, "utf-8");
        } catch {
          return;
        }

        const local: string[] = [];
        const external: ImportOccurrence[] = [];

        for (const { specifier, line } of extractImports(content)) {
          if (isRelativeSpecifier(specifier)) {
            const resolved = resolveRelative(file.path, specifier, known);
            if (resolved && resolved !== file.path) {
              local.push(resolved);
            }
          } else if (isBareSpecifier(specifier)) {
            external.push({ specifier, line });
          }
          // Absolute filesystem paths and URL-like specifiers are ignored.
        }

        if (local.length > 0) {
          localEdges.set(file.path, dedupe(local));
        }
        if (external.length > 0) {
          externalImports.set(file.path, external);
        }
      }),
    ),
  );

  return { localEdges, externalImports };
}

/**
 * Union-find based connected-components over an undirected view of the
 * local graph. `universe` is the set of files under consideration;
 * isolated nodes appear as singleton components.
 */
export function connectedComponents(
  universe: readonly string[],
  localEdges: Map<string, string[]>,
): string[][] {
  const parent = new Map<string, string>();
  const rank = new Map<string, number>();

  for (const node of universe) {
    parent.set(node, node);
    rank.set(node, 0);
  }

  const find = (x: string): string => {
    let cur = x;
    // Iterative path compression
    while (parent.get(cur) !== cur) {
      const p = parent.get(cur)!;
      parent.set(cur, parent.get(p)!);
      cur = parent.get(cur)!;
    }
    return cur;
  };

  const union = (a: string, b: string): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    const rankA = rank.get(ra)!;
    const rankB = rank.get(rb)!;
    if (rankA < rankB) {
      parent.set(ra, rb);
    } else if (rankA > rankB) {
      parent.set(rb, ra);
    } else {
      parent.set(rb, ra);
      rank.set(ra, rankA + 1);
    }
  };

  const inUniverse = new Set(universe);
  for (const [from, tos] of localEdges) {
    if (!inUniverse.has(from)) continue;
    for (const to of tos) {
      if (!inUniverse.has(to)) continue;
      union(from, to);
    }
  }

  const components = new Map<string, string[]>();
  for (const node of universe) {
    const root = find(node);
    if (!components.has(root)) components.set(root, []);
    components.get(root)!.push(node);
  }

  return [...components.values()].map((c) =>
    c.slice().sort((a, b) => a.localeCompare(b)),
  );
}

/**
 * Compute fan-in (how many files import this file) and fan-out (how many
 * files this file imports) for every node in `universe`.
 */
export function computeDegrees(
  universe: readonly string[],
  localEdges: Map<string, string[]>,
): Map<string, { fanIn: number; fanOut: number }> {
  const degrees = new Map<string, { fanIn: number; fanOut: number }>();
  for (const node of universe) {
    degrees.set(node, { fanIn: 0, fanOut: 0 });
  }
  for (const [from, tos] of localEdges) {
    const d = degrees.get(from);
    if (!d) continue;
    d.fanOut = tos.length;
    for (const to of tos) {
      const td = degrees.get(to);
      if (td) td.fanIn += 1;
    }
  }
  return degrees;
}

/**
 * Identify files participating in an import cycle. Uses iterative Tarjan's
 * SCC; any SCC with ≥2 members or a self-loop marks its members as cyclic.
 */
export function nodesInCycles(
  localEdges: Map<string, string[]>,
): Set<string> {
  const index = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const result = new Set<string>();
  let counter = 0;

  const nodes = new Set<string>();
  for (const [from, tos] of localEdges) {
    nodes.add(from);
    for (const to of tos) nodes.add(to);
  }

  type Frame = { node: string; iter: Iterator<string> };

  const strongConnect = (start: string): void => {
    const frames: Frame[] = [];
    index.set(start, counter);
    lowlink.set(start, counter);
    counter++;
    stack.push(start);
    onStack.add(start);
    frames.push({
      node: start,
      iter: (localEdges.get(start) ?? [])[Symbol.iterator](),
    });

    while (frames.length > 0) {
      const frame = frames[frames.length - 1]!;
      const next = frame.iter.next();
      if (next.done) {
        // Finished with frame.node — check if it's an SCC root.
        if (lowlink.get(frame.node) === index.get(frame.node)) {
          const component: string[] = [];
          let w: string;
          do {
            w = stack.pop()!;
            onStack.delete(w);
            component.push(w);
          } while (w !== frame.node);
          const neighbours = localEdges.get(frame.node) ?? [];
          const hasSelfLoop = neighbours.includes(frame.node);
          if (component.length >= 2 || hasSelfLoop) {
            for (const m of component) result.add(m);
          }
        }
        frames.pop();
        // Propagate lowlink to parent.
        if (frames.length > 0) {
          const parentFrame = frames[frames.length - 1]!;
          const pl = lowlink.get(parentFrame.node)!;
          const cl = lowlink.get(frame.node)!;
          if (cl < pl) lowlink.set(parentFrame.node, cl);
        }
        continue;
      }
      const w = next.value;
      if (!index.has(w)) {
        index.set(w, counter);
        lowlink.set(w, counter);
        counter++;
        stack.push(w);
        onStack.add(w);
        frames.push({ node: w, iter: (localEdges.get(w) ?? [])[Symbol.iterator]() });
      } else if (onStack.has(w)) {
        const cur = lowlink.get(frame.node)!;
        const wIndex = index.get(w)!;
        if (wIndex < cur) lowlink.set(frame.node, wIndex);
      }
    }
  };

  for (const node of nodes) {
    if (!index.has(node)) strongConnect(node);
  }

  return result;
}

// ── Internal helpers ────────────────────────────────────────────────────

/**
 * Yield every import specifier found in `content` along with the 1-based
 * line number it appears on.
 */
export function* extractImports(
  content: string,
): Generator<{ specifier: string; line: number }> {
  for (const re of [STATIC_RE, DYNAMIC_RE]) {
    // Fresh state per content call.
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(content)) !== null) {
      const specifier = match[1]!;
      const line = lineNumberAt(content, match.index);
      yield { specifier, line };
    }
  }
}

function lineNumberAt(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content.charCodeAt(i) === 10 /* \n */) line++;
  }
  return line;
}

function isRelativeSpecifier(spec: string): boolean {
  return spec.startsWith("./") || spec.startsWith("../") || spec === "." || spec === "..";
}

/**
 * A bare specifier is an npm/Go/PyPI-style package reference: not relative,
 * not an absolute filesystem path, not a URL, not an alias starting with
 * `@/` or `~/`.
 */
function isBareSpecifier(spec: string): boolean {
  if (spec.length === 0) return false;
  if (isRelativeSpecifier(spec)) return false;
  if (spec.startsWith("/")) return false;
  if (spec.startsWith("~")) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(spec)) return false; // URL
  // `@/foo` bundler aliases look like scoped packages; disambiguate by
  // requiring a scoped package to contain a slash after the scope
  // (`@scope/pkg`) while plain `@/alias` does not.
  if (spec.startsWith("@") && !spec.slice(1).includes("/")) return false;
  return true;
}

/**
 * Resolve a relative specifier from `fromFile` against the set of known
 * file paths. Handles the common `.js` → `.ts`/`.tsx` mapping used in
 * TypeScript sources.
 */
export function resolveRelative(
  fromFile: string,
  specifier: string,
  knownFiles: ReadonlySet<string>,
): string | null {
  const parts = fromFile.split("/");
  parts.pop();
  const dir = parts.join("/");

  const segments = (dir ? dir + "/" + specifier : specifier).split("/");
  const resolved: string[] = [];
  for (const seg of segments) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") {
      resolved.pop();
    } else {
      resolved.push(seg);
    }
  }
  const resolvedPath = resolved.join("/");

  if (knownFiles.has(resolvedPath)) return resolvedPath;

  const withoutJs = resolvedPath.replace(/\.js$/, "");
  if (knownFiles.has(withoutJs + ".ts")) return withoutJs + ".ts";
  if (knownFiles.has(withoutJs + ".tsx")) return withoutJs + ".tsx";

  if (knownFiles.has(resolvedPath + ".ts")) return resolvedPath + ".ts";
  if (knownFiles.has(resolvedPath + ".tsx")) return resolvedPath + ".tsx";

  // Directory imports — try `index.ts` / `index.tsx`.
  if (knownFiles.has(resolvedPath + "/index.ts")) return resolvedPath + "/index.ts";
  if (knownFiles.has(resolvedPath + "/index.tsx")) return resolvedPath + "/index.tsx";

  return null;
}

function dedupe(xs: readonly string[]): string[] {
  return [...new Set(xs)];
}
