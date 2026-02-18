/**
 * Ink React components for terminal UI — auth prompts, dashboard, phase display.
 *
 * Components:
 *   - AuthPrompt           — First-run 4-option select menu
 *   - ApiKeyInput          — Provider select + API key text entry
 *   - FreeModelPicker      — Free model list with data security annotations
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

import React, { useState, useCallback } from "react";
import { render as inkRender, Box, Text, useInput } from "ink";
import Spinner from "ink-spinner";
import type { FreeModelInfo, ProgressState, GroupStatus } from "./types.js";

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
    key: "planning",
    label: "planning",
    description: (s) => `${s.totalPages} documentation pages planned`,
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
      const base = `Exploring: ${completed}/${total} groups complete`;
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
      const base = `${s.completedSessions}/${s.totalPages} complete`;
      return activeCount > 0 ? `${base} (${activeCount} active)` : base;
    },
  },
  {
    key: "dedup",
    label: "dedup",
    description: (s) =>
      s.dedupResult
        ? `${s.dedupResult.duplicatesFound} duplicate concepts consolidated`
        : "Pending",
  },
  {
    key: "merge",
    label: "merge",
    description: (s) =>
      s.mergeResult
        ? `Preserved: ${s.mergeResult.preserved} | Updated: ${s.mergeResult.updated} | Added: ${s.mergeResult.added}`
        : "Pending",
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
  /** Display label for the active model (e.g., `anthropic/claude-sonnet-4`). */
  modelLabel: string;
}

/**
 * Header component.
 *
 * Renders `"hemline v1.0.0 · {modelLabel}"` as the first line of the dashboard.
 *
 * Reference: contracts/cli-interface.md lines 151, 176.
 */
export function Header({ modelLabel }: HeaderProps): React.ReactElement {
  return (
    <Box marginBottom={1}>
      <Text bold>
        hemline v1.0.0 {"\u00B7"} {modelLabel}
      </Text>
    </Box>
  );
}

// ── PhaseRow ──────────────────────────────────────────────────────────

/** Props for the PhaseRow component. */
export interface PhaseRowProps {
  /** Display label shown in brackets (e.g., "discovery"). */
  label: string;
  /** Description text shown after the label. */
  description: string;
  /** Status of this phase. */
  status: "pending" | "active" | "done";
}

/**
 * Renders a single pipeline phase row with status indicator.
 *
 * Format: `[label]  description  status`
 *   - Spinner while active
 *   - Checkmark (✓) when done
 *   - "Pending" text when waiting
 *
 * Reference: contracts/cli-interface.md lines 153-156, 177-183.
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
 *   - Spinner + "Generating..." while active
 *   - Checkmark + output path when complete
 *   - Cross (✗) on failure
 *   - Dot (·) + "Queued" when pending
 *
 * Reference: contracts/cli-interface.md lines 159-168, 189.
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
            <Text>{group.outputPath}</Text>
            {"  "}
            <Text dimColor>Generating...</Text>
          </Text>
        </Box>
      );
    case "completed":
      return (
        <Box marginLeft={2}>
          <Text>
            <Text color="green">{"\u2713"}</Text>
            {" "}
            <Text>{group.outputPath}</Text>
            {"  "}
            <Text dimColor>{group.label}</Text>
          </Text>
        </Box>
      );
    case "failed":
      return (
        <Box marginLeft={2}>
          <Text>
            <Text color="red">{"\u2717"}</Text>
            {" "}
            <Text>{group.outputPath}</Text>
            {"  "}
            <Text color="red">Failed</Text>
          </Text>
        </Box>
      );
    case "queued":
    default:
      return (
        <Box marginLeft={2}>
          <Text>
            <Text dimColor>{"\u00B7"}</Text>
            {" "}
            <Text dimColor>{group.outputPath}</Text>
            {"  "}
            <Text dimColor>Queued</Text>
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
 *
 * Displays a summary count header (e.g., "Exploring: 3/8 groups complete")
 * followed by a `GroupRow` for each group using the same visual style as
 * the generation phase dashboard.
 *
 * Reference: T038 — exploration phase display in Ink dashboard.
 */
