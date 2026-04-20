import { describe, it, expect } from "vitest";
import {
  isAuthExpired,
  AuthExpiredError,
  InvalidApiKeyError,
  AUTH_EXPIRED_ERROR,
  INVALID_API_KEY_ERROR,
} from "../../../src/auth.js";

/*
 * Tests for src/auth.ts — isAuthExpired & AuthExpiredError (T046)
 *
 * Verifies that:
 *   - isAuthExpired returns true for HTTP 401 status errors
 *   - isAuthExpired returns true for HTTP 403 status errors
 *   - isAuthExpired returns true for errors with statusCode 401/403
 *   - isAuthExpired returns true for string error codes (unauthorized, forbidden, etc.)
 *   - isAuthExpired returns true for error messages containing auth-related keywords
 *   - isAuthExpired returns false for non-auth errors (500, 404, generic errors)
 *   - isAuthExpired returns false for null/undefined
 *   - isAuthExpired handles string errors (non-object)
 *   - AuthExpiredError has correct name, message, and providerName
 *   - AuthExpiredError preserves the cause
 *   - AUTH_EXPIRED_ERROR constant matches the contract format
 */

describe("auth — isAuthExpired", () => {
  // ── HTTP status codes ─────────────────────────────────────────────

  describe("HTTP status detection", () => {
    it("should return true for status 401", () => {
      expect(isAuthExpired({ status: 401, message: "Unauthorized" })).toBe(true);
    });

    it("should return true for status 403", () => {
      expect(isAuthExpired({ status: 403, message: "Forbidden" })).toBe(true);
    });

    it("should return true for statusCode 401", () => {
      expect(isAuthExpired({ statusCode: 401 })).toBe(true);
    });

    it("should return true for statusCode 403", () => {
      expect(isAuthExpired({ statusCode: 403 })).toBe(true);
    });

    it("should return false for status 500", () => {
      expect(isAuthExpired({ status: 500, message: "Internal Server Error" })).toBe(false);
    });

    it("should return false for status 404", () => {
      expect(isAuthExpired({ status: 404, message: "Not Found" })).toBe(false);
    });

    it("should return false for status 200", () => {
      expect(isAuthExpired({ status: 200 })).toBe(false);
    });

    it("should return false for status 429 (rate limit)", () => {
      expect(isAuthExpired({ status: 429, message: "Too Many Requests" })).toBe(false);
    });
  });

  // ── String code fields ─────────────────────────────────────────────

  describe("error code detection", () => {
    it("should return true for code 'unauthorized'", () => {
      expect(isAuthExpired({ code: "unauthorized" })).toBe(true);
    });

    it("should return true for code 'forbidden'", () => {
      expect(isAuthExpired({ code: "forbidden" })).toBe(true);
    });

    it("should return true for code 'authentication_error'", () => {
      expect(isAuthExpired({ code: "authentication_error" })).toBe(true);
    });

    it("should return true for code 'invalid_api_key'", () => {
      expect(isAuthExpired({ code: "invalid_api_key" })).toBe(true);
    });

    it("should return true for code 'expired_token'", () => {
      expect(isAuthExpired({ code: "expired_token" })).toBe(true);
    });

    it("should return true for code 'UNAUTHORIZED' (case-insensitive)", () => {
      expect(isAuthExpired({ code: "UNAUTHORIZED" })).toBe(true);
    });

    it("should return false for code 'rate_limit'", () => {
      expect(isAuthExpired({ code: "rate_limit" })).toBe(false);
    });

    it("should return false for code 'server_error'", () => {
      expect(isAuthExpired({ code: "server_error" })).toBe(false);
    });
  });

  // ── Message keyword detection ──────────────────────────────────────

  describe("message keyword detection", () => {
    it("should return true for message containing '401'", () => {
      expect(isAuthExpired({ message: "HTTP error 401: Unauthorized" })).toBe(true);
    });

    it("should return true for message containing '403'", () => {
      expect(isAuthExpired({ message: "HTTP error 403: Forbidden" })).toBe(true);
    });

    it("should return true for message containing 'unauthorized'", () => {
      expect(isAuthExpired({ message: "Request unauthorized" })).toBe(true);
    });

    it("should return true for message containing 'forbidden'", () => {
      expect(isAuthExpired({ message: "Access forbidden" })).toBe(true);
    });

    it("should return true for message containing 'authentication'", () => {
      expect(isAuthExpired({ message: "Authentication failed" })).toBe(true);
    });

    it("should return true for message containing 'expired'", () => {
      expect(isAuthExpired({ message: "Token has expired" })).toBe(true);
    });

    it("should return true for message containing 'invalid key'", () => {
      expect(isAuthExpired({ message: "Invalid API key provided" })).toBe(true);
    });

    it("should return true for message containing 'invalid api key'", () => {
      expect(isAuthExpired(new Error("invalid api key"))).toBe(true);
    });

    it("should return false for message about network timeout", () => {
      expect(isAuthExpired({ message: "Connection timed out" })).toBe(false);
    });

    it("should return false for message about rate limiting", () => {
      expect(isAuthExpired({ message: "Rate limit exceeded" })).toBe(false);
    });
  });

  // ── Edge cases ────────────────────────────────────────────────────

  describe("edge cases", () => {
    it("should return false for null", () => {
      expect(isAuthExpired(null)).toBe(false);
    });

    it("should return false for undefined", () => {
      expect(isAuthExpired(undefined)).toBe(false);
    });

    it("should return false for empty object", () => {
      expect(isAuthExpired({})).toBe(false);
    });

    it("should return false for a number", () => {
      expect(isAuthExpired(42)).toBe(false);
    });

    it("should return true for a string containing 'unauthorized'", () => {
      expect(isAuthExpired("unauthorized request")).toBe(true);
    });

    it("should return true for a string containing '401'", () => {
      expect(isAuthExpired("HTTP 401")).toBe(true);
    });

    it("should return false for a string with no auth keywords", () => {
      expect(isAuthExpired("something went wrong")).toBe(false);
    });

    it("should return false for a boolean", () => {
      expect(isAuthExpired(false)).toBe(false);
    });

    it("should handle Error instances with status property", () => {
      const err = new Error("Request failed");
      (err as any).status = 401;
      expect(isAuthExpired(err)).toBe(true);
    });

    it("should handle Error instances with statusCode property", () => {
      const err = new Error("Request failed");
      (err as any).statusCode = 403;
      expect(isAuthExpired(err)).toBe(true);
    });
  });
});

