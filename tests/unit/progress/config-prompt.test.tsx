import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import { render, cleanup } from "ink-testing-library";
import {
  ConfigPrompt,
} from "../../../src/progress.js";
import type {
  ConfigOption,
  ConfigPromptProps,
} from "../../../src/progress.js";
import type { ModelSelection } from "../../../src/types.js";
import {
  ARROW_UP,
  ARROW_DOWN,
  ENTER,
  sampleConfigOptions,
} from "./_fixtures.js";

/*
 * Tests for src/progress.tsx — ConfigPrompt Component
 *
 * Verifies that:
 *   - ConfigPrompt renders all option labels
 *   - ConfigPrompt shows header and footer text
 *   - ConfigPrompt renders descriptions when provided
 *   - ConfigPrompt arrow-key navigation highlights the correct option
 *   - ConfigPrompt Enter key calls onSelect with the correct ModelSelection
 *   - ConfigPrompt does not navigate above first or below last option
 *   - ConfigPrompt handles empty option list gracefully
 *   - ConfigPrompt handles single-option list
 *   - ConfigPrompt type exports are importable
 */

afterEach(() => {
  cleanup();
});

// ── ConfigPrompt ──────────────────────────────────────────────────────

describe("progress — ConfigPrompt", () => {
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

  it("renders descriptions when provided", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Fast and capable model from Anthropic.");
    expect(frame).toContain("Latest model from OpenAI.");
  });

  it("renders the header text", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Select a provider and model for this project:");
  });

  it("renders the navigation hint", () => {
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

    expect(onSelect).toHaveBeenCalledWith(sampleConfigOptions[0]!.value);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("navigates down and selects second option", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 100));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(onSelect).toHaveBeenCalledWith(sampleConfigOptions[1]!.value);
  });

  it("navigates to last option and selects it", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(sampleConfigOptions[2]!.value);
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

    expect(onSelect).toHaveBeenCalledWith(sampleConfigOptions[0]!.value);
  });

  it("does not go below the last option on down-arrow at bottom", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN); // Should stay at last
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(sampleConfigOptions[2]!.value);
  });

  it("navigates down then up correctly", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_UP);
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(sampleConfigOptions[1]!.value);
  });

  it("does not call onSelect without pressing Enter", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={onSelect} />,
    );

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).not.toHaveBeenCalled();
  });

  it("handles empty option list gracefully", () => {
    const onSelect = vi.fn();
    const { lastFrame } = render(
      <ConfigPrompt options={[]} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Select a provider and model for this project:");
  });

  it("handles single option list", async () => {
    const onSelect = vi.fn();
    const singleOption = [sampleConfigOptions[0]!];
    const { stdin, lastFrame } = render(
      <ConfigPrompt options={singleOption} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Anthropic — claude-sonnet-4");
    expect(frame).toContain("\u276F Anthropic — claude-sonnet-4");

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(singleOption[0]!.value);
  });

  it("does not render description when not provided", () => {
    const onSelect = vi.fn();
    // The third option (Google) has no description
    const noDescOption: ConfigOption[] = [
      {
        value: { providerID: "google", modelID: "gemini-3-pro" },
        label: "Google — gemini-3-pro",
      },
    ];
    const { lastFrame } = render(
      <ConfigPrompt options={noDescOption} onSelect={onSelect} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Google — gemini-3-pro");
    // Should not have description text for this option
    expect(frame).not.toContain("Fast and capable");
    expect(frame).not.toContain("Latest model");
  });

  it("does not call onSelect on Enter with empty options", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <ConfigPrompt options={[]} onSelect={onSelect} />,
    );

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).not.toHaveBeenCalled();
  });

  // ── Disabled (uninstalled-backbone) options ─────────────────────────

  it("starts the cursor on the first non-disabled option", async () => {
    const onSelect = vi.fn();
    const opts: ConfigOption[] = [
      {
        value: { providerID: "opencode", modelID: "default" },
        label: "\u2717 OpenCode (opencode)",
        description: "not installed",
        disabled: true,
      },
      {
        value: { providerID: "github-copilot", modelID: "default" },
        label: "\u2713 GitHub Copilot (copilot)",
        description: "installed",
        disabled: false,
      },
    ];
    const { stdin } = render(<ConfigPrompt options={opts} onSelect={onSelect} />);

    // Press Enter immediately — should select the second (selectable) option,
    // not the first (disabled) one.
    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(opts[1]!.value);
  });

  it("skips disabled options during arrow-key navigation", async () => {
    const onSelect = vi.fn();
    const opts: ConfigOption[] = [
      {
        value: { providerID: "a", modelID: "x" },
        label: "Selectable A",
      },
      {
        value: { providerID: "b", modelID: "x" },
        label: "\u2717 Disabled B",
        disabled: true,
      },
      {
        value: { providerID: "c", modelID: "x" },
        label: "Selectable C",
      },
    ];
    const { stdin } = render(<ConfigPrompt options={opts} onSelect={onSelect} />);

    // Cursor starts at A. One ARROW_DOWN should land on C, skipping B.
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).toHaveBeenCalledWith(opts[2]!.value);
  });

  it("does not call onSelect when Enter is pressed and every option is disabled", async () => {
    const onSelect = vi.fn();
    const opts: ConfigOption[] = [
      {
        value: { providerID: "a", modelID: "x" },
        label: "\u2717 Disabled A",
        disabled: true,
      },
      {
        value: { providerID: "b", modelID: "x" },
        label: "\u2717 Disabled B",
        disabled: true,
      },
    ];
    const { stdin } = render(<ConfigPrompt options={opts} onSelect={onSelect} />);

    stdin.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onSelect).not.toHaveBeenCalled();
  });
});

