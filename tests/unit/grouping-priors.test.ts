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
  it("promotes a top-level dir with ≥6 files, preserving nesting", () => {
    const files = [
      makeFile("auth/login.ts"),
      makeFile("auth/logout.ts"),
      makeFile("auth/register.ts"),
      makeFile("auth/oauth/token.ts"),
      makeFile("auth/oauth/callback.ts"),
      makeFile("auth/jwt/verify.ts"),
    ];
    const groups = groupFiles(files);
    const authGroup = groups.find((g) => g.label === "Auth");
    expect(authGroup).toBeDefined();
    expect(authGroup!.files).toHaveLength(6);
    // Should NOT split into oauth/jwt separately.
    const oauth = groups.find((g) => g.label === "Oauth");
    const jwt = groups.find((g) => g.label === "Jwt");
    expect(oauth).toBeUndefined();
    expect(jwt).toBeUndefined();
  });

  it("does not promote a top-level dir with fewer than 6 files", () => {
    const files = [
      makeFile("tiny/a.ts"),
      makeFile("tiny/b.ts"),
      makeFile("tiny/c.ts"),
    ];
    const groups = groupFiles(files);
    // With only 3 files the top-level bar isn't met; they'll either flow
    // to the legacy feature path (which also keeps them as `tiny`) or to
    // Other. Either way, no junk 1-file-per-dir explosion.
    expect(groups.length).toBeLessThanOrEqual(2);
  });

  it("skips promotion when top-level dir is a known layer", () => {
    const files = [
      makeFile("controllers/a.ts"),
      makeFile("controllers/b.ts"),
      makeFile("controllers/c.ts"),
      makeFile("controllers/d.ts"),
      makeFile("controllers/e.ts"),
      makeFile("controllers/f.ts"),
    ];
    const groups = groupFiles(files);
    const layerGroup = groups.find((g) => g.label === "Controllers");
    expect(layerGroup?.type).toBe("horizontal");
  });
});

describe("groupFiles with import-graph components", () => {
  it("clusters otherwise-orphan files via import components", () => {
    // Files need a shared subdirectory so componentToGroup can derive a
    // meaningful label (root-level components get rejected to avoid
    // mangled group IDs from filenames like `favicon.ico`).
    const files = [
      makeFile("internals/a.ts"),
      makeFile("internals/b.ts"),
      makeFile("internals/c.ts"),
      makeFile("other/lone.ts"),
    ];
    const localEdges = new Map<string, string[]>([
      ["internals/a.ts", ["internals/b.ts"]],
      ["internals/b.ts", ["internals/c.ts"]],
    ]);
    const groups = groupFiles(files, { localEdges });
    const withA = groups.find((g) => g.files.some((f) => f.path === "internals/a.ts"))!;
    expect(withA.files.map((f) => f.path).sort()).toEqual([
      "internals/a.ts",
      "internals/b.ts",
      "internals/c.ts",
    ]);
    // The unrelated file ends up in Other.
    const other = groups.find((g) => g.id === "other");
    expect(other?.files.map((f) => f.path)).toEqual(["other/lone.ts"]);
  });

  it("drops root-level components to avoid mangled labels", () => {
    const files = [
      makeFile("favicon.ico"),
      makeFile("readme.ts"),
    ];
    const localEdges = new Map<string, string[]>([
      ["readme.ts", ["favicon.ico"]],
    ]);
    const groups = groupFiles(files, { localEdges });
    // No group should have a dotted or mangled label.
    for (const g of groups) {
      expect(g.id.startsWith(".")).toBe(false);
      expect(g.label.startsWith(".")).toBe(false);
    }
    // Both files land in "Other".
    const other = groups.find((g) => g.id === "other");
    expect(other?.files.map((f) => f.path).sort()).toEqual([
      "favicon.ico",
      "readme.ts",
    ]);
  });
});

describe("groupFiles consolidation cap", () => {
  it("caps vertical groups at 20 by merging smallest into Other", () => {
    // Build 25 feature directories each with enough files to promote.
    const files: FileInfo[] = [];
    for (let g = 0; g < 25; g++) {
      const size = 6 + g; // dir0 has 6 files, dir24 has 30 files
      for (let i = 0; i < size; i++) {
        files.push(makeFile(`dir${g}/file${i}.ts`));
      }
    }
    const groups = groupFiles(files);
    const verticals = groups.filter((g) => g.type === "vertical");
    // At most 20 verticals (including Other).
    expect(verticals.length).toBeLessThanOrEqual(20);
    // Other exists and holds the merged files from the smallest groups.
    const other = verticals.find((g) => g.id === "other");
    expect(other).toBeDefined();
    expect(other!.files.length).toBeGreaterThan(0);
  });

  it("pinned docs-folder priors survive consolidation", () => {
    const files: FileInfo[] = [];
    // 22 large feature dirs + 1 tiny dir that matches a prior.
    for (let g = 0; g < 22; g++) {
      for (let i = 0; i < 6; i++) {
        files.push(makeFile(`dir${g}/file${i}.ts`));
      }
    }
    files.push(makeFile("special/only.ts"));
    const priors = {
      docFolders: [{ name: "special", key: "special" }],
    };
    const groups = groupFiles(files, { priors });
    const specialGroup = groups.find((g) => g.label === "Special");
    // Prior-pinned group survives the cap even though it's the smallest.
    expect(specialGroup).toBeDefined();
    expect(specialGroup!.files).toHaveLength(1);
  });
});
