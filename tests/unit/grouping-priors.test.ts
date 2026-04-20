import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  loadGroupingPriors,
  matchDocFolder,
  normalizeFolderKey,
} from "../../src/grouping-priors.js";
import { groupFiles } from "../../src/grouping.js";
import type { FileInfo } from "../../src/types.js";

const FIXTURES_ROOT = resolve("tests/fixtures/grouping-priors");

function makeFile(path: string): FileInfo {
  return {
    path,
    absolutePath: `/project/src/${path}`,
    extension: path.includes(".") ? "." + path.split(".").pop()! : "",
    size: 100,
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

describe("normalizeFolderKey", () => {
  it("lowercases and collapses separators", () => {
    expect(normalizeFolderKey("User_Auth")).toBe("user-auth");
    expect(normalizeFolderKey("  api  ")).toBe("api");
    expect(normalizeFolderKey("Data__Pipeline")).toBe("data-pipeline");
  });
});

describe("loadGroupingPriors", () => {
  it("returns empty when destination doesn't exist", async () => {
    const priors = await loadGroupingPriors(join(FIXTURES_ROOT, "nope"));
    expect(priors.docFolders).toEqual([]);
  });

  it("lists top-level directories, skips dotfiles", async () => {
    const dest = join(FIXTURES_ROOT, "docs1");
    await mkdir(join(dest, "auth"), { recursive: true });
    await mkdir(join(dest, "api"), { recursive: true });
    await mkdir(join(dest, ".hidden"), { recursive: true });
    await mkdir(join(dest, "_draft"), { recursive: true });
    await writeFile(join(dest, "README.md"), "ignore me");

    const priors = await loadGroupingPriors(dest);
    const names = priors.docFolders.map((d) => d.name).sort();
    expect(names).toEqual(["api", "auth"]);
  });
});

describe("matchDocFolder", () => {
  const priors = [
    { name: "auth", key: "auth" },
    { name: "api", key: "api" },
    { name: "authentication", key: "authentication" },
  ];

  it("matches on directory segment", () => {
    expect(matchDocFolder("src/auth/login.ts", priors)?.key).toBe("auth");
    expect(matchDocFolder("src/api/routes.ts", priors)?.key).toBe("api");
  });

  it("matches on word-boundary token in the stem", () => {
    expect(matchDocFolder("src/auth-middleware.ts", priors)?.key).toBe("auth");
    expect(matchDocFolder("src/api_handler.ts", priors)?.key).toBe("api");
  });

  it("prefers the longest key on ambiguous matches", () => {
    expect(
      matchDocFolder("src/authentication/oidc.ts", priors)?.key,
    ).toBe("authentication");
  });

  it("returns null when nothing matches", () => {
    expect(matchDocFolder("src/utils/random.ts", priors)).toBeNull();
  });
});

describe("groupFiles with priors", () => {
  it("prefers existing doc-folder labels over src structure", () => {
    const files = [
      makeFile("user/auth-middleware.ts"),
      makeFile("user/profile.ts"),
    ];
    const priors = {
      docFolders: [{ name: "auth", key: "auth" }],
    };
    const groups = groupFiles(files, { priors });
    const authGroup = groups.find((g) => g.label === "Auth");
    expect(authGroup).toBeDefined();
    expect(authGroup!.files.map((f) => f.path)).toContain("user/auth-middleware.ts");
    expect(authGroup!.files.map((f) => f.path)).not.toContain("user/profile.ts");
  });

  it("pins a single-file prior group (no demotion)", () => {
    const files = [
      makeFile("auth/login.ts"),
      makeFile("some/other.ts"),
      makeFile("some/more.ts"),
    ];
    const priors = {
      docFolders: [{ name: "auth", key: "auth" }],
    };
    const groups = groupFiles(files, { priors });
    const authGroup = groups.find((g) => g.label === "Auth");
    expect(authGroup).toBeDefined();
    expect(authGroup!.files).toHaveLength(1);
  });
});

describe("groupFiles with src top-level promotion", () => {
  it("promotes a top-level dir with ≥3 files, preserving nesting", () => {
    const files = [
      makeFile("auth/login.ts"),
      makeFile("auth/oauth/token.ts"),
      makeFile("auth/jwt/verify.ts"),
    ];
    const groups = groupFiles(files);
    const authGroup = groups.find((g) => g.label === "Auth");
    expect(authGroup).toBeDefined();
    expect(authGroup!.files).toHaveLength(3);
    // Should NOT split into oauth/jwt separately.
    const oauth = groups.find((g) => g.label === "Oauth");
    const jwt = groups.find((g) => g.label === "Jwt");
    expect(oauth).toBeUndefined();
    expect(jwt).toBeUndefined();
  });

  it("skips promotion when top-level dir is a known layer", () => {
    const files = [
      makeFile("controllers/a.ts"),
      makeFile("controllers/b.ts"),
      makeFile("controllers/c.ts"),
    ];
    const groups = groupFiles(files);
    const layerGroup = groups.find((g) => g.label === "Controllers");
    expect(layerGroup?.type).toBe("horizontal");
  });
});

describe("groupFiles with import-graph components", () => {
  it("clusters otherwise-orphan files via import components", () => {
    const files = [
      makeFile("a.ts"),
      makeFile("b.ts"),
      makeFile("c.ts"),
      makeFile("lone.ts"),
    ];
    const localEdges = new Map<string, string[]>([
      ["a.ts", ["b.ts"]],
      ["b.ts", ["c.ts"]],
    ]);
    const groups = groupFiles(files, { localEdges });
    // All three connected files should land in the same group.
    const withA = groups.find((g) => g.files.some((f) => f.path === "a.ts"))!;
    expect(withA.files.map((f) => f.path).sort()).toEqual(["a.ts", "b.ts", "c.ts"]);
    // lone.ts should end up in Other.
    const other = groups.find((g) => g.id === "other");
    expect(other?.files.map((f) => f.path)).toEqual(["lone.ts"]);
  });
});
