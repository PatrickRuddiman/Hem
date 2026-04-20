import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import { render, cleanup } from "ink-testing-library";
import {
  AuthPrompt,
  ApiKeyInput,
  ConfigPrompt,
  FreeModelPicker,
  OAuthProviderSelect,
  OAuthWaiting,
} from "../../../src/progress.js";
import type {
  AuthChoice,
  AuthPromptProps,
  ApiKeyInputProps,
  ConfigOption,
  ConfigPromptProps,
  FreeModelPickerProps,
  OAuthProviderOption,
  OAuthProviderSelectProps,
  OAuthWaitingProps,
} from "../../../src/progress.js";
import {
  ARROW_UP,
  ARROW_DOWN,
  ENTER,
  BACKSPACE,
  sampleConfigOptions,
  sampleModels,
  sampleProviders,
  sampleOAuthProviders,
} from "./_fixtures.js";

/*
 * Tests for src/progress.tsx — Ink Auth Prompt Components (T012)
 *
 * Verifies that:
 *   - AuthPrompt renders 4 options with correct labels and descriptions
 *   - AuthPrompt arrow-key navigation highlights the correct option
 *   - AuthPrompt Enter key calls onSelect with the correct choice
 *   - ApiKeyInput shows provider list in select-provider phase
 *   - ApiKeyInput transitions to key entry after provider selection
 *   - ApiKeyInput submits provider + key on Enter
 *   - FreeModelPicker renders models with data security annotations
 *   - FreeModelPicker arrow-key navigation highlights the correct model
 *   - FreeModelPicker Enter key calls onSelect with the correct model
 *   - FreeModelPicker shows warning disclaimer
 *   - OAuthProviderSelect renders provider list and handles selection
 *   - OAuthWaiting renders authentication URL and status
 *   - Auth-related type exports are importable
 */

afterEach(() => {
  cleanup();
});

// Polls `lastFrame()` until `predicate` returns true, or until the timeout
// elapses. Preferred over a fixed setTimeout when asserting that Ink has
// finished re-rendering after a stdin event, since React batching can push
// the render past a hard-coded delay and cause flaky test runs.
async function waitForFrame(
  lastFrame: () => string | undefined,
  predicate: (frame: string) => boolean,
  { timeoutMs = 500, intervalMs = 10 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const frame = lastFrame();
    if (frame && predicate(frame)) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    `waitForFrame timed out after ${timeoutMs}ms. Last frame:\n${lastFrame() ?? "<empty>"}`,
  );
}

// ── AuthPrompt ─────────────────────────────────────────────────────────