export function ExplorationDashboard({
  explorationStatuses,
}: ExplorationDashboardProps): React.ReactElement {
  return (
    <Box flexDirection="column" marginTop={1}>
      {explorationStatuses.map((group) => (
        <GroupRow key={group.topicId} group={group} />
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
 *
 * Displays a "{completed}/{total} complete" header followed by a
 * `GroupRow` for each group.
 *
 * Reference: contracts/cli-interface.md lines 157-168.
 */
export function GenerationDashboard({
  groupStatuses,
  completedSessions,
  totalPages,
}: GenerationDashboardProps): React.ReactElement {
  return (
    <Box flexDirection="column" marginTop={1}>
      {groupStatuses.map((group) => (
        <GroupRow key={group.topicId} group={group} />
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
 * Format elapsed time as human-readable string.
 * @internal
 */
export function formatElapsed(startMs: number, endMs: number): string {
  const totalSeconds = Math.round((endMs - startMs) / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds}s`;
}

/**
 * Renders the final summary after pipeline completion.
 *
 * Shows: total pages generated, time elapsed, warnings list.
 *
 * Reference: contracts/cli-interface.md lines 185-187.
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
 *
 * Holds `ProgressState` as React state and accepts an `onStateRef` prop
 * to expose a setState function to the pipeline for external updates.
 *
 * Reference: plan.md lines 343.
 */
export function App({ initialState, onStateRef }: AppProps): React.ReactElement {
  const [state, setState] = useState<ProgressState>(initialState);

  // Expose the state updater to the external pipeline via the ref callback.
  // Use useCallback to ensure the ref is only called once.
  const setterRef = useCallback(
    (partial: Partial<ProgressState>) => {
      setState((prev) => ({ ...prev, ...partial }));
    },
    [],
  );

  // Call onStateRef once with the setter so the pipeline can update state.
  React.useEffect(() => {
    onStateRef(setterRef);
  }, [onStateRef, setterRef]);

  const currentPhaseIdx = phaseIndex(state.phase);
  const isComplete = state.phase === "complete";
  const isError = state.phase === "error";

  return (
    <Box flexDirection="column">
      <Header modelLabel={state.modelLabel} />

      {PIPELINE_PHASES.map((phase) => {
        const idx = phaseIndex(phase.key);
        let status: PhaseRowProps["status"];
        if (isComplete || isError) {
          // When complete/error, all phases up to the last active one are done
          status = idx <= currentPhaseIdx ? "done" : "pending";
          // If the phase was never reached, keep it pending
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

        return (
          <PhaseRow
            key={phase.key}
            label={phase.label}
            description={phase.description(state)}
            status={status}
          />
        );
      })}

      {state.phase === "exploration" && state.explorationStatuses.length > 0 && (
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
 *
 * Instead of rendering an Ink React app, emits simple `console.log()` lines
 * for each phase transition and generation status change. Returns the same
 * `{ updateState, waitUntilExit }` interface so the pipeline code doesn't
 * need to change.
 *
 * Reference: plan.md line 331, FR-012.
 */
export class LogDashboard {
  /** Current merged state. */
  private state: ProgressState;

  /** Logger function — defaults to `console.log`, injectable for testing. */
  private log: (message: string) => void;

  /** When true, suppress phase transition logs (handled by index.ts verbose). */
  private verbose: boolean;

  /** Track which generation groups we've already logged as started/completed/failed. */
  private loggedGroupStarts = new Set<string>();
  private loggedGroupCompletions = new Set<string>();
  /** Track which exploration groups we've already logged as started/completed/failed. */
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
  }

  /**
   * Apply a partial state update, emitting log lines for any phase
   * transitions or generation status changes.
   */
  updateState(partial: Partial<ProgressState>): void {
    const prevPhase = this.state.phase;
    const prevGroupStatuses = this.state.groupStatuses;
    const prevExplorationStatuses = this.state.explorationStatuses;

    // Merge the new state.
    this.state = { ...this.state, ...partial };

    // ── Phase transition logging ──────────────────────────────────
    if (partial.phase !== undefined && partial.phase !== prevPhase) {
      this.logPhaseTransition(prevPhase);
    }

    // ── Generation group status changes ───────────────────────────
    if (partial.groupStatuses !== undefined) {
      this.logGroupChanges(prevGroupStatuses);
    }

    // ── Exploration group status changes ──────────────────────────
    if (partial.explorationStatuses !== undefined) {
      this.logExplorationChanges(prevExplorationStatuses);
    }
  }

  /** Emit the log line for the phase that just completed. */
  private logPhaseTransition(prevPhase: ProgressState["phase"]): void {
    const s = this.state;

    // When verbose mode is active, index.ts emits richer phase logs to
    // stderr. Skip the per-phase logs here to avoid duplicates.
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
        case "planning":
          this.log(`[planning] ${s.totalPages} documentation pages planned`);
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
        case "dedup":
          if (s.dedupResult) {
            this.log(
              `[dedup] ${s.dedupResult.duplicatesFound} duplicate concepts consolidated`,
            );
          }
          break;
        case "merge":
          if (s.mergeResult) {
            this.log(
              `[merge] Preserved: ${s.mergeResult.preserved} | Updated: ${s.mergeResult.updated} | Added: ${s.mergeResult.added}`,
            );
          }
          break;
        case "indexing":
          if (s.indexFiles.length > 0) {
            this.log(`[indexing] Generated ${s.indexFiles.join(", ")}`);
          }
          break;
        // generation → dedup transition is handled when we see the
        // phase change; individual group logs happen via logGroupChanges.
      }
    }

    // ── Terminal phase logging ─────────────────────────────────────
    // Always emit the final summary — nothing else produces this.
    if (s.phase === "complete" || s.phase === "error") {
      const elapsed = s.completedAt
        ? formatElapsed(s.startedAt, s.completedAt)
        : "...";
      const successCount = s.totalPages - s.failedSessions;
      this.log(`Done: ${successCount} pages generated in ${elapsed}`);
    }
  }

  /** Emit log lines for groups that started, completed, or failed since last update. */
  private logGroupChanges(prevStatuses: GroupStatus[]): void {
    for (const group of this.state.groupStatuses) {
      if (
        group.status === "generating" &&
        !this.loggedGroupStarts.has(group.topicId)
      ) {
        this.log(`[generation] Starting ${group.outputPath}...`);
        this.loggedGroupStarts.add(group.topicId);
      }

      if (
        group.status === "completed" &&
        !this.loggedGroupCompletions.has(group.topicId)
      ) {
        this.log(`[generation] Completed ${group.outputPath}`);
        this.loggedGroupCompletions.add(group.topicId);
      }

      if (
        group.status === "failed" &&
        !this.loggedGroupCompletions.has(group.topicId)
      ) {
        // Find corresponding label for the error context.
        this.log(`[generation] Failed ${group.outputPath}: ${group.label}`);
        this.loggedGroupCompletions.add(group.topicId);
      }
    }
  }

  /** Emit log lines for exploration groups that started, completed, or failed since last update. */
  private logExplorationChanges(prevStatuses: GroupStatus[]): void {
    for (const group of this.state.explorationStatuses) {
      if (
        group.status === "generating" &&
        !this.loggedExplorationStarts.has(group.topicId)
      ) {
        this.log(`[exploration] Starting ${group.label}...`);
        this.loggedExplorationStarts.add(group.topicId);
      }

      if (
        group.status === "completed" &&
        !this.loggedExplorationCompletions.has(group.topicId)
      ) {
        this.log(`[exploration] Completed ${group.label}`);
        this.loggedExplorationCompletions.add(group.topicId);
      }

      if (
        group.status === "failed" &&
        !this.loggedExplorationCompletions.has(group.topicId)
      ) {
        this.log(`[exploration] Failed ${group.label}`);
        this.loggedExplorationCompletions.add(group.topicId);
      }
    }
  }

  /** Returns a resolved promise since there's nothing to clean up. */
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
 *
 * When `process.stdout.isTTY` is true, renders the full Ink React app.
 * When output is piped or running in a CI environment (non-TTY), falls
 * back to simple `console.log()` calls for each phase transition.
 *
 * Usage:
 * ```ts
 * const { updateState, waitUntilExit } = renderDashboard(initialState);
 * updateState({ phase: "discovery", totalFiles: 47 });
 * // ...pipeline runs...
 * updateState({ phase: "complete", completedAt: Date.now() });
 * await waitUntilExit();
 * ```
 *
 * Reference: FR-012, plan.md lines 310-351.
 */
export function renderDashboard(initialState: ProgressState, verbose?: boolean): DashboardHandle {
  // When verbose is enabled, always use LogDashboard so log output isn't
  // clobbered by the interactive Ink dashboard. Also use LogDashboard for
  // non-TTY environments (piped output, CI).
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
    waitUntilExit: () => instance.waitUntilExit(),
  };
}
