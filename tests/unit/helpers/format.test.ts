import { describe, it, expect } from "vitest";
import { formatElapsed } from "../../../src/helpers/format.js";

describe("helpers/format", () => {
  describe("formatElapsed", () => {
    it("formats seconds only when under 60s", () => {
      expect(formatElapsed(0, 45000)).toBe("45s");
    });

    it("formats minutes and seconds", () => {
      expect(formatElapsed(0, 154000)).toBe("2m 34s");
    });

    it("formats exact minutes with 0 seconds", () => {
      expect(formatElapsed(0, 120000)).toBe("2m 0s");
    });

    it("formats 0 seconds", () => {
      expect(formatElapsed(1000, 1000)).toBe("0s");
    });

    it("rounds to nearest second", () => {
      expect(formatElapsed(0, 1499)).toBe("1s");
      expect(formatElapsed(0, 1500)).toBe("2s");
    });
  });
});