describe("progress — AuthPrompt", () => {
  it("renders all four option labels", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(<AuthPrompt onSelect={onSelect} />);
    const frame = lastFrame()!;

    expect(frame).toContain("Log in with a provider (recommended)");
    expect(frame).toContain("Enter an API key");
    expect(frame).toContain("Use free models");
    expect(frame).toContain("Exit");
  });

  it("renders all four option descriptions", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(<AuthPrompt onSelect={onSelect} />);
    const frame = lastFrame()!;

    expect(frame).toContain(
      "Opens your browser to authenticate with Claude, GitHub Copilot, OpenAI, etc.",
    );
    expect(frame).toContain(
      "Manually paste an API key for any supported provider.",
    );
    expect(frame).toContain(
      "Try free models from Opencode. No account required to start.",
    );
    expect(frame).toContain("Set up later and come back.");
  });

  it("renders the header text", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(<AuthPrompt onSelect={onSelect} />);
    const frame = lastFrame()!;

    expect(frame).toContain(
      "No LLM provider configured. Choose how to get started:",
    );
  });

  it("shows pointer on the first option by default", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(<AuthPrompt onSelect={onSelect} />);
    const frame = lastFrame()!;

    // The first option should have the pointer character
    expect(frame).toContain("\u276F Log in with a provider");
  });

  it("calls onSelect with 'oauth' when Enter is pressed on first option", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(<AuthPrompt onSelect={onSelect} />);

    stdin.write(ENTER);

    // Wait for React to process the event
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith("oauth");
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("navigates down and selects 'api-key' on second option", async () => {
    const onSelect = vi.fn();
    const { stdin, lastFrame } = render(<AuthPrompt onSelect={onSelect} />);

    stdin.write(ARROW_DOWN);
    await waitForFrame(lastFrame, (f) => f.includes("\u276F Enter an API key"));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith("api-key");
  });

  it("navigates to 'free' (third option) and selects it", async () => {
    const onSelect = vi.fn();
    const { stdin, lastFrame } = render(<AuthPrompt onSelect={onSelect} />);

    stdin.write(ARROW_DOWN);
    await waitForFrame(lastFrame, (f) => f.includes("\u276F Enter an API key"));
    stdin.write(ARROW_DOWN);
    await waitForFrame(lastFrame, (f) => f.includes("\u276F Use free models"));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith("free");
  });

  it("navigates to 'exit' (fourth option) and selects it", async () => {
    const onSelect = vi.fn();
    const { stdin, lastFrame } = render(<AuthPrompt onSelect={onSelect} />);

    stdin.write(ARROW_DOWN);
    await waitForFrame(lastFrame, (f) => f.includes("\u276F Enter an API key"));
    stdin.write(ARROW_DOWN);
    await waitForFrame(lastFrame, (f) => f.includes("\u276F Use free models"));
    stdin.write(ARROW_DOWN);
    await waitForFrame(lastFrame, (f) => f.includes("\u276F Exit"));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith("exit");
  });

  it("does not go above the first option on up-arrow at top", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(<AuthPrompt onSelect={onSelect} />);

    // Already at index 0, pressing up should stay at 0
    stdin.write(ARROW_UP);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith("oauth");
  });

  it("does not go below the last option on down-arrow at bottom", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(<AuthPrompt onSelect={onSelect} />);

    // Navigate to the last option
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Try to go past the last option
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith("exit");
  });

  it("navigates down then up correctly", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(<AuthPrompt onSelect={onSelect} />);

    // Go down to 'free' (index 2), then back up to 'api-key' (index 1)
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 100));
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 100));
    stdin.write(ARROW_UP);
    await new Promise((resolve) => setTimeout(resolve, 100));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(onSelect).toHaveBeenCalledWith("api-key");
  });

  it("does not call onSelect without pressing Enter", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(<AuthPrompt onSelect={onSelect} />);

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).not.toHaveBeenCalled();
  });
});

// ── ApiKeyInput ────────────────────────────────────────────────────────

describe("progress — ApiKeyInput", () => {
  it("renders provider selection list initially", () => {
    const onSubmit = vi.fn();
    const { lastFrame } = render(
      <ApiKeyInput providers={sampleProviders} onSubmit={onSubmit} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Select a provider:");
    expect(frame).toContain("anthropic");
    expect(frame).toContain("openai");
    expect(frame).toContain("google");
  });

  it("shows pointer on first provider by default", () => {
    const onSubmit = vi.fn();
    const { lastFrame } = render(
      <ApiKeyInput providers={sampleProviders} onSubmit={onSubmit} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("\u276F anthropic");
  });

  it("transitions to key entry after selecting a provider", async () => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <ApiKeyInput providers={sampleProviders} onSubmit={onSubmit} />,
    );

    // Select the first provider (anthropic)
    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const frame = lastFrame()!;
    expect(frame).toContain("Enter API key for");
    expect(frame).toContain("anthropic");
  });

  it("selects second provider when navigating down first", async () => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <ApiKeyInput providers={sampleProviders} onSubmit={onSubmit} />,
    );

    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const frame = lastFrame()!;
    expect(frame).toContain("openai");
    expect(frame).toContain("Enter API key for");
  });

  it("accepts text input for the API key", async () => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <ApiKeyInput providers={sampleProviders} onSubmit={onSubmit} />,
    );

    // Select provider
    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Type a key
    stdin.write("s");
    stdin.write("k");
    stdin.write("-");
    stdin.write("t");
    await new Promise((resolve) => setTimeout(resolve, 50));

    const frame = lastFrame()!;
    // The first 4 chars should be visible, followed by dots for any additional chars
    expect(frame).toContain("sk-t");
  });

  it("calls onSubmit with provider and key on Enter", async () => {
    const onSubmit = vi.fn();
    const { stdin } = render(
      <ApiKeyInput providers={sampleProviders} onSubmit={onSubmit} />,
    );

    // Select provider
    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Type a key
    stdin.write("s");
    stdin.write("k");
    stdin.write("-");
    stdin.write("t");
    stdin.write("e");
    stdin.write("s");
    stdin.write("t");
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Submit
    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSubmit).toHaveBeenCalledWith("anthropic", "sk-test");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("does not submit empty key", async () => {
    const onSubmit = vi.fn();
    const { stdin } = render(
      <ApiKeyInput providers={sampleProviders} onSubmit={onSubmit} />,
    );

    // Select provider
    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Press Enter without typing anything
    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("supports backspace in key entry", async () => {
    const onSubmit = vi.fn();
    const { stdin } = render(
      <ApiKeyInput providers={sampleProviders} onSubmit={onSubmit} />,
    );

    // Select provider
    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Type "abc", then backspace once to get "ab", then type "d" to get "abd"
    stdin.write("a");
    stdin.write("b");
    stdin.write("c");
    stdin.write(BACKSPACE);
    stdin.write("d");
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Submit
    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSubmit).toHaveBeenCalledWith("anthropic", "abd");
  });

  it("masks API key after 4 characters", async () => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <ApiKeyInput providers={sampleProviders} onSubmit={onSubmit} />,
    );

    // Select provider
    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Type a longer key — Ink's useInput processes pasted text as a single input call
    stdin.write("sk-ant-xxx");
    await new Promise((resolve) => setTimeout(resolve, 50));

    const frame = lastFrame()!;
    // The masked key should contain bullet characters for chars beyond position 4
    expect(frame).toContain("\u2022"); // bullet character for masking
  });

  it("does not navigate providers past the end", async () => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <ApiKeyInput providers={sampleProviders} onSubmit={onSubmit} />,
    );

    // Navigate past the last provider
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN); // Should stay at last
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Select and verify it's the last provider
    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const frame = lastFrame()!;
    expect(frame).toContain("google");
  });

  it("handles empty provider list gracefully", () => {
    const onSubmit = vi.fn();
    const { lastFrame } = render(
      <ApiKeyInput providers={[]} onSubmit={onSubmit} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Select a provider:");
  });

  it("shows 'Press Enter to submit' hint in key entry phase", async () => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <ApiKeyInput providers={sampleProviders} onSubmit={onSubmit} />,
    );

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const frame = lastFrame()!;
    expect(frame).toContain("Press Enter to submit");
  });
});

