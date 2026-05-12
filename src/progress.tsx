/**
 * Ink React components for terminal UI — auth prompts, dashboard, phase display.
 *
 * Components:
 *   - AuthPrompt           — First-run 4-option select menu
 *   - ApiKeyInput          — Provider select + API key text entry
 *   - FreeModelPicker      — Free model list with data security annotations
 *   - ConfigPrompt         — Project config provider/model selection
 *   - App                  — Root dashboard component holding ProgressState
 *   - Header               — Version + model display
 *   - PhaseRow             — Single pipeline phase with status indicator
 *   - GenerationDashboard  — Multi-line group status during generation phase
 *   - GroupRow             — Single file group with spinner/status/label
 *   - Summary              — Final success/failure report with timing
 *
 * Reference: plan.md lines 310-351 (Terminal UI Architecture),
 *            contracts/cli-interface.md lines 93-127, 148-189.
 */

import React, { useState, useCallback, useRef } from "react";
import { render as inkRender, Box, Text, useInput, useStdout } from "ink";
import Spinner from "ink-spinner";
import type { FreeModelInfo, ModelSelection, ProgressState, GroupStatus } from "./types.js";
import { formatElapsed } from "./helpers/format.js";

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
      "Try free models from Opencode. No account required to start.",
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
 */