// ── AuthExpiredError ──────────────────────────────────────────────────

describe("auth — AuthExpiredError", () => {
  it("should have the name 'AuthExpiredError'", () => {
    const err = new AuthExpiredError("anthropic");
    expect(err.name).toBe("AuthExpiredError");
  });

  it("should be an instance of Error", () => {
    const err = new AuthExpiredError("anthropic");
    expect(err).toBeInstanceOf(Error);
  });

  it("should store the provider name", () => {
    const err = new AuthExpiredError("anthropic");
    expect(err.providerName).toBe("anthropic");
  });

  it("should format the message using AUTH_EXPIRED_ERROR template", () => {
    const err = new AuthExpiredError("anthropic");
    expect(err.message).toContain("Authentication expired for anthropic");
    expect(err.message).toContain("npx @pruddiman/hem auth login");
  });

  it("should replace the provider name placeholder in the message", () => {
    const err = new AuthExpiredError("openai");
    expect(err.message).toContain("Authentication expired for openai");
  });

  it("should preserve the cause when provided", () => {
    const originalError = new Error("HTTP 401");
    const err = new AuthExpiredError("anthropic", originalError);
    expect((err as any).cause).toBe(originalError);
  });

  it("should work without a cause", () => {
    const err = new AuthExpiredError("anthropic");
    expect((err as any).cause).toBeUndefined();
  });
});

// ── AUTH_EXPIRED_ERROR constant ──────────────────────────────────────

describe("auth — AUTH_EXPIRED_ERROR constant", () => {
  it("should contain the {providerName} placeholder", () => {
    expect(AUTH_EXPIRED_ERROR).toContain("{providerName}");
  });

  it("should contain the re-auth command", () => {
    expect(AUTH_EXPIRED_ERROR).toContain("npx @pruddiman/hem auth login");
  });

  it("should match the contract format (multiline with hint)", () => {
    expect(AUTH_EXPIRED_ERROR).toContain("Authentication expired for {providerName}.");
    expect(AUTH_EXPIRED_ERROR).toContain("Run `npx @pruddiman/hem auth login` to re-authenticate.");
  });
});

// ── INVALID_API_KEY_ERROR constant ──────────────────────────────────

