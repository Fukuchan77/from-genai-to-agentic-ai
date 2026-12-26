// The accept command moves the candidates a person picked into the task data.
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseCandidateFile } from "@platform/ai-core/evals";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SuiteTaskDefinition } from "../tasks/index";
import { main } from "./accept";

let scratch: string;

beforeAll(async () => {
	scratch = await mkdtemp(path.join(tmpdir(), "eval-accept-"));
});

afterAll(async () => {
	await rm(scratch, { recursive: true, force: true });
});

const MANIFEST = '{ "in-manifest": "capability" }\n';
const DEFINED = { id: "in-code" } as SuiteTaskDefinition;

const candidate = (id: string) => ({
	id,
	description: `${id} を確かめる`,
	input: `${id} の依頼`,
	shouldAct: true,
});

const CANDIDATES = ["one", "two", "three", "in-manifest", "in-code"].map(candidate);

async function packageRoot(content = JSON.stringify({ candidates: CANDIDATES })) {
	const root = await mkdtemp(path.join(scratch, "package-"));
	await mkdir(path.join(root, "tasks"));
	await writeFile(path.join(root, "tasks", "manifest.json"), MANIFEST);
	await writeFile(path.join(root, "candidates.json"), content);
	return root;
}

async function acceptedFiles(root: string): Promise<string[]> {
	return (await readdir(path.join(root, "tasks", "accepted")).catch(() => [])).sort();
}

async function run(root: string, argv: readonly string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await main(
		{
			argv,
			env: { AI_RUN_MODE: "mock" },
			cwd: root,
			stdout: (line) => out.push(line),
			stderr: (line) => err.push(line),
		},
		{ root, definitions: [DEFINED] },
	);
	return { code, stdout: out.join("\n"), stderr: err.join("\n") };
}

const args = (ids: string) => ["--candidates", "candidates.json", "--ids", ids];

describe("eval:accept", () => {
	it("moves only the chosen candidates into the task data", async () => {
		const root = await packageRoot();

		const result = await run(root, args("three,one"));

		expect(result.code).toBe(0);
		expect(await acceptedFiles(root)).toEqual(["one.json", "three.json"]);
		const text = await readFile(path.join(root, "tasks", "accepted", "three.json"), "utf8");
		expect(parseCandidateFile(text).candidates).toEqual([candidate("three")]);
		expect(await readFile(path.join(root, "tasks", "manifest.json"), "utf8")).toBe(MANIFEST);
		expect(result.stdout).toContain("three");
	});

	it.each([
		["a task of the manifest", "one,in-manifest", "in-manifest"],
		["a task defined in code", "one,in-code", "in-code"],
		["an id that is not a candidate", "one,four", "four"],
	])("writes nothing when an id is %s", async (_name, ids, named) => {
		const root = await packageRoot();

		const result = await run(root, args(ids));

		expect(result.code).toBe(1);
		expect(result.stderr).toContain(named);
		expect(await acceptedFiles(root)).toEqual([]);
	});

	it("does not overwrite a task that was accepted before", async () => {
		const root = await packageRoot();
		await run(root, args("one"));
		const file = path.join(root, "tasks", "accepted", "one.json");
		await writeFile(file, "edited by hand");

		const result = await run(root, args("two,one"));

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("one");
		expect(await readFile(file, "utf8")).toBe("edited by hand");
		expect(await acceptedFiles(root)).toEqual(["one.json"]);
	});

	it.each([
		["no --ids", ["--candidates", "candidates.json"]],
		["no --candidates", ["--ids", "one"]],
		["an empty id", args("one,")],
		["an id with a path", args("../one")],
		["an id twice", args("one,one")],
	])("refuses %s", async (_name, argv) => {
		const root = await packageRoot();

		const result = await run(root, argv);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("--ids <");
		expect(await acceptedFiles(root)).toEqual([]);
	});

	it.each([
		["not JSON", "kept-content"],
		[
			"an entry with an unknown field",
			JSON.stringify({ candidates: [{ ...candidate("one"), run: "kept-content" }] }),
		],
		[
			"two entries with one id",
			JSON.stringify({ candidates: [candidate("one"), candidate("one")] }),
		],
	])("refuses a candidate file that is %s", async (_name, content) => {
		const root = await packageRoot(content);

		const result = await run(root, args("one"));

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("candidate file is invalid");
		expect(result.stderr).not.toContain("kept-content");
		expect(await acceptedFiles(root)).toEqual([]);
	});
});