export function AuthPrompt({ onSelect }: AuthPromptProps): React.ReactElement {
  const [selectedIndex, setSelectedIndex] = useState(0);
  // Read through a ref inside useInput so a fast ENTER right after an
  // arrow-key press sees the new index, not the closure's stale snapshot.
  const selectedIndexRef = useRef(selectedIndex);
  selectedIndexRef.current = selectedIndex;

  useInput((input, key) => {
    if (key.upArrow) {
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : prev));
    } else if (key.downArrow) {
      setSelectedIndex((prev) =>
        prev < AUTH_OPTIONS.length - 1 ? prev + 1 : prev,
      );
    } else if (key.return) {
      onSelect(AUTH_OPTIONS[selectedIndexRef.current]!.value);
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
 */
export function ApiKeyInput({
  providers,
  onSubmit,
}: ApiKeyInputProps): React.ReactElement {
  const [phase, setPhase] = useState<ApiKeyPhase>("select-provider");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [selectedProvider, setSelectedProvider] = useState("");
  const [keyBuffer, setKeyBuffer] = useState("");
  const selectedIndexRef = useRef(selectedIndex);
  selectedIndexRef.current = selectedIndex;

  useInput((input, key) => {
    if (phase === "select-provider") {
      if (key.upArrow) {
        setSelectedIndex((prev) => (prev > 0 ? prev - 1 : prev));
      } else if (key.downArrow) {
        setSelectedIndex((prev) =>
          prev < providers.length - 1 ? prev + 1 : prev,
        );
      } else if (key.return && providers.length > 0) {
        setSelectedProvider(providers[selectedIndexRef.current]!);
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
 */
export function OAuthProviderSelect({
  providers,
  onSelect,
}: OAuthProviderSelectProps): React.ReactElement {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const selectedIndexRef = useRef(selectedIndex);
  selectedIndexRef.current = selectedIndex;

  useInput((input, key) => {
    if (key.upArrow) {
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : prev));
    } else if (key.downArrow) {
      setSelectedIndex((prev) =>
        prev < providers.length - 1 ? prev + 1 : prev,
      );
    } else if (key.return && providers.length > 0) {
      onSelect(providers[selectedIndexRef.current]!);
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
  /** Available free models from the Opencode catalog. */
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
 */
export function FreeModelPicker({
  models,
  onSelect,
}: FreeModelPickerProps): React.ReactElement {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const selectedIndexRef = useRef(selectedIndex);
  selectedIndexRef.current = selectedIndex;

  useInput((input, key) => {
    if (key.upArrow) {
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : prev));
    } else if (key.downArrow) {
      setSelectedIndex((prev) =>
        prev < models.length - 1 ? prev + 1 : prev,
      );
    } else if (key.return && models.length > 0) {
      onSelect(models[selectedIndexRef.current]!);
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

// ── ConfigPrompt ──────────────────────────────────────────────────────

/** A single option shown in the config prompt. */
export interface ConfigOption {
  /** The model selection this option represents. */
  value: ModelSelection;
  /** Display label (e.g., "Anthropic — claude-sonnet-4"). */
  label: string;
  /** Optional description shown below the label. */
  description?: string;
  /**
   * When true, the option is rendered in red (with a leading red marker
   * supplied by the label) and is **not selectable** — arrow-key
   * navigation skips over it and Enter does nothing while it is the
   * "logical" selection. Used for backbones whose CLI is not installed
   * so the user sees what's missing without being able to pick a broken
   * choice.
   */
  disabled?: boolean;
}

/** Props for the ConfigPrompt component. */
export interface ConfigPromptProps {
  /** Available provider/model options to choose from. */
  options: ConfigOption[];
  /** Callback invoked when the user selects an option. */
  onSelect: (selection: ModelSelection) => void;
  /** Heading text shown above the option list. Defaults to "Select a provider and model for this project:". */
  title?: string;
  /** @internal Override auto-detected max visible items (for testing). */
  maxVisible?: number;
}

/**
 * Interactive provider/model selection prompt for project configuration.
 *
 * Renders a list of provider/model options using arrow keys + Enter,
 * following the same navigation pattern as AuthPrompt.
 */
export function ConfigPrompt({
  options,
  onSelect,
  title,
  maxVisible,
}: ConfigPromptProps): React.ReactElement {
  // Find the first selectable (non-disabled) option to use as the initial
  // cursor position. If every option is disabled, fall back to 0 so the
  // picker renders without crashing — Enter will simply be a no-op.
  const firstSelectable = options.findIndex((o) => !o.disabled);
  const initialIndex = firstSelectable === -1 ? 0 : firstSelectable;
  const [navState, setNavState] = useState({
    selectedIndex: initialIndex,
    viewportStart: 0,
  });
  const { selectedIndex, viewportStart } = navState;
  const { stdout } = useStdout();
  // Mirror selectedIndex into a ref so the ENTER branch below reads the latest
  // value even when fired between an arrow-key press and the next render.
  const selectedIndexRef = useRef(selectedIndex);
  selectedIndexRef.current = selectedIndex;

  // Fixed overhead: header(2) + footer(2) + up-indicator(1) + down-indicator(1) = 6
  const terminalRows = stdout?.rows ?? 24;
  const maxVis = maxVisible ?? Math.max(3, Math.floor((terminalRows - 6) / 2));

  // Skip disabled entries while navigating with arrow keys so the cursor
  // never lands on an unselectable option.
  const nextSelectable = (from: number, dir: 1 | -1): number | null => {
    let i = from + dir;
    while (i >= 0 && i < options.length) {
      if (!options[i]!.disabled) return i;
      i += dir;
    }
    return null;
  };

  // Use functional updater form so rapid key presses don't read stale state.
  useInput((input, key) => {
    if (key.upArrow) {
      setNavState((prev) => {
        const next = nextSelectable(prev.selectedIndex, -1);
        if (next === null) return prev;
        const newViewport = next < prev.viewportStart ? next : prev.viewportStart;
        return { selectedIndex: next, viewportStart: newViewport };
      });
    } else if (key.downArrow) {
      setNavState((prev) => {
        const next = nextSelectable(prev.selectedIndex, 1);
        if (next === null) return prev;
        const newViewport = next >= prev.viewportStart + maxVis ? next - maxVis + 1 : prev.viewportStart;
        return { selectedIndex: next, viewportStart: newViewport };
      });
    } else if (key.return && options.length > 0) {
      const current = options[selectedIndexRef.current];
      if (current && !current.disabled) {
        onSelect(current.value);
      }
    }
  });

  const visibleOptions = options.slice(viewportStart, viewportStart + maxVis);
  const hasAbove = viewportStart > 0;
  const hasBelow = viewportStart + maxVis < options.length;

  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Text>
          {"  "}{title ?? "Select a provider and model for this project:"}
        </Text>
      </Box>

      {hasAbove && (
        <Box marginLeft={2}>
          <Text dimColor>{"  "}↑ {viewportStart} more above</Text>
        </Box>
      )}

      {visibleOptions.map((option, i) => {
        const index = viewportStart + i;
        const isSelected = index === selectedIndex;
        const pointer = isSelected ? "\u276F" : " ";
        // Disabled options always render dim red regardless of cursor
        // position so they read as "informational, not selectable".
        const labelColor = option.disabled
          ? "red"
          : isSelected
            ? "cyan"
            : undefined;

        return (
          <Box key={`${option.value.providerID}/${option.value.modelID}`} flexDirection="column" marginLeft={2}>
            <Text>
              <Text color={labelColor} bold={isSelected && !option.disabled} dimColor={option.disabled}>
                {pointer} {option.label}
              </Text>
            </Text>
            {option.description && (
              <Text>
                <Text dimColor color={option.disabled ? "red" : undefined}>
                  {"      "}
                  {option.description}
                </Text>
              </Text>
            )}
            {i < visibleOptions.length - 1 && <Text>{""}</Text>}
          </Box>
        );
      })}

      {hasBelow && (
        <Box marginLeft={2}>
          <Text dimColor>{"  "}↓ {options.length - viewportStart - maxVis} more below</Text>
        </Box>
      )}

      <Box marginTop={1} marginLeft={2}>
        <Text dimColor>
          {"  "}Use arrow keys to navigate, Enter to confirm.
        </Text>
      </Box>
    </Box>
  );
}

// ── Pipeline Dashboard Components ─────────────────────────────────────

/**
 * Pipeline phase definitions for display ordering.
 * @internal
 */
interface PhaseInfo {
  /** Internal phase key matching ProgressState.phase. */
  key: ProgressState["phase"];
  /** Display label shown in brackets. */
  label: string;
  /** Function to produce the description text for this phase. */
  description: (state: ProgressState) => string;
}

/** Ordered pipeline phases for display. */
const PIPELINE_PHASES: PhaseInfo[] = [
  {
    key: "discovery",
    label: "discovery",
    description: (s) =>
      `Found ${s.totalFiles} files${s.binaryFilesSkipped > 0 ? ` (${s.binaryFilesSkipped} binary skipped)` : ""}`,
  },
  {
    key: "grouping",
    label: "grouping",
    description: (s) =>
      `${s.totalGroups} groups (${s.featureGroups} feature, ${s.layerGroups} layer)`,
  },
  {
    key: "exploration",
    label: "exploration",
    description: (s) => {
      const total = s.explorationStatuses.length;
      if (total === 0) return "Pending";
      const completed = s.explorationStatuses.filter(
        (g) => g.status === "completed",
      ).length;
      const failed = s.explorationStatuses.filter(
        (g) => g.status === "failed",
      ).length;
      const active = s.explorationStatuses.filter(
        (g) => g.status === "generating",
      ).length;
      const hasSubAgents = s.explorationStatuses.some(
        (g) => g.subAgentProgress && g.subAgentProgress.total > 1,
      );
      let base = `Exploring: ${completed}/${total} groups complete`;
      if (hasSubAgents) {
        let totalAgents = 0;
        let completedAgents = 0;
        for (const g of s.explorationStatuses) {
          if (g.subAgentProgress) {
            totalAgents += g.subAgentProgress.total;
            completedAgents += g.subAgentProgress.completed;
          }
        }
        base += `, ${completedAgents}/${totalAgents} agents`;
      }
      if (failed > 0) return `${base} (${failed} failed)`;
      if (active > 0) return `${base} (${active} active)`;
      return base;
    },
  },
  {
    key: "generation",
    label: "generation",
    description: (s) => {
      const activeCount = s.groupStatuses.filter(
        (g) => g.status === "generating",
      ).length;
      const hasSubAgents = s.groupStatuses.some(
        (g) => g.subAgentProgress && g.subAgentProgress.total > 1,
      );
      let base = `${s.completedSessions}/${s.totalPages} complete`;
      if (hasSubAgents) {
        let totalAgents = 0;
        let completedAgents = 0;
        for (const g of s.groupStatuses) {
          if (g.subAgentProgress) {
            totalAgents += g.subAgentProgress.total;
            completedAgents += g.subAgentProgress.completed;
          }
        }
        base += `, ${completedAgents}/${totalAgents} agents`;
      }
      return activeCount > 0 ? `${base} (${activeCount} active)` : base;
    },
  },
  {
    key: "organization",
    label: "organization",
    description: () => "Reviewing and reorganizing documentation",
  },
  {
    key: "crossref",
    label: "cross-references",
    description: () => "Adding inter-document links",
  },
  {
    key: "architecture",
    label: "architecture",
    description: () => "Generating architecture overview",
  },
  {
    key: "indexing",
    label: "indexing",
    description: (s) =>
      s.indexFiles.length > 0 ? s.indexFiles.join(", ") : "Pending",
  },
];

/** The ordered phase keys for comparison. */
const PHASE_ORDER: ProgressState["phase"][] = PIPELINE_PHASES.map((p) => p.key);

/**
 * Get the numeric index of a phase in the pipeline order.
 * @internal
 */
function phaseIndex(phase: ProgressState["phase"]): number {
  const idx = PHASE_ORDER.indexOf(phase);
  return idx >= 0 ? idx : PHASE_ORDER.length;
}

// ── Header ────────────────────────────────────────────────────────────

/** Props for the Header component. */
export interface HeaderProps {
  /** Display label for the active model. */
  modelLabel: string;
  /** Human-readable provider display name (e.g., "Anthropic", "Opencode"). */
  providerLabel: string;
}

/**
 * Header component.
 */
export function Header({ modelLabel, providerLabel }: HeaderProps): React.ReactElement {
  return (
    <Box marginBottom={1}>
      <Text bold>Hem v1.0.0</Text>
      <Text> {"\u00B7"} </Text>
      <Text bold>{providerLabel}</Text>
      <Text dimColor> / {modelLabel}</Text>
    </Box>
  );
}

// ── PhaseRow ──────────────────────────────────────────────────────────

/** Props for the PhaseRow component. */
export interface PhaseRowProps {
  /** Display label shown in brackets. */
  label: string;
  /** Description text shown after the label. */
  description: string;
  /** Status of this phase. */
  status: "pending" | "active" | "done";
}

/**
 * Renders a single pipeline phase row with status indicator.
 */
export function PhaseRow({
  label,
  description,
  status,
}: PhaseRowProps): React.ReactElement {
  return (
    <Box>
      <Text>
        <Text color={status === "active" ? "cyan" : status === "done" ? "green" : undefined}>
          [{label}]
        </Text>
        {"  "}
        {description}
        {"  "}
      </Text>
      {status === "active" && (
        <Text color="cyan">
          <Spinner type="dots" />
        </Text>
      )}
      {status === "done" && <Text color="green">{"\u2713"}</Text>}
      {status === "pending" && <Text dimColor>Pending</Text>}
    </Box>
  );
}

// ── GroupRow ──────────────────────────────────────────────────────────

/** Props for the GroupRow component. */
export interface GroupRowProps {
  /** The group status to render. */
  group: GroupStatus;
}

/**
 * Renders a single file group row within the generation dashboard.
 *
 * Uses `groupId` as the display identifier and `label` as the description.
 */
export function GroupRow({ group }: GroupRowProps): React.ReactElement {
  switch (group.status) {
    case "generating":
      return (
        <Box marginLeft={2}>
          <Text>
            <Text color="cyan">
              <Spinner type="dots" />
            </Text>
            {" "}
            <Text>{group.groupId}</Text>
            {"  "}
            <Text dimColor>
              {group.subAgentProgress && group.subAgentProgress.total > 1
                ? `Generating... (${group.subAgentProgress.completed}/${group.subAgentProgress.total} agents)`
                : "Generating..."}
            </Text>
          </Text>
        </Box>
      );
    case "completed":
      return (
        <Box marginLeft={2}>
          <Text>
            <Text color="green">{"\u2713"}</Text>
            {" "}
            <Text>{group.groupId}</Text>
            {"  "}
            <Text dimColor>
              {group.label}
              {group.subAgentProgress && group.subAgentProgress.total > 1
                ? ` (${group.subAgentProgress.total} agents)`
                : ""}
            </Text>
          </Text>
        </Box>
      );
    case "failed":
      return (
        <Box flexDirection="column">
          <Box marginLeft={2}>
            <Text>
              <Text color="red">{"\u2717"}</Text>
              {" "}
              <Text>{group.groupId}</Text>
              {"  "}
              <Text color="red">Failed</Text>
            </Text>
          </Box>
          {group.error && (
            <Box marginLeft={4}>
              <Text dimColor>{group.error}</Text>
            </Box>
          )}
        </Box>
      );
    case "queued":
    default:
      return (
        <Box marginLeft={2}>
          <Text>
            <Text dimColor>{"\u00B7"}</Text>
            {" "}
            <Text dimColor>{group.groupId}</Text>
            {"  "}
            <Text dimColor>
              {group.subAgentProgress && group.subAgentProgress.total > 1
                ? `Queued (${group.subAgentProgress.total} agents)`
                : "Queued"}
            </Text>
          </Text>
        </Box>
      );
  }
}

// ── ExplorationDashboard ─────────────────────────────────────────────

/** Props for the ExplorationDashboard component. */
export interface ExplorationDashboardProps {
  /** Per-group status entries for exploration. */
  explorationStatuses: GroupStatus[];
}

/**
 * Renders the exploration phase dashboard showing per-group exploration progress.
 */
export function ExplorationDashboard({
  explorationStatuses,
}: ExplorationDashboardProps): React.ReactElement {
  const hasSubAgents = explorationStatuses.some(
    (g) => g.subAgentProgress && g.subAgentProgress.total > 1,
  );
  let subAgentSummary: string | undefined;
  if (hasSubAgents) {
    let totalAgents = 0;
    let completedAgents = 0;
    for (const g of explorationStatuses) {
      if (g.subAgentProgress) {
        totalAgents += g.subAgentProgress.total;
        completedAgents += g.subAgentProgress.completed;
      }
    }
    subAgentSummary = `${completedAgents}/${totalAgents} sub-agents complete`;
  }
  return (
    <Box flexDirection="column" marginTop={1}>
      {subAgentSummary && (
        <Box marginLeft={2}>
          <Text dimColor>{subAgentSummary}</Text>
        </Box>
      )}
      {explorationStatuses.map((group) => (
        <GroupRow key={group.groupId} group={group} />
      ))}
    </Box>
  );
}

// ── GenerationDashboard ──────────────────────────────────────────────

/** Props for the GenerationDashboard component. */
export interface GenerationDashboardProps {
  /** Per-group status entries. */
  groupStatuses: GroupStatus[];
  /** Number of completed sessions. */
  completedSessions: number;
  /** Total number of pages to generate. */
  totalPages: number;
}

/**
 * Renders the generation phase dashboard showing progress for each group.
 */
export function GenerationDashboard({
  groupStatuses,
  completedSessions,
  totalPages,
}: GenerationDashboardProps): React.ReactElement {
  const hasSubAgents = groupStatuses.some(
    (g) => g.subAgentProgress && g.subAgentProgress.total > 1,
  );
  let subAgentSummary: string | undefined;
  if (hasSubAgents) {
    let totalAgents = 0;
    let completedAgents = 0;
    for (const g of groupStatuses) {
      if (g.subAgentProgress) {
        totalAgents += g.subAgentProgress.total;
        completedAgents += g.subAgentProgress.completed;
      }
    }
    subAgentSummary = `${completedAgents}/${totalAgents} sub-agents complete`;
  }
  return (
    <Box flexDirection="column" marginTop={1}>
      {subAgentSummary && (
        <Box marginLeft={2}>
          <Text dimColor>{subAgentSummary}</Text>
        </Box>
      )}
      {groupStatuses.map((group) => (
        <GroupRow key={group.groupId} group={group} />
      ))}
    </Box>
  );
}

// ── Summary ──────────────────────────────────────────────────────────

/** Props for the Summary component. */
export interface SummaryProps {
  /** Total number of pages generated. */
  totalPages: number;
  /** Number of failed sessions. */
  failedSessions: number;
  /** Pipeline start timestamp (ms since epoch). */
  startedAt: number;
  /** Pipeline completion timestamp (ms since epoch), or undefined if not complete. */
  completedAt: number | undefined;
  /** Warnings to display. */
  warnings: string[];
}

/**
 * Renders the final summary after pipeline completion.
 */
export function Summary({
  totalPages,
  failedSessions,
  startedAt,
  completedAt,
  warnings,
}: SummaryProps): React.ReactElement {
  const elapsed = completedAt
    ? formatElapsed(startedAt, completedAt)
    : "...";
  const successCount = totalPages - failedSessions;

  return (
    <Box flexDirection="column" marginTop={1}>
      {failedSessions === 0 ? (
        <Text color="green">
          {"\u2713"} Documentation generated ({successCount} pages, {elapsed})
        </Text>
      ) : (
        <Text color="yellow">
          {"\u26A0"} Documentation generated with errors ({successCount}/{totalPages} pages, {elapsed})
        </Text>
      )}
      {warnings.length > 0 && (
        <Box flexDirection="column" marginLeft={2}>
          {warnings.map((warning, index) => (
            <Text key={index} dimColor>
              Warnings: {warning}
            </Text>
          ))}
        </Box>
      )}
    </Box>
  );
}

// ── App ──────────────────────────────────────────────────────────────

/** Props for the App component. */
export interface AppProps {
  /** Initial progress state. */
  initialState: ProgressState;
  /** Callback to expose the setState function to the pipeline. */
  onStateRef: (setter: (partial: Partial<ProgressState>) => void) => void;
}

/**
 * Root dashboard component.
 */
export function App({ initialState, onStateRef }: AppProps): React.ReactElement {
  const [state, setState] = useState<ProgressState>(initialState);

  const setterRef = useCallback(
    (partial: Partial<ProgressState>) => {
      setState((prev) => ({ ...prev, ...partial }));
    },
    [],
  );

  React.useEffect(() => {
    onStateRef(setterRef);
  }, [onStateRef, setterRef]);

  const currentPhaseIdx = phaseIndex(state.phase);
  const isComplete = state.phase === "complete";
  const isError = state.phase === "error";

  return (
    <Box flexDirection="column">
      <Header modelLabel={state.modelLabel} providerLabel={state.providerLabel} />

      {PIPELINE_PHASES.map((phase) => {
        const idx = phaseIndex(phase.key);
        let status: PhaseRowProps["status"];
        if (isComplete || isError) {
          status = idx <= currentPhaseIdx ? "done" : "pending";
          if (phase.key === "generation" && state.totalPages === 0 && !isComplete) {
            status = "pending";
          }
        } else if (idx < currentPhaseIdx) {
          status = "done";
        } else if (idx === currentPhaseIdx) {
          status = "active";
        } else {
          status = "pending";
        }

        // Override exploration phase status based on the explicit completion flag
        // rather than phase-index comparison, because the streaming pipeline may
        // advance to "generation" while exploration is still running.
        if (phase.key === "exploration") {
          if (state.explorationComplete) {
            status = "done";
          } else if (state.explorationStatuses.length > 0) {
            status = "active";
          }
        }

        return (
          <PhaseRow
            key={phase.key}
            label={phase.label}
            description={phase.description(state)}
            status={status}
          />
        );
      })}

      {!state.explorationComplete && state.explorationStatuses.length > 0 && (
        <ExplorationDashboard
          explorationStatuses={state.explorationStatuses}
        />
      )}

      {state.phase === "generation" && state.groupStatuses.length > 0 && (
        <GenerationDashboard
          groupStatuses={state.groupStatuses}
          completedSessions={state.completedSessions}
          totalPages={state.totalPages}
        />
      )}

      {(isComplete || isError) && (
        <Summary
          totalPages={state.totalPages}
          failedSessions={state.failedSessions}
          startedAt={state.startedAt}
          completedAt={state.completedAt}
          warnings={state.warnings}
        />
      )}
    </Box>
  );
}

// ── LogDashboard ─────────────────────────────────────────────────────

/**
 * Non-interactive log-style dashboard for piped output and CI environments.
 */
export class LogDashboard {
  private state: ProgressState;
  private log: (message: string) => void;
  private verbose: boolean;
  private loggedGroupStarts = new Set<string>();
  private loggedGroupCompletions = new Set<string>();
  private loggedExplorationStarts = new Set<string>();
  private loggedExplorationCompletions = new Set<string>();

  constructor(
    initialState: ProgressState,
    log: (message: string) => void = console.log,
    verbose: boolean = false,
  ) {
    this.state = { ...initialState };
    this.log = log;
    this.verbose = verbose;
    this.log(`[info] Provider: ${this.state.providerLabel}, Model: ${this.state.modelLabel}`);
  }

  updateState(partial: Partial<ProgressState>): void {
    const prevPhase = this.state.phase;
    const prevGroupStatuses = this.state.groupStatuses;
    const prevExplorationStatuses = this.state.explorationStatuses;

    this.state = { ...this.state, ...partial };

    if (partial.phase !== undefined && partial.phase !== prevPhase) {
      this.logPhaseTransition(prevPhase);
    }

    if (partial.groupStatuses !== undefined) {
      this.logGroupChanges(prevGroupStatuses);
    }

    if (partial.explorationStatuses !== undefined) {
      this.logExplorationChanges(prevExplorationStatuses);
    }
  }

  private logPhaseTransition(prevPhase: ProgressState["phase"]): void {
    const s = this.state;

    if (!this.verbose) {
      switch (prevPhase) {
        case "discovery":
          this.log(
            `[discovery] Found ${s.totalFiles} files` +
              (s.binaryFilesSkipped > 0
                ? ` (${s.binaryFilesSkipped} binary skipped)`
                : ""),
          );
          break;
        case "grouping":
          this.log(
            `[grouping] ${s.totalGroups} groups (${s.featureGroups} feature, ${s.layerGroups} layer)`,
          );
          break;
        case "exploration": {
          const total = s.explorationStatuses.length;
          const completed = s.explorationStatuses.filter(
            (g) => g.status === "completed",
          ).length;
          const failed = s.explorationStatuses.filter(
            (g) => g.status === "failed",
          ).length;
          if (total > 0) {
            const base = `[exploration] ${completed}/${total} groups explored`;
            this.log(failed > 0 ? `${base} (${failed} failed)` : base);
          }
          break;
        }
        case "indexing":
          if (s.indexFiles.length > 0) {
            this.log(`[indexing] Generated ${s.indexFiles.join(", ")}`);
          }
          break;
      }
    }

    if (s.phase === "complete" || s.phase === "error") {
      const elapsed = s.completedAt
        ? formatElapsed(s.startedAt, s.completedAt)
        : "...";
      const successCount = s.totalPages - s.failedSessions;
      this.log(`Done: ${successCount} pages generated in ${elapsed}`);
    }
  }

  private logGroupChanges(_prevStatuses: GroupStatus[]): void {
    for (const group of this.state.groupStatuses) {
      if (
        group.status === "generating" &&
        !this.loggedGroupStarts.has(group.groupId)
      ) {
        const agentInfo =
          group.subAgentProgress && group.subAgentProgress.total > 1
            ? ` (${group.subAgentProgress.total} agents)`
            : "";
        this.log(`[generation] Starting ${group.label}...${agentInfo}`);
        this.loggedGroupStarts.add(group.groupId);
      }

      if (
        group.status === "completed" &&
        !this.loggedGroupCompletions.has(group.groupId)
      ) {
        const agentInfo =
          group.subAgentProgress && group.subAgentProgress.total > 1
            ? ` (${group.subAgentProgress.completed}/${group.subAgentProgress.total} agents)`
            : "";
        this.log(`[generation] Completed ${group.label}${agentInfo}`);
        this.loggedGroupCompletions.add(group.groupId);
      }

      if (
        group.status === "failed" &&
        !this.loggedGroupCompletions.has(group.groupId)
      ) {
        const agentInfo =
          group.subAgentProgress && group.subAgentProgress.total > 1
            ? ` (${group.subAgentProgress.completed}/${group.subAgentProgress.total} agents)`
            : "";
        this.log(`[generation] Failed ${group.label}${agentInfo}`);
        this.loggedGroupCompletions.add(group.groupId);
      }
    }
  }

  private logExplorationChanges(_prevStatuses: GroupStatus[]): void {
    for (const group of this.state.explorationStatuses) {
      if (
        group.status === "generating" &&
        !this.loggedExplorationStarts.has(group.groupId)
      ) {
        const agentInfo =
          group.subAgentProgress && group.subAgentProgress.total > 1
            ? ` (${group.subAgentProgress.total} agents)`
            : "";
        this.log(`[exploration] Starting ${group.label}...${agentInfo}`);
        this.loggedExplorationStarts.add(group.groupId);
      }

      if (
        group.status === "completed" &&
        !this.loggedExplorationCompletions.has(group.groupId)
      ) {
        const agentInfo =
          group.subAgentProgress && group.subAgentProgress.total > 1
            ? ` (${group.subAgentProgress.completed}/${group.subAgentProgress.total} agents)`
            : "";
        this.log(`[exploration] Completed ${group.label}${agentInfo}`);
        this.loggedExplorationCompletions.add(group.groupId);
      }

      if (
        group.status === "failed" &&
        !this.loggedExplorationCompletions.has(group.groupId)
      ) {
        const agentInfo =
          group.subAgentProgress && group.subAgentProgress.total > 1
            ? ` (${group.subAgentProgress.completed}/${group.subAgentProgress.total} agents)`
            : "";
        this.log(
          group.error
            ? `[exploration] Failed ${group.label}${agentInfo}: ${group.error}`
            : `[exploration] Failed ${group.label}${agentInfo}`,
        );
        this.loggedExplorationCompletions.add(group.groupId);
      }
    }
  }

  waitUntilExit(): Promise<void> {
    return Promise.resolve();
  }
}

// ── renderDashboard ──────────────────────────────────────────────────

/** Return type for both Ink and log-style dashboards. */
export interface DashboardHandle {
  updateState: (partial: Partial<ProgressState>) => void;
  waitUntilExit: () => Promise<void>;
}

/**
 * Creates the progress dashboard and returns a state updater function
 * and a `waitUntilExit` promise.
 */
export function renderDashboard(initialState: ProgressState, verbose?: boolean): DashboardHandle {
  if (verbose || !process.stdout.isTTY) {
    const logDashboard = new LogDashboard(initialState, console.log, verbose ?? false);
    return {
      updateState: (partial) => logDashboard.updateState(partial),
      waitUntilExit: () => logDashboard.waitUntilExit(),
    };
  }

  let stateUpdater: ((partial: Partial<ProgressState>) => void) | undefined;

  const instance = inkRender(
    <App
      initialState={initialState}
      onStateRef={(setter) => {
        stateUpdater = setter;
      }}
    />,
  );

  return {
    updateState: (partial: Partial<ProgressState>) => {
      if (stateUpdater) {
        stateUpdater(partial);
      }
    },
    waitUntilExit: async () => {
      // Allow React to commit the final state update and Ink to render
      // the completed frame (spinners → checkmarks) before tearing down.
      // Ink throttles renders to ~16ms, so 32ms covers two frames.
      await new Promise((resolve) => setTimeout(resolve, 32));
      instance.unmount();
      return instance.waitUntilExit();
    },
  };
}
