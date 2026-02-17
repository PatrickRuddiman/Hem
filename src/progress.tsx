/**
 * Ink React components for terminal UI — auth prompts, dashboard, phase display.
 * Implements the interactive authentication prompt components for US3.
 *
 * Components:
 *   - AuthPrompt      — First-run 4-option select menu
 *   - ApiKeyInput     — Provider select + API key text entry
 *   - FreeModelPicker — Free model list with data security annotations
 *
 * Reference: plan.md lines 310-351 (Terminal UI Architecture),
 *            contracts/cli-interface.md lines 93-127.
 */

import React, { useState } from "react";
import { Box, Text, useInput } from "ink";
import type { FreeModelInfo } from "./types.js";

// ── AuthPrompt ─────────────────────────────────────────────────────────

/** Possible choices from the first-run auth prompt. */
export type AuthChoice = "oauth" | "api-key" | "free" | "exit";

/** Props for the AuthPrompt component. */
export interface AuthPromptProps {
  /** Callback invoked when the user selects an option. */
  onSelect: (choice: AuthChoice) => void;
}

/**
 * Menu option definition for the auth prompt.
 * @internal
 */
interface AuthOption {
  /** Internal choice value. */
  value: AuthChoice;
  /** Display label shown to the user. */
  label: string;
  /** Description shown below the label. */
  description: string;
}

/** The four auth options shown on first run. */
const AUTH_OPTIONS: AuthOption[] = [
  {
    value: "oauth",
    label: "Log in with a provider (recommended)",
    description:
      "Opens your browser to authenticate with Claude, GitHub Copilot, OpenAI, etc.",
  },
  {
    value: "api-key",
    label: "Enter an API key",
    description: "Manually paste an API key for any supported provider.",
  },
  {
    value: "free",
    label: "Use free models",
    description:
      "Try free models from OpenCode Zen. No account required to start.",
  },
  {
    value: "exit",
    label: "Exit",
    description: "Set up later and come back.",
  },
];

/**
 * First-run authentication prompt.
 *
 * Renders a 4-option interactive select menu using arrow keys + Enter.
 * Visual format matches `contracts/cli-interface.md` lines 93-111.
 *
 * Reference: plan.md lines 349, FR-018.
 */
export function AuthPrompt({ onSelect }: AuthPromptProps): React.ReactElement {
  const [selectedIndex, setSelectedIndex] = useState(0);

  useInput((input, key) => {
    if (key.upArrow) {
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : prev));
    } else if (key.downArrow) {
      setSelectedIndex((prev) =>
        prev < AUTH_OPTIONS.length - 1 ? prev + 1 : prev,
      );
    } else if (key.return) {
      onSelect(AUTH_OPTIONS[selectedIndex]!.value);
    }
  });

  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Text>
          {"  "}No LLM provider configured. Choose how to get started:
        </Text>
      </Box>

      {AUTH_OPTIONS.map((option, index) => {
        const isSelected = index === selectedIndex;
        const pointer = isSelected ? "\u276F" : " ";

        return (
          <Box key={option.value} flexDirection="column" marginLeft={2}>
            <Text>
              <Text color={isSelected ? "cyan" : undefined} bold={isSelected}>
                {pointer} {option.label}
              </Text>
            </Text>
            <Text>
              <Text dimColor>
                {"      "}
                {option.description}
              </Text>
            </Text>
            {index < AUTH_OPTIONS.length - 1 && <Text>{""}</Text>}
          </Box>
        );
      })}
    </Box>
  );
}

// ── ApiKeyInput ────────────────────────────────────────────────────────

/** Props for the ApiKeyInput component. */
export interface ApiKeyInputProps {
  /** List of provider IDs the user can choose from. */
  providers: string[];
  /** Callback invoked when the user submits a provider + key. */
  onSubmit: (providerId: string, key: string) => void;
}

/** Internal phase of the ApiKeyInput flow. */
type ApiKeyPhase = "select-provider" | "enter-key";

/**
 * API key entry component.
 *
 * Two-step flow:
 * 1. Select a provider from a list using arrow keys + Enter.
 * 2. Type/paste the API key and press Enter to submit.
 *
 * Reference: plan.md line 351.
 */
