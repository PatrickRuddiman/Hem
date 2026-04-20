import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  buildImportGraph,
  connectedComponents,
  computeDegrees,
  nodesInCycles,
  extractImports,
  resolveRelative,
} from "../../src/import-graph.js";
import type { FileInfo } from "../../src/types.js";

const FIXTURES_ROOT = resolve("tests/fixtures/import-graph");

async function writeFixture(relativePath: string, content: string): Promise<FileInfo> {
  const absolutePath = join(FIXTURES_ROOT, relativePath);
  const dir = absolutePath.substring(0, absolutePath.lastIndexOf("/"));
  await mkdir(dir, { recursive: true });
  await writeFile(absolutePath, content);
  const ext = relativePath.includes(".") ? "." + relativePath.split(".").pop()! : "";
  return {
    path: relativePath,
    absolutePath,
    extension: ext,
    size: Buffer.byteLength(content),
    isBinary: false,
  };
}

beforeAll(async () => {
  await rm(FIXTURES_ROOT, { recursive: true, force: true });
  await mkdir(FIXTURES_ROOT, { recursive: true });
});

afterAll(async () => {
  await rm(FIXTURES_ROOT, { recursive: true, force: true });
});

describe("extractImports", () => {
  it("captures static default and named imports", () => {
    const content = [
      `import foo from "./foo.js";`,
      `import { a, b } from "./bar.js";`,
      `import * as ns from "react";`,
    ].join("\n");
    const results = [...extractImports(content)];
    const specs = results.map((r) => r.specifier).sort();
    expect(specs).toEqual(["./bar.js", "./foo.js", "react"]);
  });

  it("captures dynamic imports and require calls", () => {
    const content = [
      `const x = import("./a.js");`,
      `const y = require("./b.js");`,
      `const z = require("pg");`,
    ].join("\n");
    const specs = [...extractImports(content)].map((r) => r.specifier).sort();
    expect(specs).toEqual(["./a.js", "./b.js", "pg"]);
  });

  it("captures re-exports (export ... from ...)", () => {
    const content = `export { x } from "./x.js";\nexport * from "./y.js";`;
    const specs = [...extractImports(content)].map((r) => r.specifier).sort();
    expect(specs).toEqual(["./x.js", "./y.js"]);
  });

  it("records 1-based line numbers", () => {
    const content = [
      `// header comment`,
      `import foo from "./foo.js";`,
      ``,
      `import bar from "./bar.js";`,
    ].join("\n");
    const results = [...extractImports(content)];
    expect(results).toHaveLength(2);
    expect(results.find((r) => r.specifier === "./foo.js")?.line).toBe(2);
    expect(results.find((r) => r.specifier === "./bar.js")?.line).toBe(4);
  });
});

describe("resolveRelative", () => {
  const known = new Set([
    "src/foo.ts",
    "src/bar.tsx",
    "src/nested/index.ts",
    "src/direct.ts",
  ]);

  it("resolves .js specifier to a .ts file (TS convention)", () => {
    expect(resolveRelative("src/caller.ts", "./foo.js", known)).toBe("src/foo.ts");
  });

  it("resolves a specifier without extension", () => {
    expect(resolveRelative("src/caller.ts", "./direct", known)).toBe("src/direct.ts");
  });

  it("resolves .tsx files", () => {
    expect(resolveRelative("src/caller.ts", "./bar", known)).toBe("src/bar.tsx");
  });

  it("resolves directory imports to index.ts", () => {
    expect(resolveRelative("src/caller.ts", "./nested", known)).toBe("src/nested/index.ts");
  });

  it("returns null for unknown files", () => {
    expect(resolveRelative("src/caller.ts", "./missing", known)).toBeNull();
  });
});