// ── Viewport scrolling ────────────────────────────────────────────────

describe("progress — ConfigPrompt viewport scrolling", () => {
  it("shows down-scroll indicator when options exceed viewport", () => {
    const { lastFrame } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={vi.fn()} maxVisible={2} />,
    );
    const frame = lastFrame()!;
    expect(frame).toContain("↓ 1 more below");
    expect(frame).not.toContain("↑");
  });

  it("does not show scroll indicators when all options fit", () => {
    const { lastFrame } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={vi.fn()} maxVisible={5} />,
    );
    const frame = lastFrame()!;
    expect(frame).not.toContain("↑");
    expect(frame).not.toContain("↓");
  });

  it("shows only maxVisible options at a time", () => {
    const { lastFrame } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={vi.fn()} maxVisible={2} />,
    );
    const frame = lastFrame()!;
    expect(frame).toContain("Anthropic — claude-sonnet-4");
    expect(frame).toContain("OpenAI — gpt-5");
    expect(frame).not.toContain("Google — gemini-3-pro");
  });

  it("scrolls viewport down when navigating past last visible option", async () => {
    const { lastFrame, stdin } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={vi.fn()} maxVisible={2} />,
    );

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const frame = lastFrame()!;
    expect(frame).toContain("OpenAI — gpt-5");
    expect(frame).toContain("Google — gemini-3-pro");
    expect(frame).toContain("↑ 1 more above");
    expect(frame).not.toContain("↓");
  });

  it("scrolls viewport back up when selection goes above the viewport start", async () => {
    // down, down → viewport=1 (showing OpenAI, Google); up, up → viewport=0 (Anthropic, OpenAI)
    const { lastFrame, stdin } = render(
      <ConfigPrompt options={sampleConfigOptions} onSelect={vi.fn()} maxVisible={2} />,
    );

    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_DOWN);
    stdin.write(ARROW_UP);
    stdin.write(ARROW_UP);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const frame = lastFrame()!;
    expect(frame).toContain("Anthropic — claude-sonnet-4");
    expect(frame).toContain("OpenAI — gpt-5");
    expect(frame).not.toContain("↑");
    expect(frame).toContain("↓ 1 more below");
  });
});

// ── Type exports ───────────────────────────────────────────────────────

describe("progress — ConfigPrompt type exports", () => {
  it("exports ConfigOption interface", () => {
    const option: ConfigOption = {
      value: { providerID: "test", modelID: "test-model" },
      label: "Test — test-model",
      description: "A test option.",
    };
    expect(option.value.providerID).toBe("test");
    expect(option.value.modelID).toBe("test-model");
    expect(option.label).toBe("Test — test-model");
    expect(option.description).toBe("A test option.");
  });

  it("exports ConfigPromptProps interface", () => {
    const props: ConfigPromptProps = {
      options: [],
      onSelect: vi.fn(),
    };
    expect(props.options).toEqual([]);
    expect(props.onSelect).toBeDefined();
  });

  it("ConfigOption description is optional", () => {
    const option: ConfigOption = {
      value: { providerID: "test", modelID: "test-model" },
      label: "Test — test-model",
    };
    expect(option.description).toBeUndefined();
  });
});