export function ApiKeyInput({
  providers,
  onSubmit,
}: ApiKeyInputProps): React.ReactElement {
  const [phase, setPhase] = useState<ApiKeyPhase>("select-provider");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [selectedProvider, setSelectedProvider] = useState("");
  const [keyBuffer, setKeyBuffer] = useState("");

  useInput((input, key) => {
    if (phase === "select-provider") {
      if (key.upArrow) {
        setSelectedIndex((prev) => (prev > 0 ? prev - 1 : prev));
      } else if (key.downArrow) {
        setSelectedIndex((prev) =>
          prev < providers.length - 1 ? prev + 1 : prev,
        );
      } else if (key.return && providers.length > 0) {
        setSelectedProvider(providers[selectedIndex]!);
        setPhase("enter-key");
      }
    } else if (phase === "enter-key") {
      if (key.return) {
        if (keyBuffer.length > 0) {
          onSubmit(selectedProvider, keyBuffer);
        }
      } else if (key.backspace || key.delete) {
        setKeyBuffer((prev) => prev.slice(0, -1));
      } else if (!key.ctrl && !key.meta && input && !key.tab && !key.escape) {
        setKeyBuffer((prev) => prev + input);
      }
    }
  });

  if (phase === "select-provider") {
    return (
      <Box flexDirection="column">
        <Box marginBottom={1}>
          <Text>{"  "}Select a provider:</Text>
        </Box>

        {providers.map((provider, index) => {
          const isSelected = index === selectedIndex;
          const pointer = isSelected ? "\u276F" : " ";

          return (
            <Box key={provider} marginLeft={2}>
              <Text
                color={isSelected ? "cyan" : undefined}
                bold={isSelected}
              >
                {pointer} {provider}
              </Text>
            </Box>
          );
        })}
      </Box>
    );
  }

  // Phase: enter-key
  const maskedKey =
    keyBuffer.length > 0
      ? keyBuffer.slice(0, 4) + "\u2022".repeat(Math.max(0, keyBuffer.length - 4))
      : "";

  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Text>
          {"  "}Enter API key for{" "}
          <Text bold color="cyan">
            {selectedProvider}
          </Text>
          :
        </Text>
      </Box>
      <Box marginLeft={2}>
        <Text>
          {"  \u276F "}{maskedKey}
          <Text dimColor>{"_"}</Text>
        </Text>
      </Box>
      <Box marginTop={1} marginLeft={2}>
        <Text dimColor>{"  "}Press Enter to submit</Text>
      </Box>
    </Box>
  );
}

// ── OAuthProviderSelect ────────────────────────────────────────────────

/** A provider available for OAuth authentication. */
export interface OAuthProviderOption {
  /** Provider identifier (e.g., `"anthropic"`, `"openai"`). */
  id: string;
  /** Display name (e.g., `"Anthropic"`, `"OpenAI"`). */
  name: string;
}

/** Props for the OAuthProviderSelect component. */
export interface OAuthProviderSelectProps {
  /** List of providers available for OAuth login. */
  providers: OAuthProviderOption[];
  /** Callback invoked when the user selects a provider. */
  onSelect: (provider: OAuthProviderOption) => void;
}

/**
 * OAuth provider selection component.
 *
 * Renders a list of available OAuth providers using arrow keys + Enter.
 * Used by `handleOAuthFlow()` to let the user pick which provider to
 * authenticate with before initiating the browser-based OAuth flow.
 *
 * Reference: plan.md line 176, FR-018.
 */
export function OAuthProviderSelect({
  providers,
  onSelect,
}: OAuthProviderSelectProps): React.ReactElement {
  const [selectedIndex, setSelectedIndex] = useState(0);

  useInput((input, key) => {
    if (key.upArrow) {
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : prev));
    } else if (key.downArrow) {
      setSelectedIndex((prev) =>
        prev < providers.length - 1 ? prev + 1 : prev,
      );
    } else if (key.return && providers.length > 0) {
      onSelect(providers[selectedIndex]!);
    }
  });

  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Text>{"  "}Select a provider to log in with:</Text>
      </Box>

      {providers.map((provider, index) => {
        const isSelected = index === selectedIndex;
        const pointer = isSelected ? "\u276F" : " ";

        return (
          <Box key={provider.id} marginLeft={2}>
            <Text
              color={isSelected ? "cyan" : undefined}
              bold={isSelected}
            >
              {pointer} {provider.name}
            </Text>
          </Box>
        );
      })}

      <Box marginTop={1} marginLeft={2}>
        <Text dimColor>
          {"  "}This will open your browser to complete authentication.
        </Text>
      </Box>
    </Box>
  );
}

// ── OAuthWaiting ──────────────────────────────────────────────────────

