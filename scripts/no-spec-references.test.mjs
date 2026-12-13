import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isGeneratedDirectory } from "./lib/scan-exclusions.mjs";

// Spec reference rule (constitution 1.2.0, R-B): code, config and docs never cite spec paths,
// spec numbers, requirement IDs, plan item numbers or clarification IDs. A spec is a work record;
// what a reader needs is written in the docs themselves.
//
// Exempt: `specs/` (the records and the curriculum itself), the `.sdd/` records, the two
// constitutions (their revision history is history), one pointer into pre-import git history, and
// this guard.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const EXEMPT = [
	/^specs\//,
	/^\.sdd\/(?:reviews|mistakes|patterns)\//,
	/^(?:labs\/[^/]+\/)?\.sdd\/memory\/constitution\.md$/,
	/^labs\/genai-lab-ts\/docs\/design\/README\.md$/,
	/^scripts\/no-spec-references\.test\.mjs$/,
	/(?:^|\/)pnpm-lock\.yaml$/,
	/\.lock$/,
	/\.(?:png|jpe?g|gif|ico|svg|woff2?|pdf)$/,
];

const REFERENCE =
	/specs\/(?:0\d\d|archive)|\bspec[ `]*0\d\d\b|\bReq(?:uirement)?s? \d+|\bR\d{1,2}\.\d{1,2}\b|\bplan C\d+|\bCL-\d+\b/;

const SKIP_DIRECTORIES = new Set(["workspace", ".venv", "__pycache__"]);

function sourceFiles(directory = ROOT, prefix = "") {
	const files = [];
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		if (isGeneratedDirectory(entry.name) || SKIP_DIRECTORIES.has(entry.name)) continue;
		const relative = `${prefix}${entry.name}`;
		if (entry.isDirectory())
			files.push(...sourceFiles(resolve(directory, entry.name), `${relative}/`));
		else if (entry.isFile()) files.push(relative);
	}
	return files;
}

describe("no spec references in shipped files", () => {
	const scanned = sourceFiles().filter((file) => !EXEMPT.some((re) => re.test(file)));

	it("scans a non-empty set of files", () => {
		expect(scanned.length).toBeGreaterThan(100);
	});

	it("no file cites a spec path, number, requirement ID, plan item or clarification ID", () => {
		const offenders = [];
		for (const file of scanned) {
			let text;
			try {
				text = readFileSync(resolve(ROOT, file), "utf8");
			} catch {
				continue;
			}
			if (text.includes("\0")) continue;
			text.split("\n").forEach((line, index) => {
				if (REFERENCE.test(line))
					offenders.push(`${file}:${index + 1}: ${line.trim().slice(0, 100)}`);
			});
		}
		expect(offenders).toEqual([]);
	});
});
