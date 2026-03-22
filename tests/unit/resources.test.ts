import { describe, it, expect, vi, beforeEach } from "vitest";
import { freemem, cpus } from "node:os";

// Mock node:os so tests are deterministic and don't depend on host machine.
vi.mock("node:os", () => ({
  freemem: vi.fn().mockReturnValue(8 * 1024 * 1024 * 1024), // 8 GB
  cpus: vi.fn().mockReturnValue(new Array(8).fill({ model: "mock", speed: 2400, times: {} })),
}));

import {
  computeMaxConcurrency,
  describeResourceLimits,
  computeAgentsPerGroup,
  computeOrgWorkers,
  LARGE_PROJECT_THRESHOLD,
} from "../../src/resources.js";

/*
 * Tests for src/resources.ts
 *
 * Covers:
 *   - LARGE_PROJECT_THRESHOLD constant value
 *   - computeMaxConcurrency: resource-based concurrency ceiling
 *   - computeAgentsPerGroup: multi-agent scaling for large projects
 *   - describeResourceLimits: human-readable summary
 */

describe("resources", () => {
  const mockedFreemem = vi.mocked(freemem);
  const mockedCpus = vi.mocked(cpus);

  beforeEach(() => {
    vi.clearAllMocks();
    // Reset to defaults: 8 GB free, 8 cores → ceiling of 8
    mockedFreemem.mockReturnValue(8 * 1024 * 1024 * 1024);
    mockedCpus.mockReturnValue(
      new Array(8).fill({ model: "mock", speed: 2400, times: {} }) as ReturnType<typeof cpus>,
    );
  });

  // ── LARGE_PROJECT_THRESHOLD ──────────────────────────────────────────

  describe("LARGE_PROJECT_THRESHOLD", () => {
    it("equals 200", () => {
      expect(LARGE_PROJECT_THRESHOLD).toBe(200);
    });
  });

  // ── computeMaxConcurrency ────────────────────────────────────────────

  describe("computeMaxConcurrency", () => {
    it("returns min(cpu, memory) with defaults", () => {
      // 8 GB / 500 MB = 16 by memory, 8 cores → min is 8
      expect(computeMaxConcurrency()).toBe(8);
    });

    it("clamps user-requested value to resource ceiling", () => {
      expect(computeMaxConcurrency(20)).toBe(8);
    });

    it("honours user-requested value when within ceiling", () => {
      expect(computeMaxConcurrency(3)).toBe(3);
    });

    it("returns at least CONCURRENCY_FLOOR (4) even with minimal resources", () => {
      mockedFreemem.mockReturnValue(100 * 1024 * 1024); // 100 MB
      mockedCpus.mockReturnValue(
        [{ model: "mock", speed: 2400, times: {} }] as ReturnType<typeof cpus>,
      );
      expect(computeMaxConcurrency()).toBe(4);
    });
  });

  // ── computeAgentsPerGroup ────────────────────────────────────────────

  describe("computeAgentsPerGroup", () => {
    it("returns 1 for projects at or below the threshold", () => {
      expect(computeAgentsPerGroup(100)).toBe(1);
      expect(computeAgentsPerGroup(200)).toBe(1);
    });

    it("returns MIN (4) just above the threshold", () => {
      expect(computeAgentsPerGroup(201)).toBe(4);
    });

    it("returns MAX (8) for very large projects", () => {
      expect(computeAgentsPerGroup(2000)).toBe(8);
      expect(computeAgentsPerGroup(5000)).toBe(8);
    });

    it("scales linearly between 4 and 8 in the middle range", () => {
      // ~600 files: roughly halfway in the 200-1000 range → ~6
      const result = computeAgentsPerGroup(600);
      expect(result).toBeGreaterThanOrEqual(4);
      expect(result).toBeLessThanOrEqual(8);
    });

    it("respects an explicit resource ceiling", () => {
      // Large project but ceiling is 5 → clamped to 5
      expect(computeAgentsPerGroup(1000, 5)).toBeLessThanOrEqual(5);
    });

    it("returns at least MIN_AGENTS_PER_GROUP even if ceiling is low", () => {
      // Large project, ceiling only 2 → still returns 4
      expect(computeAgentsPerGroup(1000, 2)).toBe(4);
    });

    it("returns 1 when fileCount is 0", () => {
      expect(computeAgentsPerGroup(0)).toBe(1);
    });

    it("uses computeMaxConcurrency as default ceiling", () => {
      // With 8 cores / 8 GB → ceiling 8, 1000 files → desired 8 → result 8
      expect(computeAgentsPerGroup(1000)).toBe(8);
    });
  });

  // ── describeResourceLimits ───────────────────────────────────────────

  describe("describeResourceLimits", () => {
    it("includes free_mem, cpus, and effective fields", () => {
      const desc = describeResourceLimits();
      expect(desc).toContain("free_mem=");
      expect(desc).toContain("cpus=8");
      expect(desc).toContain("effective=8");
    });

    it("shows clamped note when user value exceeds ceiling", () => {
      const desc = describeResourceLimits(20);
      expect(desc).toContain("clamped");
    });
  });

  // ── computeOrgWorkers ───────────────────────────────────────────────

  describe("computeOrgWorkers", () => {
    it("should return 1 for file count at or below parallel threshold (8)", () => {
      expect(computeOrgWorkers(8, 10)).toBe(1);
      expect(computeOrgWorkers(5, 10)).toBe(1);
    });

    it("should return 4 (minimum) for 9 files", () => {
      expect(computeOrgWorkers(9, 10)).toBe(4);
    });

    it("should return 7 (maximum) for 50+ files", () => {
      expect(computeOrgWorkers(50, 10)).toBe(7);
      expect(computeOrgWorkers(100, 10)).toBe(7);
    });

    it("should scale linearly between 9 and 50 files", () => {
      const at9 = computeOrgWorkers(9, 10);
      const at30 = computeOrgWorkers(30, 10);
      const at50 = computeOrgWorkers(50, 10);
      expect(at9).toBe(4);
      expect(at30).toBeGreaterThanOrEqual(4);
      expect(at30).toBeLessThanOrEqual(7);
      expect(at50).toBe(7);
      // Monotonically non-decreasing
      expect(at30).toBeGreaterThanOrEqual(at9);
      expect(at50).toBeGreaterThanOrEqual(at30);
    });

    it("should clamp to resource ceiling", () => {
      // Resource ceiling of 2 should cap workers at 2
      expect(computeOrgWorkers(50, 2)).toBe(2);
    });

    it("should return at least 1 even with tiny resource ceiling", () => {
      expect(computeOrgWorkers(50, 1)).toBe(1);
    });

    it("should use computeMaxConcurrency when no ceiling provided", () => {
      // This depends on the actual system resources, so just verify it returns a number >= 1
      const result = computeOrgWorkers(50);
      expect(result).toBeGreaterThanOrEqual(1);
      expect(result).toBeLessThanOrEqual(7);
    });
  });
});
