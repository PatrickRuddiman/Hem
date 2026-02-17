/**
 * Destination directory management for docgen-ai.
 *
 * Provides utilities for safely creating and resolving output paths
 * within the destination directory. All writes are strictly confined
 * to the destination directory to ensure source files are never
 * modified (US2 safety guarantee).
 *
 * Reference: spec.md US2, data-model.md, FR-007.
 */

import { resolve, join, normalize, relative } from "node:path";
import { mkdir } from "node:fs/promises";

/**
 * Ensures the destination directory and its standard subdirectories
 * exist, creating them if necessary.
 *
 * Resolves `destinationPath` to an absolute path, then creates:
 *   - The destination directory itself
 *   - `features/` subdirectory (for feature-slice documentation)
 *   - `layers/` subdirectory (for architectural-layer documentation)
 *
 * @param destinationPath - Path to the destination directory (absolute
 *   or relative — will be resolved).
 */
export async function ensureDestinationDir(
  destinationPath: string,
): Promise<void> {
  const absoluteDestination = resolve(destinationPath);

  await mkdir(absoluteDestination, { recursive: true });
  await mkdir(join(absoluteDestination, "features"), { recursive: true });
  await mkdir(join(absoluteDestination, "layers"), { recursive: true });
}

/**
 * Resolves the full output path for a documentation page within the
 * destination directory.
 *
 * Safety: Rejects any `relativePath` that would escape the destination
 * directory (e.g., paths containing `..` segments that resolve outside
 * the destination). This prevents path traversal attacks.
 *
 * @param destinationPath - Path to the destination directory.
 * @param relativePath - Relative path for the output file within the
 *   destination (e.g., `features/user.md`).
 * @returns The resolved absolute output path.
 * @throws {Error} If the resolved path falls outside the destination
 *   directory.
 */
export function resolveOutputPath(
  destinationPath: string,
  relativePath: string,
): string {
  const absoluteDestination = resolve(destinationPath);
  const resolved = resolve(absoluteDestination, normalize(relativePath));

  // Ensure the resolved path is within the destination directory.
  // Use relative() and check for `..` to handle all edge cases.
  const rel = relative(absoluteDestination, resolved);
  if (rel.startsWith("..") || resolve(absoluteDestination, rel) !== resolved) {
    throw new Error(
      `Output path "${relativePath}" escapes the destination directory "${absoluteDestination}".`,
    );
  }

  return resolved;
}

/**
 * Validates the relationship between destination and source paths.
 *
 * When the destination directory is inside the source directory, logs
 * a note that destination files will be excluded from scanning. This
 * is not an error — the discovery module handles the exclusion — but
 * serves as an informational warning.
 *
 * @param destinationPath - Path to the destination directory.
 * @param sourcePath - Path to the source directory.
 */
export function validateDestinationPath(
  destinationPath: string,
  sourcePath: string,
): void {
  const absoluteDestination = resolve(destinationPath);
  const absoluteSource = resolve(sourcePath);

  // Check if destination is inside source.
  const sourcePrefix = absoluteSource.endsWith("/")
    ? absoluteSource
    : absoluteSource + "/";

  if (
    absoluteDestination === absoluteSource ||
    absoluteDestination.startsWith(sourcePrefix)
  ) {
    console.log(
      `Note: Destination "${absoluteDestination}" is inside source "${absoluteSource}". ` +
        `Destination files will be excluded from scanning.`,
    );
  }
}