describe("buildImportGraph", () => {
  it("separates local edges from external packages", async () => {
    const files = [
      await writeFixture(
        "pkg1/src/a.ts",
        [
          `import { b } from "./b.js";`,
          `import express from "express";`,
          `import { Pool } from "pg";`,
        ].join("\n"),
      ),
      await writeFixture(
        "pkg1/src/b.ts",
        [
          `import { c } from "./c.js";`,
          `import { redis } from "@redis/client";`,
        ].join("\n"),
      ),
      await writeFixture("pkg1/src/c.ts", `// no imports\n`),
    ].map((f) => ({ ...f, path: f.path.replace(/^pkg1\//, "") }));

    const graph = await buildImportGraph(files);

    expect(graph.localEdges.get("src/a.ts")).toEqual(["src/b.ts"]);
    expect(graph.localEdges.get("src/b.ts")).toEqual(["src/c.ts"]);
    expect(graph.localEdges.has("src/c.ts")).toBe(false);

    expect(graph.externalImports.get("src/a.ts")?.map((i) => i.specifier).sort()).toEqual([
      "express",
      "pg",
    ]);
    expect(graph.externalImports.get("src/b.ts")?.map((i) => i.specifier)).toEqual([
      "@redis/client",
    ]);
  });

  it("skips binary files", async () => {
    const binary: FileInfo = {
      path: "bin.bin",
      absolutePath: join(FIXTURES_ROOT, "bin.bin"),
      extension: ".bin",
      size: 0,
      isBinary: true,
    };
    const graph = await buildImportGraph([binary]);
    expect(graph.localEdges.size).toBe(0);
    expect(graph.externalImports.size).toBe(0);
  });

  it("does not resolve to self-imports", async () => {
    const file = await writeFixture(
      "pkg2/self.ts",
      `import { x } from "./self.js";`,
    );
    const rebased = { ...file, path: "self.ts" };
    const graph = await buildImportGraph([rebased]);
    expect(graph.localEdges.has("self.ts")).toBe(false);
  });
});

describe("connectedComponents", () => {
  it("groups reachable nodes together", () => {
    const edges = new Map<string, string[]>([
      ["a.ts", ["b.ts"]],
      ["b.ts", ["c.ts"]],
      ["d.ts", ["e.ts"]],
    ]);
    const components = connectedComponents(["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "orphan.ts"], edges);
    const sizes = components.map((c) => c.length).sort((a, b) => b - a);
    expect(sizes).toEqual([3, 2, 1]);
    const abc = components.find((c) => c.includes("a.ts"))!;
    expect(abc.sort()).toEqual(["a.ts", "b.ts", "c.ts"]);
  });

  it("ignores edges outside the universe", () => {
    const edges = new Map<string, string[]>([
      ["a.ts", ["external.ts"]],
    ]);
    const components = connectedComponents(["a.ts"], edges);
    expect(components).toEqual([["a.ts"]]);
  });
});

describe("computeDegrees", () => {
  it("computes fan-in and fan-out", () => {
    const edges = new Map<string, string[]>([
      ["a.ts", ["b.ts", "c.ts"]],
      ["b.ts", ["c.ts"]],
    ]);
    const degrees = computeDegrees(["a.ts", "b.ts", "c.ts"], edges);
    expect(degrees.get("a.ts")).toEqual({ fanIn: 0, fanOut: 2 });
    expect(degrees.get("b.ts")).toEqual({ fanIn: 1, fanOut: 1 });
    expect(degrees.get("c.ts")).toEqual({ fanIn: 2, fanOut: 0 });
  });
});

describe("nodesInCycles", () => {
  it("identifies simple two-node cycles", () => {
    const edges = new Map<string, string[]>([
      ["a.ts", ["b.ts"]],
      ["b.ts", ["a.ts"]],
    ]);
    const cyclic = nodesInCycles(edges);
    expect([...cyclic].sort()).toEqual(["a.ts", "b.ts"]);
  });

  it("excludes acyclic nodes", () => {
    const edges = new Map<string, string[]>([
      ["a.ts", ["b.ts"]],
      ["b.ts", ["c.ts"]],
    ]);
    const cyclic = nodesInCycles(edges);
    expect(cyclic.size).toBe(0);
  });

  it("identifies self-loops", () => {
    const edges = new Map<string, string[]>([
      ["a.ts", ["a.ts"]],
    ]);
    const cyclic = nodesInCycles(edges);
    expect([...cyclic]).toEqual(["a.ts"]);
  });

  it("identifies larger SCCs", () => {
    const edges = new Map<string, string[]>([
      ["a.ts", ["b.ts"]],
      ["b.ts", ["c.ts"]],
      ["c.ts", ["a.ts"]],
      ["a.ts", ["b.ts", "d.ts"]],
    ]);
    // overwrite a.ts edges
    edges.set("a.ts", ["b.ts", "d.ts"]);
    edges.set("d.ts", []);
    const cyclic = nodesInCycles(edges);
    expect([...cyclic].sort()).toEqual(["a.ts", "b.ts", "c.ts"]);
  });
});
