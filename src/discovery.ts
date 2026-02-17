/**
 * File discovery module for docgen-ai.
 *
 * Scans a source directory for files matching a glob pattern, classifies
 * each file as text or binary, and returns a `FileInfo[]` array.
 *
 * Reference: FR-002 (file scanning), FR-014 (binary detection), FR-015 (destination exclusion).
 */

import { resolve, relative, extname } from "node:path";
import { stat, open } from "node:fs/promises";
import fg from "fast-glob";
import type { FileInfo } from "./types.js";

/**
 * Known binary file extensions.
 *
 * Files with any of these extensions are classified as binary without
 * reading their contents. The set covers images, fonts, audio/video,
 * archives, executables, and compiled artifacts.
 */
const BINARY_EXTENSIONS: ReadonlySet<string> = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".bmp",
  ".ico",
  ".svg",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".mp3",
  ".mp4",
  ".avi",
  ".mov",
  ".zip",
  ".tar",
  ".gz",
  ".pdf",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".o",
  ".class",
  ".pyc",
  ".wasm",
]);

/**
 * Detects whether a file is binary by checking the first 512 bytes for
 * null bytes (`0x00`). This heuristic is used only for files whose
 * extension is not in the known binary list.
 *
 * @param absolutePath - Absolute path to the file.
 * @returns `true` if null bytes are found (likely binary).
 */
async function detectBinaryByContent(absolutePath: string): Promise<boolean> {
  let fh;
  try {
    fh = await open(absolutePath, "r");
    const buffer = Buffer.alloc(512);
    const { bytesRead } = await fh.read(buffer, 0, 512, 0);
    for (let i = 0; i < bytesRead; i++) {
      if (buffer[i] === 0x00) {
        return true;
      }
    }
    return false;
  } catch {
    // If we can't read the file, treat it as non-binary so it still
    // shows up in results (the caller can handle read errors later).
    return false;
  } finally {
    await fh?.close();
  }
}

/**
 * Determines whether a file is binary based on its extension and,
 * when the extension is not in the known list, by inspecting the
 * first 512 bytes for null bytes.
 *
 * @param absolutePath - Absolute path to the file.
 * @param extension - File extension including the leading dot.
 * @returns `true` if the file is binary.
 */
async function isBinaryFile(
  absolutePath: string,
  extension: string,
): Promise<boolean> {
  if (BINARY_EXTENSIONS.has(extension.toLowerCase())) {
    return true;
  }

  // For files with no extension or an unrecognised extension, fall back
  // to the content-based heuristic.
  if (extension === "" || !extension.startsWith(".")) {
    return detectBinaryByContent(absolutePath);
  }

  return false;
}

/**
 * Discovers source files within `sourcePath` that match the given glob
 * pattern. Each file is classified as binary or text and returned as a
 * `FileInfo` object.
 *
 * Key behaviours:
 *   - `sourcePath` and `destinationPath` are resolved to absolute paths.
 *   - Files within `destinationPath` are excluded when the destination
 *     overlaps with the source (FR-015).
 *   - Binary files are included in the returned array with
 *     `isBinary: true` so callers can count/warn about them.
 *
 * @param sourcePath - Root directory to scan.
 * @param globPattern - Glob pattern relative to `sourcePath`.
 * @param destinationPath - Destination directory for generated docs
 *   (excluded from results when overlapping with source).
 * @returns Array of `FileInfo` objects for every matched file.
 */
export async function discoverFiles(
  sourcePath: string,
  globPattern: string,
  destinationPath: string,
): Promise<FileInfo[]> {
  const absoluteSource = resolve(sourcePath);
  const absoluteDestination = resolve(destinationPath);

  // Normalise for comparison — ensure trailing separator so that
  // `/foo/bar` does not accidentally match `/foo/barbaz`.
  const destPrefix = absoluteDestination.endsWith("/")
    ? absoluteDestination
    : absoluteDestination + "/";

  // Use fast-glob to discover files. The `cwd` option makes the
  // pattern relative to the source directory. `dot: true` includes
  // dotfiles; `onlyFiles: true` excludes directories.
  const matches = await fg(globPattern, {
    cwd: absoluteSource,
    onlyFiles: true,
    dot: true,
    absolute: true,
  });

  const results: FileInfo[] = [];

  for (const absolutePath of matches) {
    // FR-015: exclude files inside the destination directory.
    if (
      absolutePath === absoluteDestination ||
      absolutePath.startsWith(destPrefix)
    ) {
      continue;
    }

    const relativePath = relative(absoluteSource, absolutePath);
    const extension = extname(absolutePath);

    let fileSize: number;
    try {
      const fileStat = await stat(absolutePath);
      fileSize = fileStat.size;
    } catch {
      // Skip files we cannot stat (e.g., broken symlinks).
      continue;
    }

    const binary = await isBinaryFile(absolutePath, extension);

    results.push({
      path: relativePath,
      absolutePath,
      extension,
      size: fileSize,
      isBinary: binary,
    });
  }

  // Sort by relative path for deterministic ordering.
  results.sort((a, b) => a.path.localeCompare(b.path));

  return results;
}