/*
 * Tests for src/auth.ts — INVALID_API_KEY_ERROR constant (T048)
 *
 * Verifies that:
 *   - Contains the {providerID} placeholder
 *   - Contains the verify-key suggestion
 *   - Matches the contract format (multiline)
 */

describe("auth — INVALID_API_KEY_ERROR constant", () => {
  it("should contain the {providerID} placeholder", () => {
    expect(INVALID_API_KEY_ERROR).toContain("{providerID}");
  });

  it("should contain the verify-key suggestion", () => {
    expect(INVALID_API_KEY_ERROR).toContain("Please verify your API key is correct and has not expired.");
  });

  it("should match the contract format (multiline with hint)", () => {
    expect(INVALID_API_KEY_ERROR).toContain('Authentication failed for provider "{providerID}".');
    expect(INVALID_API_KEY_ERROR).toContain("Please verify your API key is correct and has not expired.");
  });

  it("should end with a newline for clean terminal output", () => {
    expect(INVALID_API_KEY_ERROR).toMatch(/\n$/);
  });
});

// ── InvalidApiKeyError ──────────────────────────────────────────────

/*
 * Tests for src/auth.ts — InvalidApiKeyError class (T048)
 *
 * Verifies that:
 *   - InvalidApiKeyError is a proper Error subclass
 *   - InvalidApiKeyError has name "InvalidApiKeyError"
 *   - InvalidApiKeyError stores the providerID
 *   - InvalidApiKeyError message uses the INVALID_API_KEY_ERROR template
 *   - InvalidApiKeyError replaces the {providerID} placeholder
 *   - InvalidApiKeyError preserves cause when provided
 *   - InvalidApiKeyError has no cause when none provided
 *   - InvalidApiKeyError is distinguishable from AuthExpiredError
 */

describe("auth — InvalidApiKeyError", () => {
  it("should have the name 'InvalidApiKeyError'", () => {
    const err = new InvalidApiKeyError("anthropic");
    expect(err.name).toBe("InvalidApiKeyError");
  });

  it("should be an instance of Error", () => {
    const err = new InvalidApiKeyError("anthropic");
    expect(err).toBeInstanceOf(Error);
  });

  it("should store the provider ID", () => {
    const err = new InvalidApiKeyError("anthropic");
    expect(err.providerID).toBe("anthropic");
  });

  it("should format the message using INVALID_API_KEY_ERROR template", () => {
    const err = new InvalidApiKeyError("anthropic");
    expect(err.message).toContain('Authentication failed for provider "anthropic"');
    expect(err.message).toContain("Please verify your API key is correct and has not expired.");
  });

  it("should replace the provider ID placeholder in the message", () => {
    const err = new InvalidApiKeyError("openai");
    expect(err.message).toContain('Authentication failed for provider "openai"');
  });

  it("should preserve the cause when provided", () => {
    const originalError = new Error("HTTP 401");
    const err = new InvalidApiKeyError("anthropic", originalError);
    expect((err as any).cause).toBe(originalError);
  });

  it("should work without a cause", () => {
    const err = new InvalidApiKeyError("anthropic");
    expect((err as any).cause).toBeUndefined();
  });

  it("should be distinguishable from AuthExpiredError", () => {
    const invalidKeyErr = new InvalidApiKeyError("anthropic");
    const authExpiredErr = new AuthExpiredError("anthropic");

    expect(invalidKeyErr).toBeInstanceOf(InvalidApiKeyError);
    expect(invalidKeyErr).not.toBeInstanceOf(AuthExpiredError);
    expect(authExpiredErr).toBeInstanceOf(AuthExpiredError);
    expect(authExpiredErr).not.toBeInstanceOf(InvalidApiKeyError);
  });

  it("should be distinguishable from generic Error via instanceof", () => {
    const invalidKeyErr = new InvalidApiKeyError("anthropic");
    const genericErr = new Error("auth failed");

    expect(invalidKeyErr).toBeInstanceOf(InvalidApiKeyError);
    expect(genericErr).not.toBeInstanceOf(InvalidApiKeyError);
  });

  it("should handle hyphenated provider IDs", () => {
    const err = new InvalidApiKeyError("github-copilot");
    expect(err.providerID).toBe("github-copilot");
    expect(err.message).toContain('Authentication failed for provider "github-copilot"');
  });
});
