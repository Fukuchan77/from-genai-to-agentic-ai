// The review command turns a report file into the sheet a person fills in.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { main } from "./review";

const PACKAGE_ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

let scratch: string;

beforeAll(async () => {
	scratch = await mkdtemp(path.join(tmpdir(), "eval-review-"));
});

afterAll(async () => {
	await rm(scratch, { recursive: true, force: true });
});

const REPORT = {
	report: {
		category: "capability",
		startedAt: "2026-03-01T00:00:00.000Z",
		saturated: false,
		status: "completed",
		tasks: [
			{
				taskId: "alpha",
				trials: 1,
				passed: 1,
				successRate: 1,
				durationMs: 5,
				tokens: 3,
				verdict: "pass",
				overTrigger: false,
				unknown: 0,
				failures: [],
			},
		],
	},
	trials: [
		{
			taskId: "alpha",
			index: 0,
			transcript: { steps: [{ toolCalls: [{ name: "readFile", risk: "read-only" }], text: "" }] },
			outcome: { finalText: "the answer\nsecond line \u001b[31mred" },
			durationMs: 5,
			usage: { inputTokens: 2, outputTokens: 1 },
			stopReason: "completed",
		},
	],
};

async function fileWith(content: string, name = "report.json"): Promise<string> {
	const directory = await mkdtemp(path.join(scratch, "case-"));
	const file = path.join(directory, name);
	await writeFile(file, content);
	return file;
}

async function run(
	argv: readonly string[],
	options: { cwd?: string; env?: Record<string, string> } = {},
) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await main({
		argv,
		env: { AI_RUN_MODE: "mock", ...options.env },
		cwd: options.cwd ?? scratch,
		stdout: (line) => out.push(line),
		stderr: (line) => err.push(line),
	});
	return { code, stdout: out.join("\n"), stderr: err.join("\n") };
}

describe("eval:review", () => {
	it("prints the sheet of the report with the judgment left blank", async () => {
		const file = await fileWith(JSON.stringify(REPORT));

		const result = await run(["--report", file]);

		expect(result.code).toBe(0);
		expect(result.stdout).toContain("# Review sheet: capability");
		expect(result.stdout).toContain("1. `readFile` (read-only)");
		expect(result.stdout).toContain("the answer\nsecond line");
		expect(result.stdout).toContain("SME verdict (pass / fail): ____");
	});

	it("reads a file that starts with a byte order mark", async () => {
		const file = await fileWith(`\uFEFF${JSON.stringify(REPORT)}`);

		expect((await run(["--report", file])).code).toBe(0);
	});

	it("does not pass terminal control sequences of an answer on", async () => {
		const file = await fileWith(JSON.stringify(REPORT));

		const result = await run(["--report", file]);

		expect(result.stdout).not.toContain("\u001b");
		expect(result.stdout).toContain("[31mred");
	});

	it("reads a relative path from the directory the command was called in", async () => {
		const file = await fileWith(JSON.stringify(REPORT));
		const directory = path.dirname(file);

		const direct = await run(["--report", "report.json"], { cwd: directory });
		const throughPnpm = await run(["--report", "report.json"], {
			cwd: PACKAGE_ROOT,
			env: { INIT_CWD: directory },
		});
		const elsewhere = await run(["--report", "report.json"], {
			cwd: directory,
			env: { INIT_CWD: scratch },
		});

		expect([direct.code, throughPnpm.code, elsewhere.code]).toEqual([0, 0, 0]);
	});

	it.each([
		["no --report", []],
		["an unknown option", ["--file", "x.json"]],
		["a blank path", ["--report", " "]],
	])("refuses %s with the usage", async (_name, argv) => {
		const result = await run(argv);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("--report <");
		expect(result.stdout).toBe("");
	});

	it("says which file could not be read", async () => {
		const result = await run(["--report", "missing.json"]);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("ENOENT");
		expect(result.stderr).toContain(path.join(scratch, "missing.json"));
	});

	it("refuses something that is not a file", async () => {
		const directory = path.join(scratch, "a-directory");
		await mkdir(directory, { recursive: true });

		const result = await run(["--report", directory]);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("通常のファイル");
	});

	it("refuses a file that is too large before reading it", async () => {
		const file = await fileWith(" ".repeat(33 * 1024 * 1024));

		const result = await run(["--report", file]);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("大きすぎます");
	});

	it.each([
		["text that is not JSON", "kept-content"],
		["a report of another shape", JSON.stringify({ report: { category: "kept-content" } })],
	])("refuses %s without quoting it", async (_name, content) => {
		const file = await fileWith(content);

		const result = await run(["--report", file]);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("report file is invalid");
		expect(result.stderr).not.toContain("kept-content");
	});
});