/** Props for the OAuthWaiting component. */
export interface OAuthWaitingProps {
  /** The provider the user is authenticating with. */
  providerName: string;
  /** The URL the user should visit to complete authentication. */
  url: string;
}

/**
 * OAuth waiting indicator component.
 *
 * Displays a message that the user's browser has been opened (or should
 * be opened) for OAuth authentication, and that the tool is waiting for
 * the flow to complete.
 *
 * Reference: plan.md line 176.
 */
export function OAuthWaiting({
  providerName,
  url,
}: OAuthWaitingProps): React.ReactElement {
  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Text>
          {"  "}Opening browser to authenticate with{" "}
          <Text bold color="cyan">
            {providerName}
          </Text>
          ...
        </Text>
      </Box>
      <Box marginLeft={2}>
        <Text dimColor>{"  "}If your browser doesn't open, visit:</Text>
      </Box>
      <Box marginLeft={2}>
        <Text color="blue">{"  "}{url}</Text>
      </Box>
      <Box marginTop={1} marginLeft={2}>
        <Text dimColor>{"  "}Waiting for authentication to complete...</Text>
      </Box>
    </Box>
  );
}

// ── FreeModelPicker ────────────────────────────────────────────────────

/** Props for the FreeModelPicker component. */
export interface FreeModelPickerProps {
  /** Available free models from the OpenCode Zen catalog. */
  models: FreeModelInfo[];
  /** Callback invoked when the user selects a model. */
  onSelect: (model: FreeModelInfo) => void;
}

/**
 * Format the data retention annotation for a model.
 * @internal
 */
function retentionAnnotation(model: FreeModelInfo): {
  text: string;
  color: string | undefined;
} {
  switch (model.dataRetention) {
    case "zero-retention":
      return { text: "Free \u00B7 Zero data retention \u2713", color: "green" };
    case "may-train":
      return {
        text: "Free \u00B7 Data may be used for training \u26A0",
        color: "yellow",
      };
    case "unknown":
    default:
      return { text: "Free \u00B7 Data retention unknown", color: undefined };
  }
}

/**
 * Free model selection component.
 *
 * Renders the list of `FreeModelInfo[]` with data security annotations:
 *   - Checkmark for zero-retention models
 *   - Warning icon for models that may train on user data
 *
 * Visual format matches `contracts/cli-interface.md` lines 113-128.
 *
 * Reference: plan.md line 350, FR-024, FR-025.
 */
export function FreeModelPicker({
  models,
  onSelect,
}: FreeModelPickerProps): React.ReactElement {
  const [selectedIndex, setSelectedIndex] = useState(0);

  useInput((input, key) => {
    if (key.upArrow) {
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : prev));
    } else if (key.downArrow) {
      setSelectedIndex((prev) =>
        prev < models.length - 1 ? prev + 1 : prev,
      );
    } else if (key.return && models.length > 0) {
      onSelect(models[selectedIndex]!);
    }
  });

  // Find the longest model name for alignment.
  const maxNameLen = models.reduce(
    (max, m) => Math.max(max, m.name.length),
    0,
  );

  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Text>{"  "}Available free models:</Text>
      </Box>

      {models.map((model, index) => {
        const isSelected = index === selectedIndex;
        const pointer = isSelected ? "\u276F" : " ";
        const annotation = retentionAnnotation(model);
        const padding = " ".repeat(Math.max(1, maxNameLen - model.name.length + 4));

        return (
          <Box key={model.id} marginLeft={2}>
            <Text>
              <Text color={isSelected ? "cyan" : undefined} bold={isSelected}>
                {pointer} {model.name}
              </Text>
              <Text>{padding}</Text>
              <Text color={annotation.color as any}>{annotation.text}</Text>
            </Text>
          </Box>
        );
      })}

      <Box marginTop={1} marginLeft={2}>
        <Text color="yellow">
          {"  "}{"\u26A0"} Models marked with {"\u26A0"} may use your code for
          model training
        </Text>
      </Box>
      <Box marginLeft={2}>
        <Text color="yellow">
          {"    "}during their free period. For proprietary code, choose a
        </Text>
      </Box>
      <Box marginLeft={2}>
        <Text color="yellow">
          {"    "}zero-retention model or log in with a paid provider.
        </Text>
      </Box>

      <Box marginTop={1} marginLeft={2}>
        <Text dimColor>
          {"  "}Note: Free model availability is fetched live and may change.
        </Text>
      </Box>
    </Box>
  );
}
