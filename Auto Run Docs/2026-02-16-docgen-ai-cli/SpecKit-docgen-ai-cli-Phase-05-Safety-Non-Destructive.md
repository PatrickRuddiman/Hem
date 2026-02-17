# Phase 05: Safe, Non-Destructive Operation (US2)

This phase ensures docgen-ai never modifies source files, with all writes strictly confined to the destination directory. This is a P1 MVP requirement and a non-negotiable safety guarantee. The changes are relatively small (permission configuration, destination directory management, and discovery exclusion) but critical for production use. After this phase, running `git diff` on a project after documentation generation should show zero changes outside the destination directory.

## Spec Kit Context

- **Feature:** 001-docgen-ai-cli
- **Specification:** specs/001-docgen-ai-cli/spec.md (User Story 2, lines 27-39)
- **Plan:** specs/001-docgen-ai-cli/plan.md (Permission Configuration, lines 249-271)
- **Data Model:** specs/001-docgen-ai-cli/data-model.md

## Tasks

- [x] T027 [US2] Verify and harden the permission configuration in `src/orchestrator.ts`. Read the existing `createOrchestrator()` function (created in T022). Verify that the `createOpencode()` call configures permissions exactly as specified in `plan.md` lines 250-271: `permission.read` = `"allow"` (needed to read source files), `permission.edit` = `{ "*": "deny", [\`${destinationPath}/**\`]: "allow" }` (restrict all writes to destination only), `permission.bash` = `"allow"`, `permission.glob` = `"allow"`, `permission.grep` = `"allow"`. If the implementation differs, fix it. Add a comment block above the permission config explaining the safety constraint: "Safety: All writes are denied except to the destination directory. This ensures source files are never modified. See spec.md US2." Also add a validation check at the top of `createOrchestrator()` that resolves `destinationPath` to an absolute path before using it in the permission config, to prevent path traversal issues. Reference: FR-007, spec.md US2.
  > **Completed (2026-02-16):** Hardened permissions by setting `edit: "deny"`, `bash: "deny"`, `webfetch: "deny"`. The SDK (`@opencode-ai/sdk`) only supports `"ask" | "allow" | "deny"` for `edit` — it does NOT support per-path object patterns like `{ "*": "deny", "path/**": "allow" }`, nor does it expose `read`, `glob`, or `grep` permission fields. Safety is enforced by (1) denying all direct AI edits/bash/webfetch, and (2) handling all file writes via `fs.writeFile` strictly within the resolved `absoluteDestination`. Added `resolve()` call at function top + validation. Added comprehensive safety comment block. Updated tests to verify `deny` permissions and absolute path resolution. All 626 tests pass, `tsc` clean.

- [ ] T028 [US2] Implement destination directory management in `src/output.ts`. Create the file `src/output.ts` with: (1) `ensureDestinationDir(destinationPath: string): Promise<void>` — resolves to absolute path, creates the directory if it doesn't exist using `fs.mkdir({ recursive: true })`, also creates subdirectories `features/` and `layers/` within the destination, (2) `resolveOutputPath(destinationPath: string, relativePath: string): string` — resolves the full output path for a documentation page, ensuring it stays within the destination directory (reject paths with `..` segments that would escape). Export both functions. Also add a `validateDestinationPath(destinationPath: string, sourcePath: string): void` function that warns if destination is inside source (doesn't block, just logs a note that destination files will be excluded from scanning). Reference: spec.md US2 scenario 2, data-model.md.

- [ ] T029 [US2] Verify and harden destination exclusion in `src/discovery.ts`. Read the existing `discoverFiles()` function (created in T018). Verify that when `destinationPath` is within or overlaps with `sourcePath`, all files under `destinationPath` are excluded from the scan results. The exclusion should work by: (1) Resolving both paths to absolute, (2) Checking if `destinationPath` starts with `sourcePath`, (3) If yes, adding the destination path as an `ignore` pattern to `fast-glob`, (4) Test the logic by considering edge cases: destination is a subdirectory of source (e.g., `./src` and `./src/docs`), destination equals source, destination is completely outside source. If the implementation is missing or incorrect, fix it. Add a unit-testable helper: `isPathWithin(child: string, parent: string): boolean`. Reference: FR-015, spec.md edge case about destination inside source.

## Completion

- [ ] Verify `npx tsc` compiles without errors
- [ ] Verify the permission config in `orchestrator.ts` restricts edits to destination only
- [ ] Verify `discoverFiles()` excludes destination directory files when destination is within source
