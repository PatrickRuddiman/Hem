import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import { render, cleanup } from "ink-testing-library";
import {
  AuthPrompt,
  ApiKeyInput,
  FreeModelPicker,
  OAuthProviderSelect,
  OAuthWaiting,
  Header,
  PhaseRow,
  GroupRow,
  GenerationDashboard,
  Summary,
  App,
  formatElapsed,
  LogDashboard,
} from "../../src/progress.js";
import type {
  AuthChoice,
  AuthPromptProps,
  ApiKeyInputProps,
  FreeModelPickerProps,
  OAuthProviderOption,
  OAuthProviderSelectProps,
  OAuthWaitingProps,
  HeaderProps,
  PhaseRowProps,
  GroupRowProps,
  GenerationDashboardProps,
  SummaryProps,
  AppProps,
  DashboardHandle,
} from "../../src/progress.js";
import type { FreeModelInfo, ProgressState, GroupStatus } from "../../src/types.js";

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
 */

afterEach(() => {
  cleanup();
});

// ── Test data ──────────────────────────────────────────────────────────

const sampleModels: FreeModelInfo[] = [
  {
    id: "gpt-5-nano",
    name: "GPT-5 Nano",
    providerID: "opencode",
    dataRetention: "zero-retention",
    retentionNote: "Zero data retention policy.",
  },
  {
    id: "kimi-k2.5-free",
    name: "Kimi K2.5 Free",
    providerID: "opencode",
    dataRetention: "may-train",
    retentionNote: "Data may be used for training during free period.",
  },
  {
    id: "minimax-m2.5-free",
    name: "MiniMax M2.5 Free",
    providerID: "opencode",
    dataRetention: "may-train",
    retentionNote: "Data may be used for training.",
  },
  {
    id: "big-pickle",
    name: "Big Pickle",
    providerID: "opencode",
    dataRetention: "unknown",
    retentionNote: "Data retention policy unknown.",
  },
];

const sampleProviders = ["anthropic", "openai", "google"];

// ── Helper: simulate key press ─────────────────────────────────────────

const ARROW_UP = "\u001B[A";
const ARROW_DOWN = "\u001B[B";
const ENTER = "\r";
const BACKSPACE = "\u007F";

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
      "Try free models from OpenCode Zen. No account required to start.",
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
    const { stdin } = render(<AuthPrompt onSelect={onSelect} />);

    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith("api-key");
  });

  it("navigates to 'free' (third option) and selects it", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(<AuthPrompt onSelect={onSelect} />);

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith("free");
  });

  it("navigates to 'exit' (fourth option) and selects it", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(<AuthPrompt onSelect={onSelect} />);

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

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
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_UP);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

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
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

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

const sampleOAuthProviders: OAuthProviderOption[] = [
  { id: "anthropic", name: "Anthropic" },
  { id: "openai", name: "OpenAI" },
  { id: "google", name: "Google AI" },
];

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
});

// ══════════════════════════════════════════════════════════════════════
// Pipeline Dashboard Component Tests (T024)
// ══════════════════════════════════════════════════════════════════════

// ── Test data ──────────────────────────────────────────────────────────

function createProgressState(
  overrides?: Partial<ProgressState>,
): ProgressState {
  return {
    phase: "discovery",
    modelLabel: "anthropic/claude-sonnet-4",
    totalFiles: 0,
    binaryFilesSkipped: 0,
    totalGroups: 0,
    featureGroups: 0,
    layerGroups: 0,
    totalPages: 0,
    groupStatuses: [],
    dedupResult: undefined,
    indexFiles: [],
    completedSessions: 0,
    failedSessions: 0,
    startedAt: 1000000,
    completedAt: undefined,
    warnings: [],
    ...overrides,
  };
}

const sampleGroupStatuses: GroupStatus[] = [
  {
    topicId: "user-feature",
    outputPath: "features/user.md",
    label: "UserController, UserService, UserModel",
    status: "completed",
  },
  {
    topicId: "order-feature",
    outputPath: "features/order.md",
    label: "OrderController, OrderService",
    status: "completed",
  },
  {
    topicId: "services-layer",
    outputPath: "layers/services.md",
    label: "Generating...",
    status: "generating",
  },
  {
    topicId: "notification-feature",
    outputPath: "features/notification.md",
    label: "NotificationService",
    status: "queued",
  },
  {
    topicId: "payment-feature",
    outputPath: "features/payment.md",
    label: "PaymentController",
    status: "failed",
  },
];

// ── Header ────────────────────────────────────────────────────────────