// ── FreeModelPicker ────────────────────────────────────────────────────

describe("progress — FreeModelPicker", () => {
  it("renders all model names", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <FreeModelPicker models={sampleModels} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("GPT-5 Nano");
    expect(frame).toContain("Kimi K2.5 Free");
    expect(frame).toContain("MiniMax M2.5 Free");
    expect(frame).toContain("Big Pickle");
  });

  it("renders the header text", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <FreeModelPicker models={sampleModels} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Available free models:");
  });

  it("shows zero-retention annotation with checkmark", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <FreeModelPicker models={sampleModels} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Zero data retention \u2713");
  });

  it("shows may-train annotation with warning icon", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <FreeModelPicker models={sampleModels} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Data may be used for training \u26A0");
  });

  it("shows unknown retention annotation", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <FreeModelPicker models={sampleModels} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Data retention unknown");
  });

  it("shows the warning disclaimer about training data", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <FreeModelPicker models={sampleModels} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("may use your code for model training");
    expect(frame).toContain(
      "zero-retention model or log in with a paid provider",
    );
  });

  it("shows the live availability note", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <FreeModelPicker models={sampleModels} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain(
      "Free model availability is fetched live and may change.",
    );
  });

  it("shows pointer on the first model by default", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <FreeModelPicker models={sampleModels} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("\u276F GPT-5 Nano");
  });

  it("calls onSelect with the first model on Enter", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <FreeModelPicker models={sampleModels} onSelect={onSelect} />,
    );

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(sampleModels[0]);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("navigates down and selects second model", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <FreeModelPicker models={sampleModels} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 100));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(onSelect).toHaveBeenCalledWith(sampleModels[1]);
  });

  it("navigates to last model and selects it", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <FreeModelPicker models={sampleModels} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(sampleModels[3]);
  });

  it("does not go above the first model on up-arrow at top", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <FreeModelPicker models={sampleModels} onSelect={onSelect} />,
    );

    stdin.write(ARROW_UP);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(sampleModels[0]);
  });

  it("does not go below the last model on down-arrow at bottom", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <FreeModelPicker models={sampleModels} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN); // Should stay at last
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(sampleModels[3]);
  });

  it("navigates down then up correctly", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <FreeModelPicker models={sampleModels} onSelect={onSelect} />,
    );

    // Go to index 2, then back to index 1
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_UP);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(sampleModels[1]);
  });

  it("does not call onSelect without pressing Enter", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <FreeModelPicker models={sampleModels} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).not.toHaveBeenCalled();
  });

  it("handles empty model list gracefully", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <FreeModelPicker models={[]} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Available free models:");
  });

  it("handles single model list", async () => {
    const onSelect = vi.fn();
    const singleModel = [sampleModels[0]!];
    const { stdin, lastFrame } = render(
      <FreeModelPicker models={singleModel} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("GPT-5 Nano");
    expect(frame).toContain("\u276F GPT-5 Nano");

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(singleModel[0]);
  });

  it("includes 'Free' label in annotations", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <FreeModelPicker models={sampleModels} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    // The "Free" prefix should appear in annotations
    expect(frame).toContain("Free \u00B7 Zero data retention");
    expect(frame).toContain("Free \u00B7 Data may be used for training");
  });
});

