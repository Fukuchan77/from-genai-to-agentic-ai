import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * Shared repository scan for the source-code policy tests (ADR 5-9). A scan lists the files
 * under a set of directories, drops the excluded ones, and reports every match of a pattern with its file,
 * its 1-based line and its name. The stage-4 forbidden-API test and the later scans use the same functions,
 * so the listing, the exclusions and the failure wording stay the same everywhere.
 *
 * The listing walks the directories with `readdirSync`, so an untracked file is scanned too.
 */

/** One match of a scanned pattern: the file (relative to the root, `/` separators), the 1-based line, the name. */
export interface Finding {
  readonly path: string;
  readonly line: number;
  readonly name: string;
}

/** Every file under `directories`, as a path relative to `root` with `/` separators, in a stable order. */
export function listFiles(root: string, directories: readonly string[]): string[] {
  const files: string[] = [];
  for (const directory of directories) {
    for (const entry of readdirSync(join(root, directory), {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isFile()) continue;
      files.push(relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"));
    }
  }
  return files.sort();
}

/** The files a scan reads: everything under `directories` except the excluded paths and prefixes. */
export function scannedFiles(
  root: string,
  directories: readonly string[],
  excludedPaths: readonly string[],
  excludedPrefixes: readonly string[],
): string[] {
  return listFiles(root, directories).filter(
    (file) =>
      !excludedPaths.includes(file) && !excludedPrefixes.some((prefix) => file.startsWith(prefix)),
  );
}

/**
 * Every match of `pattern` in `files`, in file order and then line order. The pattern must carry the `g`
 * flag so that a line with several matches reports each one. `name` is the first capture group when the
 * pattern has one, and the whole match otherwise.
 */
export function findPattern(
  root: string,
  files: readonly string[],
  pattern: RegExp,
): readonly Finding[] {
  const findings: Finding[] = [];
  for (const path of files) {
    const lines = readFileSync(join(root, path), "utf8").split("\n");
    lines.forEach((text, index) => {
      for (const match of text.matchAll(pattern)) {
        findings.push({ path, line: index + 1, name: match[1] ?? match[0] });
      }
    });
  }
  return findings;
}

/** The failure message for a scan: `title` on the first line, then one `path:line name` line per finding. */
export function describeFindings(title: string, findings: readonly Finding[]): string {
  const lines = findings.map(({ path, line, name }) => `${path}:${line} ${name}`);
  return [title, ...lines].join("\n");
}