describe("progress — Header", () => {
  it("renders the version string", () => {
    const { lastFrame } = render(
      <Header modelLabel="anthropic/claude-sonnet-4" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("hemline v1.0.0");
  });

  it("renders the model label", () => {
    const { lastFrame } = render(
      <Header modelLabel="anthropic/claude-sonnet-4" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("anthropic/claude-sonnet-4");
  });

  it("renders the separator dot", () => {
    const { lastFrame } = render(
      <Header modelLabel="opencode/gpt-5-nano" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("\u00B7");
  });

  it("renders different model labels correctly", () => {
    const { lastFrame } = render(
      <Header modelLabel="opencode/gpt-5-nano" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("opencode/gpt-5-nano");
    expect(frame).toContain("hemline v1.0.0");
  });
});

// ── PhaseRow ──────────────────────────────────────────────────────────

describe("progress — PhaseRow", () => {
  it("renders the label in brackets", () => {
    const { lastFrame } = render(
      <PhaseRow label="discovery" description="Found 47 files" status="done" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("[discovery]");
  });

  it("renders the description text", () => {
    const { lastFrame } = render(
      <PhaseRow
        label="discovery"
        description="Found 47 files (3 binary skipped)"
        status="done"
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Found 47 files (3 binary skipped)");
  });

  it("renders checkmark when done", () => {
    const { lastFrame } = render(
      <PhaseRow label="discovery" description="Found 47 files" status="done" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("\u2713");
  });

  it("renders 'Pending' when pending", () => {
    const { lastFrame } = render(
      <PhaseRow label="dedup" description="Pending" status="pending" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Pending");
  });

  it("renders spinner when active", () => {
    const { lastFrame } = render(
      <PhaseRow label="generation" description="3/14 complete" status="active" />,
    );
    const frame = lastFrame()!;

    // The spinner renders a frame character; just check the label is there
    expect(frame).toContain("[generation]");
    expect(frame).toContain("3/14 complete");
  });

  it("renders different phase labels correctly", () => {
    const phases = ["discovery", "grouping", "planning", "generation", "dedup", "indexing"];
    for (const phase of phases) {
      const { lastFrame } = render(
        <PhaseRow label={phase} description="test" status="done" />,
      );
      expect(lastFrame()!).toContain(`[${phase}]`);
      cleanup();
    }
  });
});

// ── GroupRow ──────────────────────────────────────────────────────────

describe("progress — GroupRow", () => {
  it("renders completed group with checkmark and label", () => {
    const group: GroupStatus = {
      topicId: "user-feature",
      outputPath: "features/user.md",
      label: "UserController, UserService",
      status: "completed",
    };
    const { lastFrame } = render(<GroupRow group={group} />);
    const frame = lastFrame()!;

    expect(frame).toContain("\u2713");
    expect(frame).toContain("features/user.md");
    expect(frame).toContain("UserController, UserService");
  });

  it("renders generating group with spinner text", () => {
    const group: GroupStatus = {
      topicId: "services-layer",
      outputPath: "layers/services.md",
      label: "Services overview",
      status: "generating",
    };
    const { lastFrame } = render(<GroupRow group={group} />);
    const frame = lastFrame()!;

    expect(frame).toContain("layers/services.md");
    expect(frame).toContain("Generating...");
  });

  it("renders failed group with cross", () => {
    const group: GroupStatus = {
      topicId: "payment-feature",
      outputPath: "features/payment.md",
      label: "PaymentController",
      status: "failed",
    };
    const { lastFrame } = render(<GroupRow group={group} />);
    const frame = lastFrame()!;

    expect(frame).toContain("\u2717");
    expect(frame).toContain("features/payment.md");
    expect(frame).toContain("Failed");
  });

  it("renders queued group with dot and 'Queued'", () => {
    const group: GroupStatus = {
      topicId: "notification-feature",
      outputPath: "features/notification.md",
      label: "NotificationService",
      status: "queued",
    };
    const { lastFrame } = render(<GroupRow group={group} />);
    const frame = lastFrame()!;

    expect(frame).toContain("\u00B7");
    expect(frame).toContain("features/notification.md");
    expect(frame).toContain("Queued");
  });
});

// ── GenerationDashboard ──────────────────────────────────────────────

describe("progress — GenerationDashboard", () => {
  it("renders all group rows", () => {
    const { lastFrame } = render(
      <GenerationDashboard
        groupStatuses={sampleGroupStatuses}
        completedSessions={2}
        totalPages={5}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("features/user.md");
    expect(frame).toContain("features/order.md");
    expect(frame).toContain("layers/services.md");
    expect(frame).toContain("features/notification.md");
    expect(frame).toContain("features/payment.md");
  });

  it("shows completed groups with checkmarks", () => {
    const { lastFrame } = render(
      <GenerationDashboard
        groupStatuses={sampleGroupStatuses}
        completedSessions={2}
        totalPages={5}
      />,
    );
    const frame = lastFrame()!;

    // Should have checkmarks for completed groups
    expect(frame).toContain("\u2713");
  });

  it("shows queued groups", () => {
    const { lastFrame } = render(
      <GenerationDashboard
        groupStatuses={sampleGroupStatuses}
        completedSessions={2}
        totalPages={5}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Queued");
  });

  it("shows failed groups with cross", () => {
    const { lastFrame } = render(
      <GenerationDashboard
        groupStatuses={sampleGroupStatuses}
        completedSessions={2}
        totalPages={5}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("\u2717");
    expect(frame).toContain("Failed");
  });

  it("renders empty group list gracefully", () => {
    const { lastFrame } = render(
      <GenerationDashboard
        groupStatuses={[]}
        completedSessions={0}
        totalPages={0}
      />,
    );
    const frame = lastFrame()!;

    // Should render without errors
    expect(frame).toBeDefined();
  });
});

// ── Summary ──────────────────────────────────────────────────────────

describe("progress — Summary", () => {
  it("renders success message when no failures", () => {
    const { lastFrame } = render(
      <Summary
        totalPages={14}
        failedSessions={0}
        startedAt={1000000}
        completedAt={1154000}
        warnings={[]}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("\u2713");
    expect(frame).toContain("Documentation generated");
    expect(frame).toContain("14 pages");
  });

  it("renders warning message when some failures", () => {
    const { lastFrame } = render(
      <Summary
        totalPages={14}
        failedSessions={2}
        startedAt={1000000}
        completedAt={1154000}
        warnings={["auth-middleware group failed"]}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("\u26A0");
    expect(frame).toContain("12/14 pages");
  });

  it("renders elapsed time correctly", () => {
    const { lastFrame } = render(
      <Summary
        totalPages={14}
        failedSessions={0}
        startedAt={1000000}
        completedAt={1154000}
        warnings={[]}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("2m 34s");
  });

  it("renders '...' when completedAt is undefined", () => {
    const { lastFrame } = render(
      <Summary
        totalPages={14}
        failedSessions={0}
        startedAt={1000000}
        completedAt={undefined}
        warnings={[]}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("...");
  });

  it("renders warnings list", () => {
    const { lastFrame } = render(
      <Summary
        totalPages={14}
        failedSessions={1}
        startedAt={1000000}
        completedAt={1060000}
        warnings={[
          "auth-middleware group failed",
          "payment group retried",
        ]}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("auth-middleware group failed");
    expect(frame).toContain("payment group retried");
  });

  it("renders no warnings section when list is empty", () => {
    const { lastFrame } = render(
      <Summary
        totalPages={14}
        failedSessions={0}
        startedAt={1000000}
        completedAt={1060000}
        warnings={[]}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).not.toContain("Warnings:");
  });
});

// ── formatElapsed ────────────────────────────────────────────────────

describe("progress — formatElapsed", () => {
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

// ── App ──────────────────────────────────────────────────────────────

describe("progress — App", () => {
  it("renders the header with model label", () => {
    const state = createProgressState({
      modelLabel: "anthropic/claude-sonnet-4",
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("hemline v1.0.0");
    expect(frame).toContain("anthropic/claude-sonnet-4");
  });

  it("renders all pipeline phase rows", () => {
    const state = createProgressState({ phase: "discovery" });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("[discovery]");
    expect(frame).toContain("[grouping]");
    expect(frame).toContain("[planning]");
    expect(frame).toContain("[generation]");
    expect(frame).toContain("[dedup]");
    expect(frame).toContain("[indexing]");
  });

  it("shows discovery phase as active during discovery", () => {
    const state = createProgressState({ phase: "discovery" });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    // discovery should be active, others pending
    expect(frame).toContain("[discovery]");
    // grouping and later phases should show "Pending" status
    // (we can't easily test for spinner vs pending in text output,
    //  but we can verify the labels are present)
    expect(frame).toContain("[grouping]");
  });

  it("shows previous phases as done when in later phase", () => {
    const state = createProgressState({
      phase: "generation",
      totalFiles: 47,
      binaryFilesSkipped: 3,
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
      totalPages: 14,
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    // Earlier phases should show checkmarks
    expect(frame).toContain("Found 47 files (3 binary skipped)");
    expect(frame).toContain("12 groups (8 feature, 4 layer)");
    expect(frame).toContain("14 documentation pages planned");
    expect(frame).toContain("0/14 complete");
  });

  it("renders generation dashboard during generation phase", () => {
    const state = createProgressState({
      phase: "generation",
      totalPages: 5,
      completedSessions: 2,
      groupStatuses: sampleGroupStatuses,
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("features/user.md");
    expect(frame).toContain("features/order.md");
    expect(frame).toContain("layers/services.md");
  });

  it("does not render generation dashboard in discovery phase", () => {
    const state = createProgressState({ phase: "discovery" });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).not.toContain("Generating...");
    expect(frame).not.toContain("Queued");
  });

  it("renders summary when phase is complete", () => {
    const state = createProgressState({
      phase: "complete",
      totalPages: 14,
      completedSessions: 14,
      failedSessions: 0,
      startedAt: 1000000,
      completedAt: 1154000,
      warnings: [],
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Documentation generated");
    expect(frame).toContain("14 pages");
    expect(frame).toContain("2m 34s");
  });

  it("renders summary when phase is error", () => {
    const state = createProgressState({
      phase: "error",
      totalPages: 14,
      completedSessions: 10,
      failedSessions: 4,
      startedAt: 1000000,
      completedAt: 1060000,
      warnings: ["some groups failed"],
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("10/14 pages");
    expect(frame).toContain("some groups failed");
  });

  it("calls onStateRef with a setter function", () => {
    const state = createProgressState();
    const onStateRef = vi.fn();
    render(<App initialState={state} onStateRef={onStateRef} />);

    expect(onStateRef).toHaveBeenCalledTimes(1);
    expect(typeof onStateRef.mock.calls[0]![0]).toBe("function");
  });

  it("updates state when setter is called", async () => {
    const state = createProgressState({
      phase: "discovery",
      totalFiles: 0,
    });
    let setter: ((partial: Partial<ProgressState>) => void) | undefined;
    const onStateRef = vi.fn((s: (partial: Partial<ProgressState>) => void) => {
      setter = s;
    });

    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );

    // Initially shows 0 files
    expect(lastFrame()!).toContain("Found 0 files");

    // Update state
    setter!({ totalFiles: 47, binaryFilesSkipped: 3 });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(lastFrame()!).toContain("Found 47 files (3 binary skipped)");
  });

  it("updates phase from discovery to grouping", async () => {
    const state = createProgressState({ phase: "discovery" });
    let setter: ((partial: Partial<ProgressState>) => void) | undefined;
    const onStateRef = vi.fn((s: (partial: Partial<ProgressState>) => void) => {
      setter = s;
    });

    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );

    setter!({
      phase: "grouping",
      totalFiles: 47,
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    const frame = lastFrame()!;
    expect(frame).toContain("12 groups (8 feature, 4 layer)");
  });

  it("shows dedup result when available", () => {
    const state = createProgressState({
      phase: "complete",
      dedupResult: { duplicatesFound: 5 },
      totalPages: 14,
      completedSessions: 14,
      startedAt: 1000000,
      completedAt: 1060000,
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("5 duplicate concepts consolidated");
  });

  it("shows index files when available", () => {
    const state = createProgressState({
      phase: "complete",
      indexFiles: ["index.md", "architecture.md", "topic-index.md"],
      totalPages: 14,
      completedSessions: 14,
      startedAt: 1000000,
      completedAt: 1060000,
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("index.md, architecture.md, topic-index.md");
  });
});

// ══════════════════════════════════════════════════════════════════════
// Concurrent Display & Active Counter Tests (T031)
// ══════════════════════════════════════════════════════════════════════

describe("progress — concurrent display (T031)", () => {
  it("renders multiple simultaneous spinners for concurrent groups", () => {
    const statuses: GroupStatus[] = [
      { topicId: "a", outputPath: "features/a.md", label: "A", status: "completed" },
      { topicId: "b", outputPath: "features/b.md", label: "B", status: "generating" },
      { topicId: "c", outputPath: "features/c.md", label: "C", status: "generating" },
      { topicId: "d", outputPath: "features/d.md", label: "D", status: "generating" },
      { topicId: "e", outputPath: "features/e.md", label: "E", status: "queued" },
    ];
    const { lastFrame } = render(
      <GenerationDashboard
        groupStatuses={statuses}
        completedSessions={1}
        totalPages={5}
      />,
    );
    const frame = lastFrame()!;

    // All three generating groups should show "Generating..."
    const generatingCount = (frame.match(/Generating\.\.\./g) || []).length;
    expect(generatingCount).toBe(3);
  });

  it("renders mixed statuses (completed, generating, queued, failed) simultaneously", () => {
    const statuses: GroupStatus[] = [
      { topicId: "a", outputPath: "features/a.md", label: "A docs", status: "completed" },
      { topicId: "b", outputPath: "features/b.md", label: "B docs", status: "generating" },
      { topicId: "c", outputPath: "features/c.md", label: "C docs", status: "failed" },
      { topicId: "d", outputPath: "features/d.md", label: "D docs", status: "queued" },
      { topicId: "e", outputPath: "features/e.md", label: "E docs", status: "generating" },
    ];
    const { lastFrame } = render(
      <GenerationDashboard
        groupStatuses={statuses}
        completedSessions={1}
        totalPages={5}
      />,
    );
    const frame = lastFrame()!;

    // Checkmark for completed
    expect(frame).toContain("\u2713");
    expect(frame).toContain("A docs");
    // Spinner text for generating
    expect(frame).toContain("Generating...");
    // Cross for failed
    expect(frame).toContain("\u2717");
    expect(frame).toContain("Failed");
    // Dot for queued
    expect(frame).toContain("Queued");
  });

  it("shows all groups as generating when all are active", () => {
    const statuses: GroupStatus[] = [
      { topicId: "a", outputPath: "a.md", label: "A", status: "generating" },
      { topicId: "b", outputPath: "b.md", label: "B", status: "generating" },
      { topicId: "c", outputPath: "c.md", label: "C", status: "generating" },
    ];
    const { lastFrame } = render(
      <GenerationDashboard
        groupStatuses={statuses}
        completedSessions={0}
        totalPages={3}
      />,
    );
    const frame = lastFrame()!;

    const generatingCount = (frame.match(/Generating\.\.\./g) || []).length;
    expect(generatingCount).toBe(3);
  });
});

describe("progress — active session counter in App (T031)", () => {
  it("shows active count in generation phase description when groups are generating", () => {
    const state = createProgressState({
      phase: "generation",
      totalPages: 14,
      completedSessions: 7,
      groupStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "completed" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "completed" },
        { topicId: "d", outputPath: "d.md", label: "D", status: "completed" },
        { topicId: "e", outputPath: "e.md", label: "E", status: "completed" },
        { topicId: "f", outputPath: "f.md", label: "F", status: "completed" },
        { topicId: "g", outputPath: "g.md", label: "G", status: "completed" },
        { topicId: "h", outputPath: "h.md", label: "H", status: "generating" },
        { topicId: "i", outputPath: "i.md", label: "I", status: "generating" },
        { topicId: "j", outputPath: "j.md", label: "J", status: "generating" },
        { topicId: "k", outputPath: "k.md", label: "K", status: "queued" },
        { topicId: "l", outputPath: "l.md", label: "L", status: "queued" },
        { topicId: "m", outputPath: "m.md", label: "M", status: "queued" },
        { topicId: "n", outputPath: "n.md", label: "N", status: "queued" },
      ],
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("7/14 complete (3 active)");
  });

  it("does not show active count when no groups are generating", () => {
    const state = createProgressState({
      phase: "generation",
      totalPages: 3,
      completedSessions: 3,
      groupStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "completed" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "completed" },
      ],
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("3/3 complete");
    expect(frame).not.toContain("active");
  });

  it("shows active count of 1 when single group is generating", () => {
    const state = createProgressState({
      phase: "generation",
      totalPages: 5,
      completedSessions: 2,
      groupStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "completed" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "generating" },
        { topicId: "d", outputPath: "d.md", label: "D", status: "queued" },
        { topicId: "e", outputPath: "e.md", label: "E", status: "queued" },
      ],
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("2/5 complete (1 active)");
  });

  it("updates active count dynamically when state changes", async () => {
    const state = createProgressState({
      phase: "generation",
      totalPages: 3,
      completedSessions: 0,
      groupStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "queued" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "queued" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "queued" },
      ],
    });
    let setter: ((partial: Partial<ProgressState>) => void) | undefined;
    const onStateRef = vi.fn((s: (partial: Partial<ProgressState>) => void) => {
      setter = s;
    });

    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );

    // Initially no active groups
    expect(lastFrame()!).toContain("0/3 complete");
    expect(lastFrame()!).not.toContain("active");

    // Simulate 2 groups starting concurrently
    setter!({
      groupStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "generating" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "generating" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "queued" },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(lastFrame()!).toContain("0/3 complete (2 active)");

    // Simulate one completing, another starting
    setter!({
      completedSessions: 1,
      groupStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "generating" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "generating" },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(lastFrame()!).toContain("1/3 complete (2 active)");
  });

  it("shows active count with failed groups coexisting", () => {
    const state = createProgressState({
      phase: "generation",
      totalPages: 5,
      completedSessions: 1,
      failedSessions: 1,
      groupStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "failed" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "generating" },
        { topicId: "d", outputPath: "d.md", label: "D", status: "generating" },
        { topicId: "e", outputPath: "e.md", label: "E", status: "queued" },
      ],
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("1/5 complete (2 active)");
  });
});

// ── Dashboard type exports ───────────────────────────────────────────

describe("progress — dashboard type exports", () => {
  it("exports HeaderProps interface", () => {
    const props: HeaderProps = { modelLabel: "test" };
    expect(props.modelLabel).toBe("test");
  });

  it("exports PhaseRowProps interface", () => {
    const props: PhaseRowProps = {
      label: "discovery",
      description: "test",
      status: "done",
    };
    expect(props.label).toBe("discovery");
    expect(props.status).toBe("done");
  });

  it("exports GroupRowProps interface", () => {
    const props: GroupRowProps = {
      group: {
        topicId: "test",
        outputPath: "test.md",
        label: "Test",
        status: "queued",
      },
    };
    expect(props.group.topicId).toBe("test");
  });

  it("exports GenerationDashboardProps interface", () => {
    const props: GenerationDashboardProps = {
      groupStatuses: [],
      completedSessions: 0,
      totalPages: 0,
    };
    expect(props.groupStatuses).toEqual([]);
  });

  it("exports SummaryProps interface", () => {
    const props: SummaryProps = {
      totalPages: 14,
      failedSessions: 0,
      startedAt: 0,
      completedAt: 1000,
      warnings: [],
    };
    expect(props.totalPages).toBe(14);
  });

  it("exports AppProps interface", () => {
    const props: AppProps = {
      initialState: createProgressState(),
      onStateRef: vi.fn(),
    };
    expect(props.initialState.phase).toBe("discovery");
  });

  it("exports DashboardHandle interface", () => {
    const handle: DashboardHandle = {
      updateState: vi.fn(),
      waitUntilExit: vi.fn().mockResolvedValue(undefined),
    };
    expect(typeof handle.updateState).toBe("function");
    expect(typeof handle.waitUntilExit).toBe("function");
  });
});

// ══════════════════════════════════════════════════════════════════════
// LogDashboard Tests (T049)
// ══════════════════════════════════════════════════════════════════════

describe("progress — LogDashboard (T049)", () => {
  it("logs discovery phase transition with file count", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "discovery", totalFiles: 0 }),
      log,
    );

    dashboard.updateState({
      phase: "grouping",
      totalFiles: 47,
      binaryFilesSkipped: 3,
    });

    expect(log).toHaveBeenCalledWith(
      "[discovery] Found 47 files (3 binary skipped)",
    );
  });

  it("logs discovery without binary count when zero", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "discovery", totalFiles: 0 }),
      log,
    );

    dashboard.updateState({
      phase: "grouping",
      totalFiles: 30,
      binaryFilesSkipped: 0,
    });

    expect(log).toHaveBeenCalledWith("[discovery] Found 30 files");
  });

  it("logs grouping phase transition with group counts", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "grouping" }),
      log,
    );

    dashboard.updateState({
      phase: "planning",
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
    });

    expect(log).toHaveBeenCalledWith(
      "[grouping] 12 groups (8 feature, 4 layer)",
    );
  });

  it("logs planning phase transition with page count", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "planning" }),
      log,
    );

    dashboard.updateState({ phase: "generation", totalPages: 14 });

    expect(log).toHaveBeenCalledWith(
      "[planning] 14 documentation pages planned",
    );
  });

  it("logs dedup phase transition with duplicate count", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "dedup" }),
      log,
    );

    dashboard.updateState({
      phase: "indexing",
      dedupResult: { duplicatesFound: 5 },
    });

    expect(log).toHaveBeenCalledWith(
      "[dedup] 5 duplicate concepts consolidated",
    );
  });

  it("logs indexing phase transition with generated files", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "indexing" }),
      log,
    );

    dashboard.updateState({
      phase: "complete",
      indexFiles: ["index.md", "architecture.md", "topic-index.md"],
      completedAt: 1154000,
      totalPages: 14,
    });

    expect(log).toHaveBeenCalledWith(
      "[indexing] Generated index.md, architecture.md, topic-index.md",
    );
  });

  it("logs Done message on complete phase", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "indexing",
        totalPages: 14,
        startedAt: 1000000,
      }),
      log,
    );

    dashboard.updateState({
      phase: "complete",
      completedAt: 1154000,
      indexFiles: ["index.md"],
    });

    expect(log).toHaveBeenCalledWith("Done: 14 pages generated in 2m 34s");
  });

  it("logs Done message on error phase", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "generation",
        totalPages: 14,
        failedSessions: 2,
        startedAt: 1000000,
      }),
      log,
    );

    dashboard.updateState({
      phase: "error",
      completedAt: 1060000,
    });

    expect(log).toHaveBeenCalledWith("Done: 12 pages generated in 1m 0s");
  });

  it("logs generation group start", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "generation", totalPages: 3 }),
      log,
    );

    dashboard.updateState({
      groupStatuses: [
        {
          topicId: "user-feature",
          outputPath: "features/user.md",
          label: "UserController",
          status: "generating",
        },
      ],
    });

    expect(log).toHaveBeenCalledWith(
      "[generation] Starting features/user.md...",
    );
  });

  it("logs generation group completion", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "generation",
        totalPages: 3,
        groupStatuses: [
          {
            topicId: "user-feature",
            outputPath: "features/user.md",
            label: "UserController",
            status: "generating",
          },
        ],
      }),
      log,
    );
    // Mark as started first
    dashboard.updateState({
      groupStatuses: [
        {
          topicId: "user-feature",
          outputPath: "features/user.md",
          label: "UserController",
          status: "generating",
        },
      ],
    });
    log.mockClear();

    dashboard.updateState({
      groupStatuses: [
        {
          topicId: "user-feature",
          outputPath: "features/user.md",
          label: "UserController",
          status: "completed",
        },
      ],
    });

    expect(log).toHaveBeenCalledWith(
      "[generation] Completed features/user.md",
    );
  });

  it("logs generation group failure with label", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "generation",
        totalPages: 3,
        groupStatuses: [
          {
            topicId: "payment-feature",
            outputPath: "features/payment.md",
            label: "API rate limit exceeded",
            status: "generating",
          },
        ],
      }),
      log,
    );
    // Mark as started
    dashboard.updateState({
      groupStatuses: [
        {
          topicId: "payment-feature",
          outputPath: "features/payment.md",
          label: "API rate limit exceeded",
          status: "generating",
        },
      ],
    });
    log.mockClear();

    dashboard.updateState({
      groupStatuses: [
        {
          topicId: "payment-feature",
          outputPath: "features/payment.md",
          label: "API rate limit exceeded",
          status: "failed",
        },
      ],
    });

    expect(log).toHaveBeenCalledWith(
      "[generation] Failed features/payment.md: API rate limit exceeded",
    );
  });

  it("does not log the same group start twice", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "generation", totalPages: 1 }),
      log,
    );

    const statuses: GroupStatus[] = [
      {
        topicId: "a",
        outputPath: "a.md",
        label: "A",
        status: "generating",
      },
    ];

    dashboard.updateState({ groupStatuses: statuses });
    dashboard.updateState({ groupStatuses: statuses });

    const startLogs = log.mock.calls.filter(
      (c) => c[0] === "[generation] Starting a.md...",
    );
    expect(startLogs).toHaveLength(1);
  });

  it("does not log the same group completion twice", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "generation", totalPages: 1 }),
      log,
    );

    const statuses: GroupStatus[] = [
      {
        topicId: "a",
        outputPath: "a.md",
        label: "A",
        status: "completed",
      },
    ];

    dashboard.updateState({ groupStatuses: statuses });
    dashboard.updateState({ groupStatuses: statuses });

    const completeLogs = log.mock.calls.filter(
      (c) => c[0] === "[generation] Completed a.md",
    );
    expect(completeLogs).toHaveLength(1);
  });

  it("waitUntilExit resolves immediately", async () => {
    const dashboard = new LogDashboard(createProgressState());
    const result = await dashboard.waitUntilExit();
    expect(result).toBeUndefined();
  });

  it("does not emit logs when phase doesn't change", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "discovery" }),
      log,
    );

    dashboard.updateState({ totalFiles: 10 });

    expect(log).not.toHaveBeenCalled();
  });

  it("handles full pipeline lifecycle", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "discovery",
        startedAt: 1000000,
      }),
      log,
    );

    // discovery → grouping
    dashboard.updateState({
      phase: "grouping",
      totalFiles: 47,
      binaryFilesSkipped: 3,
    });
    // grouping → planning
    dashboard.updateState({
      phase: "planning",
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
    });
    // planning → generation
    dashboard.updateState({ phase: "generation", totalPages: 14 });
    // group starts
    dashboard.updateState({
      groupStatuses: [
        { topicId: "a", outputPath: "features/a.md", label: "A", status: "generating" },
      ],
    });
    // group completes
    dashboard.updateState({
      groupStatuses: [
        { topicId: "a", outputPath: "features/a.md", label: "A", status: "completed" },
      ],
      completedSessions: 1,
    });
    // generation → dedup
    dashboard.updateState({ phase: "dedup" });
    // dedup → indexing
    dashboard.updateState({
      phase: "indexing",
      dedupResult: { duplicatesFound: 2 },
    });
    // indexing → complete
    dashboard.updateState({
      phase: "complete",
      indexFiles: ["index.md", "architecture.md", "topic-index.md"],
      completedAt: 1154000,
    });

    expect(log.mock.calls.map((c) => c[0])).toEqual([
      "[discovery] Found 47 files (3 binary skipped)",
      "[grouping] 12 groups (8 feature, 4 layer)",
      "[planning] 14 documentation pages planned",
      "[generation] Starting features/a.md...",
      "[generation] Completed features/a.md",
      "[dedup] 2 duplicate concepts consolidated",
      "[indexing] Generated index.md, architecture.md, topic-index.md",
      "Done: 14 pages generated in 2m 34s",
    ]);
  });

  it("handles multiple groups changing status in single update", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "generation", totalPages: 3 }),
      log,
    );

    dashboard.updateState({
      groupStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "generating" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "generating" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "completed" },
      ],
    });

    expect(log).toHaveBeenCalledWith("[generation] Starting a.md...");
    expect(log).toHaveBeenCalledWith("[generation] Starting b.md...");
    expect(log).toHaveBeenCalledWith("[generation] Completed c.md");
    expect(log).toHaveBeenCalledTimes(3);
  });

  it("returns same interface shape as Ink dashboard", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(createProgressState(), log);
    expect(typeof dashboard.updateState).toBe("function");
    expect(typeof dashboard.waitUntilExit).toBe("function");
  });

  it("defaults to console.log when no logger provided", () => {
    const dashboard = new LogDashboard(createProgressState());
    // Just verify construction doesn't throw
    expect(dashboard).toBeDefined();
  });

  it("logs Done with '...' when completedAt is undefined on error", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "generation",
        totalPages: 5,
        failedSessions: 0,
        startedAt: 1000000,
      }),
      log,
    );

    dashboard.updateState({ phase: "error" });

    expect(log).toHaveBeenCalledWith("Done: 5 pages generated in ...");
  });

  // ── Verbose mode tests ──────────────────────────────────────────────

  it("suppresses phase transition logs when verbose is true", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "discovery", totalFiles: 0 }),
      log,
      true, // verbose
    );

    dashboard.updateState({
      phase: "grouping",
      totalFiles: 47,
      binaryFilesSkipped: 3,
    });

    dashboard.updateState({
      phase: "planning",
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
    });

    dashboard.updateState({
      phase: "generation",
      totalPages: 12,
    });

    // No phase transition logs should have been emitted
    expect(log).not.toHaveBeenCalled();
  });

  it("still emits terminal summary when verbose is true", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "generation",
        totalPages: 5,
        failedSessions: 0,
        startedAt: 1000000,
      }),
      log,
      true, // verbose
    );

    dashboard.updateState({
      phase: "complete",
      completedAt: 1060000,
    });

    expect(log).toHaveBeenCalledWith("Done: 5 pages generated in 1m 0s");
  });

  it("still emits group status changes when verbose is true", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "generation", totalPages: 1 }),
      log,
      true, // verbose
    );

    dashboard.updateState({
      groupStatuses: [
        { topicId: "user", outputPath: "features/user.md", label: "User", status: "generating" },
      ],
    });

    expect(log).toHaveBeenCalledWith("[generation] Starting features/user.md...");

    dashboard.updateState({
      groupStatuses: [
        { topicId: "user", outputPath: "features/user.md", label: "User", status: "completed" },
      ],
    });

    expect(log).toHaveBeenCalledWith("[generation] Completed features/user.md");
  });
});