// ── OAuthProviderSelect ────────────────────────────────────────────────

describe("progress — OAuthProviderSelect", () => {
  it("renders all provider names", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <OAuthProviderSelect providers={sampleOAuthProviders} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Anthropic");
    expect(frame).toContain("OpenAI");
    expect(frame).toContain("Google AI");
  });

  it("renders the header text", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <OAuthProviderSelect providers={sampleOAuthProviders} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Select a provider to log in with:");
  });

  it("shows browser authentication hint", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <OAuthProviderSelect providers={sampleOAuthProviders} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("This will open your browser to complete authentication.");
  });

  it("shows pointer on the first provider by default", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <OAuthProviderSelect providers={sampleOAuthProviders} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("\u276F Anthropic");
  });

  it("calls onSelect with the first provider on Enter", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <OAuthProviderSelect providers={sampleOAuthProviders} onSelect={onSelect} />,
    );

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(sampleOAuthProviders[0]);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("navigates down and selects second provider", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <OAuthProviderSelect providers={sampleOAuthProviders} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(sampleOAuthProviders[1]);
  });

  it("navigates to last provider and selects it", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <OAuthProviderSelect providers={sampleOAuthProviders} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(sampleOAuthProviders[2]);
  });

  it("does not go above the first provider on up-arrow at top", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <OAuthProviderSelect providers={sampleOAuthProviders} onSelect={onSelect} />,
    );

    stdin.write(ARROW_UP);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(sampleOAuthProviders[0]);
  });

  it("does not go below the last provider on down-arrow at bottom", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <OAuthProviderSelect providers={sampleOAuthProviders} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN); // Should stay at last
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(sampleOAuthProviders[2]);
  });

  it("navigates down then up correctly", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <OAuthProviderSelect providers={sampleOAuthProviders} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_UP);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(sampleOAuthProviders[1]);
  });

  it("does not call onSelect without pressing Enter", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <OAuthProviderSelect providers={sampleOAuthProviders} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).not.toHaveBeenCalled();
  });

  it("handles empty provider list gracefully", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <OAuthProviderSelect providers={[]} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Select a provider to log in with:");
  });

  it("handles single provider", async () => {
    const onSelect = vi.fn();
    const singleProvider = [sampleOAuthProviders[0]!];
    const { stdin, lastFrame } = render(
      <OAuthProviderSelect providers={singleProvider} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Anthropic");
    expect(frame).toContain("\u276F Anthropic");

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(singleProvider[0]);
  });
});

// ── OAuthWaiting ──────────────────────────────────────────────────────

