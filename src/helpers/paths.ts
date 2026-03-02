/**
 * Path validation and resolution utilities for Hem.
 *
 * Provides helpers for checking path containment, resolving output
 * paths within a destination directory, and validating source/destination
 * relationships.
 */

import { resolve, normalize, relative } from "node:path";

/**
 * Checks whether `child` is within (or equal to) `parent` after
 * resolving both to absolute paths.
 *
 * Uses a trailing-separator prefix check to prevent false positives
 * where `/foo/bar` would incorrectly match `/foo/barbaz`.
 *
 * @param child - The path to test.
 * @param parent - The potential ancestor path.
 * @returns `true` if `child` is the same as or a descendant of `parent`.
 */
export function isPathWithin(child: string, parent: string): boolean {
  const absoluteChild = resolve(child);
  const absoluteParent = resolve(parent);

  if (absoluteChild === absoluteParent) {
    return true;
  }

  const parentPrefix = absoluteParent.endsWith("/")
    ? absoluteParent
    : absoluteParent + "/";

  return absoluteChild.startsWith(parentPrefix);
}

/**
 * Resolves the full output path for a file within the destination directory.
 *
 * Safety: Rejects any `relativePath` that would escape the destination
 * directory (e.g., paths containing `..` segments that resolve outside).
 *
 * @param destinationPath - Path to the destination directory.
 * @param relativePath    - Relative path for the output file.
 * @returns The resolved absolute output path.
 * @throws If the resolved path falls outside the destination directory.
 */
export function resolveOutputPath(
  destinationPath: string,
  relativePath: string,
): string {
  const absoluteDestination = resolve(destinationPath);
  const resolved = resolve(absoluteDestination, normalize(relativePath));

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
 * a note that destination files will be excluded from scanning.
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

  if (isPathWithin(absoluteDestination, absoluteSource)) {
    console.log(
      `Note: Destination "${absoluteDestination}" is inside source "${absoluteSource}". ` +
        `Destination files will be excluded from scanning.`,
    );
  }
}