describe("progress — OAuthWaiting", () => {
  it("renders the provider name", () => {
    const { lastFrame } = render(
      <OAuthWaiting providerName="Anthropic" url="https://auth.example.com" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Anthropic");
  });

  it("renders the authentication URL", () => {
    const url = "https://auth.example.com/oauth/authorize?client_id=123";
    const { lastFrame } = render(
      <OAuthWaiting providerName="Anthropic" url={url} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain(url);
  });

  it("shows browser opening message", () => {
    const { lastFrame } = render(
      <OAuthWaiting providerName="OpenAI" url="https://auth.example.com" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Opening browser to authenticate with");
    expect(frame).toContain("OpenAI");
  });

  it("shows manual URL hint", () => {
    const { lastFrame } = render(
      <OAuthWaiting providerName="Anthropic" url="https://auth.example.com" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("If your browser doesn't open, visit:");
  });

  it("shows waiting message", () => {
    const { lastFrame } = render(
      <OAuthWaiting providerName="Anthropic" url="https://auth.example.com" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Waiting for authentication to complete...");
  });
});

// ── ConfigPrompt ──────────────────────────────────────────────────────

describe("progress — ConfigPrompt", () => {
  it("renders the header text", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain(
      "Select a provider and model for this project:",
    );
  });

  it("renders all option labels", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Anthropic — claude-sonnet-4");
    expect(frame).toContain("OpenAI — gpt-5");
    expect(frame).toContain("Google — gemini-3-pro");
  });

  it("renders descriptions when present", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Fast and capable model from Anthropic.");
    expect(frame).toContain("Latest model from OpenAI.");
  });

  it("renders the help footer", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Use arrow keys to navigate, Enter to confirm.");
  });

  it("shows pointer on the first option by default", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("\u276F Anthropic — claude-sonnet-4");
  });

  it("calls onSelect with the first option's ModelSelection on Enter", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith({
      providerID: "anthropic",
      modelID: "claude-sonnet-4",
    });
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("navigates down and selects the second option", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith({
      providerID: "openai",
      modelID: "gpt-5",
    });
  });

  it("navigates to the third option and selects it", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith({
      providerID: "google",
      modelID: "gemini-3-pro",
    });
  });

  it("does not go above the first option on up-arrow at top", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );

    stdin.write(ARROW_UP);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith({
      providerID: "anthropic",
      modelID: "claude-sonnet-4",
    });
  });

  it("does not go below the last option on down-arrow at bottom", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Try to go past the last option
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith({
      providerID: "google",
      modelID: "gemini-3-pro",
    });
  });

  it("navigates down then up correctly", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 100));
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 100));
    stdin.write(ARROW_UP);
    await new Promise((resolve) => setTimeout(resolve, 100));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith({
      providerID: "openai",
      modelID: "gpt-5",
    });
  });

  it("does not call onSelect when options list is empty", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <ConfigPrompt options={[]} onSelect={onSelect} />,
    );

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).not.toHaveBeenCalled();
  });
});

// ── Type exports ───────────────────────────────────────────────────────

describe("progress — type exports", () => {
  it("exports AuthChoice type (compile-time check)", () => {
    // This test verifies the type is importable and usable.
    const choice: AuthChoice = "oauth";
    expect(choice).toBe("oauth");
  });

  it("AuthChoice allows all four valid values", () => {
    const choices: AuthChoice[] = ["oauth", "api-key", "free", "exit"];
    expect(choices).toHaveLength(4);
  });

  it("exports AuthPromptProps interface", () => {
    const props: AuthPromptProps = { onSelect: vi.fn() };
    expect(props.onSelect).toBeDefined();
  });

  it("exports ApiKeyInputProps interface", () => {
    const props: ApiKeyInputProps = {
      providers: ["test"],
      onSubmit: vi.fn(),
    };
    expect(props.providers).toEqual(["test"]);
    expect(props.onSubmit).toBeDefined();
  });

  it("exports FreeModelPickerProps interface", () => {
    const props: FreeModelPickerProps = {
      models: [],
      onSelect: vi.fn(),
    };
    expect(props.models).toEqual([]);
    expect(props.onSelect).toBeDefined();
  });

  it("exports OAuthProviderOption interface", () => {
    const option: OAuthProviderOption = { id: "test", name: "Test" };
    expect(option.id).toBe("test");
    expect(option.name).toBe("Test");
  });

  it("exports OAuthProviderSelectProps interface", () => {
    const props: OAuthProviderSelectProps = {
      providers: [{ id: "test", name: "Test" }],
      onSelect: vi.fn(),
    };
    expect(props.providers).toHaveLength(1);
    expect(props.onSelect).toBeDefined();
  });

  it("exports OAuthWaitingProps interface", () => {
    const props: OAuthWaitingProps = {
      providerName: "Test",
      url: "https://example.com",
    };
    expect(props.providerName).toBe("Test");
    expect(props.url).toBe("https://example.com");
  });

  it("exports ConfigOption interface", () => {
    const option: ConfigOption = {
      value: { providerID: "test", modelID: "test-model" },
      label: "Test — test-model",
    };
    expect(option.value.providerID).toBe("test");
    expect(option.label).toBe("Test — test-model");
  });

  it("exports ConfigPromptProps interface", () => {
    const props: ConfigPromptProps = {
      options: [],
      onSelect: vi.fn(),
    };
    expect(props.options).toEqual([]);
    expect(props.onSelect).toBeDefined();
  });
});
