import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { checkRepoRules, main, parseArgs } from "./check-repo-rules.mjs";
import { memoryIo } from "./lib/memory-io.mjs";

const roots = [];

async function fixture(files) {
	const root = await mkdtemp(path.join(tmpdir(), "repo-rules-"));
	roots.push(root);
	for (const [relativePath, content] of Object.entries(files)) {
		const absolutePath = path.join(root, relativePath);
		await mkdir(path.dirname(absolutePath), { recursive: true });
		await writeFile(absolutePath, content, "utf8");
	}
	return root;
}

async function run(root, rule) {
	return checkRepoRules({ root, only: [rule] });
}

// The error message always contains `<rule>: scanned N FILES`, so a bare `toThrow(message)` also
// passes on a zero-scan rejection. Assert on the structured report instead.
async function expectViolation(rule, files, message) {
	const root = await fixture(files);
	const error = await run(root, rule).then(
		() => expect.unreachable(`${rule} accepted the fixture`),
		(rejection) => rejection,
	);
	const [report] = error.result.reports;
	expect(report.rule).toBe(rule);
	expect(report.fileCount).toBeGreaterThan(0);
	expect(report.violations).toEqual(expect.arrayContaining([expect.stringContaining(message)]));
}

afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

describe("repository rule violations", () => {
	test.each([
		[
			"no-deprecated-object-api",
			{ "apps/web/src/route.ts": 'import { generateObject } from "ai";\n' },
			"generateObject",
		],
		[
			"guarded-agent-only",
			{ "packages/feature/src/agent.ts": "const agent = new ToolLoopAgent({});\n" },
			"ToolLoopAgent",
		],
		[
			"ai-core-no-ui-deps",
			{
				"packages/ai-core/package.json": '{"dependencies":{"react":"1.0.0"}}\n',
				"packages/ai-core/src/index.ts": "export {};\n",
			},
			"react",
		],
		[
			"no-dynamic-eval",
			{ "scripts/unsafe.mjs": "const result = eval(source);\n" },
			"dynamic eval is forbidden",
		],
		[
			"tool-risk-declared",
			{ "packages/ai-core/src/aci/tool.ts": "defineAciTool({ description: 'safe' });\n" },
			"defineAciTool call must declare risk",
		],
		[
			"actions-pinned",
			{
				".github/workflows/ci.yml":
					"permissions:\n  contents: read\njobs:\n  gate:\n    steps:\n      - uses: actions/checkout@v4\n",
			},
			"40-character commit SHA",
		],
		[
			"frozen-lockfile",
			{
				".github/workflows/ci.yml":
					"permissions:\n  contents: read\njobs:\n  gate:\n    steps:\n      - run: pnpm install\n",
			},
			"frozen lockfile",
		],
		[
			"allow-builds-reasoned",
			{ "pnpm-workspace.yaml": "allowBuilds:\n  esbuild: true\n" },
			"reason comment",
		],
		[
			"no-sensitive-logging",
			{ "apps/web/src/log.ts": "console.info(userPrompt);\n" },
			"userPrompt",
		],
	])("detects %s", async (rule, files, message) => {
		await expectViolation(rule, files, message);
	});

	test("allows the guarded agent constructor only in its declared file", async () => {
		const root = await fixture({
			"packages/ai-core/src/agents/guarded-agent.ts":
				"export const agent = new ToolLoopAgent({});\n",
		});
		await expect(run(root, "guarded-agent-only")).resolves.toMatchObject({
			reports: [{ fileCount: 1, rule: "guarded-agent-only" }],
		});
	});

	test("requires risk to be a top-level defineAciTool option", async () => {
		await expectViolation(
			"tool-risk-declared",
			{
				"packages/ai-core/src/aci/tool.ts": 'defineAciTool({ metadata: { risk: "read-only" } });\n',
			},
			"defineAciTool call must declare risk",
		);
	});

	test("checks ai-core source imports as well as package dependencies", async () => {
		await expectViolation(
			"ai-core-no-ui-deps",
			{
				"packages/ai-core/package.json": '{"dependencies":{}}\n',
				"packages/ai-core/src/server.ts": 'import "next/server";\n',
			},
			"next/server",
		);
	});

	test("requires permissions for every job when workflow permissions are absent", async () => {
		await expectViolation(
			"actions-pinned",
			{
				".github/workflows/ci.yml":
					"jobs:\n  safe:\n    permissions:\n      contents: read\n    steps: []\n  unsafe:\n    steps: []\n",
			},
			"unsafe",
		);
	});
});

describe("scan semantics", () => {
	test("ignores matches in strings, template contents, comments, and regex literals", async () => {
		const root = await fixture({
			"apps/web/src/safe.ts": [
				'const text = "eval(source) new ToolLoopAgent generateObject console.log(userPrompt)";',
				"const template = `new Function(source) $" + "{safeValue}`;",
				"// eval(source)",
				"/* console.log(messages) */",
				// After `;` a `/` lexes as a regex, which would hide a broken block-comment scan; a
				// multi-line comment and one after an operand exercise the comment path itself.
				"/*",
				"console.log(messages)",
				"*/",
				"const total = 1 /* eval(source) */;",
				"const pattern = /new ToolLoopAgent\\(.*\\)/;",
				"export { text, template, pattern, total };",
			].join("\n"),
		});
		for (const rule of ["no-dynamic-eval", "guarded-agent-only", "no-sensitive-logging"]) {
			await expect(run(root, rule)).resolves.toMatchObject({
				reports: [{ rule, fileCount: 1, violations: [] }],
			});
		}
	});

	test("excludes the checker and its test from every code scan", async () => {
		const root = await fixture({
			"scripts/check-repo-rules.mjs": "eval(source);\n",
			"scripts/check-repo-rules.test.mjs": "eval(source);\n",
			"scripts/safe.mjs": "export {};\n",
		});
		await expect(run(root, "no-dynamic-eval")).resolves.toMatchObject({
			reports: [{ fileCount: 1 }],
		});
	});

	test("uses exact scan targets and excludes out-of-scope extensions", async () => {
		const root = await fixture({
			"docs/unsafe.ts": "eval(source);\n",
			"apps/web/src/safe.ts": "export {};\n",
			"apps/web/src/ignored.js": "eval(source);\n",
		});
		await expect(run(root, "no-dynamic-eval")).resolves.toMatchObject({
			reports: [{ fileCount: 1 }],
		});
	});

	test("fails a selected rule when it scans zero files", async () => {
		const root = await fixture({ "README.md": "empty target\n" });
		await expect(run(root, "tool-risk-declared")).rejects.toThrow(
			"tool-risk-declared: scanned 0 FILES",
		);
	});

	test("prints the scanned FILE count for each selected rule", async () => {
		const root = await fixture({
			"apps/web/src/a.ts": "export {};\n",
			"packages/example/src/b.tsx": "export const B = () => null;\n",
		});
		const result = await run(root, "no-sensitive-logging");
		expect(result.output).toContain("no-sensitive-logging: scanned 2 FILES");
	});

	test("limits execution with --only and accepts comma-separated rules", async () => {
		expect(parseArgs(["--only", "no-dynamic-eval,actions-pinned"])).toEqual({
			only: ["no-dynamic-eval", "actions-pinned"],
		});
		const root = await fixture({ "scripts/safe.mjs": "export {};\n" });
		await expect(
			checkRepoRules({ root, only: parseArgs(["--only", "no-dynamic-eval"]).only }),
		).resolves.toMatchObject({ reports: [{ rule: "no-dynamic-eval" }] });
	});
});

const SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1";
const FROZEN_MISE =
	'[tasks.setup]\nrun = [\n  "pnpm install --frozen-lockfile",\n  "git config core.hooksPath .githooks",\n]\n';

function workflow(run) {
	return `permissions:\n  contents: read\njobs:\n  gate:\n    steps:\n      - uses: actions/checkout@${SHA}\n      - run: ${run}\n`;
}

describe("no-dynamic-eval (H-6)", () => {
	test.each([
		["new Function", "const run = new Function(src);\n", "new Function is forbidden"],
		["Function call", "const run = Function(src);\n", "Function constructor is forbidden"],
		[
			"named node:child_process import",
			'import { exec } from "node:child_process";\n',
			"node:child_process import is forbidden",
		],
		["default child_process import", 'import cp from "child_process";\n', "child_process import"],
		[
			"dynamic node:child_process import",
			'const cp = await import("node:child_process");\n',
			"node:child_process import is forbidden",
		],
		[
			"require of child_process",
			'const cp = require("child_process");\n',
			"child_process import is forbidden",
		],
		[
			"re-export from node:child_process",
			'export { exec } from "node:child_process";\n',
			"node:child_process import is forbidden",
		],
	])("detects %s", async (_name, source, message) => {
		await expectViolation("no-dynamic-eval", { "scripts/unsafe.mjs": source }, message);
	});
});

describe("frozen-lockfile (M-2)", () => {
	test.each([
		["unfrozen pnpm install", "pnpm install"],
		["pnpm i", "pnpm i"],
		["recursive pnpm install", "pnpm -r install"],
		["explicitly disabled frozen lockfile", "pnpm install --frozen-lockfile=false"],
		["negated frozen lockfile", "pnpm install --no-frozen-lockfile"],
		["frozen lockfile overridden later", "pnpm install --frozen-lockfile --no-frozen-lockfile"],
		["npm install", "npm install"],
		["npm i", "npm i"],
		["npm ci", "npm ci"],
		["bare yarn", "yarn"],
		["yarn install", "yarn install --immutable"],
		["bun install", "bun install"],
		["chained install", "mise run setup && pnpm install"],
		["block scalar install", "|\n          echo start\n          pnpm install"],
	])("rejects %s in a workflow", async (_name, run) => {
		await expectViolation(
			"frozen-lockfile",
			{ ".github/workflows/ci.yml": workflow(run), "mise.toml": FROZEN_MISE },
			"frozen lockfile",
		);
	});

	test("rejects unfrozen installs in .yaml workflows", async () => {
		await expectViolation(
			"frozen-lockfile",
			{ ".github/workflows/deploy.yaml": workflow("npm ci"), "mise.toml": FROZEN_MISE },
			"deploy.yaml",
		);
	});

	test("accepts mise run setup and frozen pnpm installs and scans workflows plus mise.toml", async () => {
		const root = await fixture({
			".github/workflows/ci.yml": workflow("mise run setup"),
			".github/workflows/release.yaml": workflow("pnpm install --frozen-lockfile"),
			"mise.toml": FROZEN_MISE,
		});
		await expect(run(root, "frozen-lockfile")).resolves.toMatchObject({
			reports: [{ fileCount: 3, violations: [] }],
		});
	});

	test("ignores install words outside run steps", async () => {
		const root = await fixture({
			".github/workflows/ci.yml":
				"permissions:\n  contents: read\njobs:\n  gate:\n    steps:\n      - name: pnpm install via mise\n        run: mise run setup\n",
			"mise.toml": FROZEN_MISE,
		});
		await expect(run(root, "frozen-lockfile")).resolves.toBeDefined();
	});

	test.each([
		["missing setup task", '[tasks.gate]\nrun = "pnpm install --frozen-lockfile"\n', "setup task"],
		["unfrozen setup task", '[tasks.setup]\nrun = "pnpm install"\n', "frozen lockfile"],
		[
			"setup task without an install",
			'[tasks.setup]\nrun = "git config core.hooksPath .githooks"\n',
			"setup task",
		],
		[
			"setup task that disables the frozen lockfile",
			'[tasks.setup]\nrun = ["pnpm install --frozen-lockfile=false"]\n',
			"frozen lockfile",
		],
	])("rejects mise.toml with %s", async (_name, mise, message) => {
		await expectViolation(
			"frozen-lockfile",
			{ ".github/workflows/ci.yml": workflow("mise run setup"), "mise.toml": mise },
			message,
		);
	});

	test("rejects a repository whose mise.toml is missing", async () => {
		await expectViolation(
			"frozen-lockfile",
			{ ".github/workflows/ci.yml": workflow("mise run setup") },
			"mise.toml",
		);
	});
});

describe("actions-pinned (M-3)", () => {
	test.each([
		[
			"workflow-level write-all",
			`permissions: write-all\njobs:\n  gate:\n    steps:\n      - uses: actions/checkout@${SHA}\n`,
			"write-all",
		],
		[
			"a workflow-level write scope",
			`permissions:\n  contents: write\njobs:\n  gate:\n    steps:\n      - uses: actions/checkout@${SHA}\n`,
			"contents: write",
		],
		[
			"a job-level write scope",
			`jobs:\n  gate:\n    permissions:\n      contents: read\n      pull-requests: write\n    steps:\n      - uses: actions/checkout@${SHA}\n`,
			"pull-requests: write",
		],
		[
			"a job-level write-all",
			`jobs:\n  gate:\n    permissions: "write-all"\n    steps: []\n`,
			"write-all",
		],
		[
			"a flow-style write scope",
			`permissions: { contents: write }\njobs:\n  gate:\n    steps: []\n`,
			"contents: write",
		],
	])("rejects %s", async (_name, source, message) => {
		await expectViolation("actions-pinned", { ".github/workflows/ci.yml": source }, message);
	});

	test("rejects an unpinned uses in a .yaml workflow", async () => {
		await expectViolation(
			"actions-pinned",
			{
				".github/workflows/deploy.yaml":
					"permissions:\n  contents: read\njobs:\n  deploy:\n    steps:\n      - uses: actions/checkout@v4\n",
			},
			"deploy.yaml:6: uses must pin a 40-character commit SHA",
		);
	});

	test("accepts read-only permissions with pinned actions", async () => {
		const root = await fixture({
			".github/workflows/ci.yml": `permissions:\n  contents: read\njobs:\n  gate:\n    steps:\n      - uses: actions/checkout@${SHA} # v7\n`,
			".github/workflows/nightly.yaml": `jobs:\n  gate:\n    permissions:\n      contents: read\n    steps:\n      - uses: actions/checkout@${SHA}\n`,
		});
		await expect(run(root, "actions-pinned")).resolves.toMatchObject({
			reports: [{ fileCount: 2, violations: [] }],
		});
	});
});

describe("actions-pinned: local reusable workflows", () => {
	test("accepts a call to a workflow of the same repository but not a remote one without a SHA", async () => {
		const root = await fixture({
			".github/workflows/ci.yml": `permissions:\n  contents: read\njobs:\n  lab:\n    uses: $/.github/workflows/lab-ci.yml\n`,
			".github/workflows/old.yml": `permissions:\n  contents: read\njobs:\n  lab:\n    uses: ./.github/workflows/lab-ci.yml\n`,
		});
		await expect(run(root, "actions-pinned")).resolves.toMatchObject({
			reports: [{ fileCount: 2, violations: [] }],
		});
		await expectViolation(
			"actions-pinned",
			{
				".github/workflows/ci.yml":
					"permissions:\n  contents: read\njobs:\n  lab:\n    uses: octo/repo/.github/workflows/x.yml@main\n",
			},
			"uses must pin a 40-character commit SHA",
		);
	});
});

describe("actions-pinned: the CodeQL write exception", () => {
	const codeql = (scope) =>
		`permissions: {}\njobs:\n  analyze:\n    permissions:\n      contents: read\n      ${scope}: write\n    steps:\n      - uses: actions/checkout@${SHA}\n`;

	test("accepts security-events: write in codeql.yml only", async () => {
		const root = await fixture({ ".github/workflows/codeql.yml": codeql("security-events") });
		await expect(run(root, "actions-pinned")).resolves.toMatchObject({
			reports: [{ fileCount: 1, violations: [] }],
		});
	});

	test("rejects security-events: write in any other workflow", async () => {
		await expectViolation(
			"actions-pinned",
			{ ".github/workflows/ci.yml": codeql("security-events") },
			"security-events: write is forbidden",
		);
	});

	test("rejects every other write scope in codeql.yml", async () => {
		await expectViolation(
			"actions-pinned",
			{ ".github/workflows/codeql.yml": codeql("contents") },
			"contents: write is forbidden",
		);
	});
});

describe("lexer (M-5)", () => {
	test("scans code inside template substitutions", async () => {
		await expectViolation(
			"no-dynamic-eval",
			{ "scripts/unsafe.mjs": "const value = `$" + "{eval(src)}`;\n" },
			"dynamic eval is forbidden",
		);
	});

	test("scans identifiers in template substitutions passed to a logger", async () => {
		await expectViolation(
			"no-sensitive-logging",
			{ "apps/web/src/log.ts": "console.log(`p=$" + "{prompt}`);\n" },
			"sensitive identifier prompt",
		);
	});

	test("scans nested templates and object literals inside substitutions", async () => {
		await expectViolation(
			"no-dynamic-eval",
			{
				"scripts/unsafe.mjs":
					"const value = `a $" +
					"{`b $" +
					"{ { k: 1 }.k } c`} d $" +
					"{eval(src)}`;\nconst safe = `}`;\n",
			},
			"scripts/unsafe.mjs:1: dynamic eval is forbidden",
		);
	});

	test.each([
		["after +", 'const ok = x + /"/.test(y);\n'],
		["after ===", 'const ok = x === /"/.test(y);\n'],
		["after ??", 'const ok = x ?? /"/.test(y);\n'],
		["after typeof", 'const ok = typeof /"/;\n'],
		["after }", 'if (x) {} /"/.test(y);\n'],
	])("recognizes a regex literal %s", async (_name, source) => {
		await expectViolation(
			"no-dynamic-eval",
			// Same line on purpose: a misread regex opens a string that swallows the import.
			{ "scripts/unsafe.mjs": `${source.trimEnd()} import cp from "node:child_process";\n` },
			"node:child_process import is forbidden",
		);
	});

	test("keeps division after identifiers, closing parentheses, and postfix operators", async () => {
		const root = await fixture({
			"scripts/safe.mjs": [
				"const a = total / count / 2;",
				"const b = (a + 1) / 2;",
				"let c = 0;",
				"c++ / 2;",
				'const d = "eval(source)";',
				"export { a, b, c, d };",
			].join("\n"),
		});
		await expect(run(root, "no-dynamic-eval")).resolves.toBeDefined();
	});
});

describe("no-sensitive-logging (M-6)", () => {
	test.each([
		"prompt",
		"messages",
		"input",
		"apiKey",
		"userPrompt",
		"toolInput",
		"api_key",
		"OPENAI_API_KEY",
		"promptText",
	])("flags %s", async (identifier) => {
		await expectViolation(
			"no-sensitive-logging",
			{ "apps/web/src/log.ts": `console.info(${identifier});\n` },
			`sensitive identifier ${identifier}`,
		);
	});

	test("allows numeric metadata such as token counts and schema names", async () => {
		const root = await fixture({
			"apps/web/src/log.ts": [
				"console.info(usage.inputTokens, usage.promptTokens);",
				"logger.debug(inputSchema, messagesCount, promptTokenCount);",
				"console.error(error.message);",
			].join("\n"),
		});
		await expect(run(root, "no-sensitive-logging")).resolves.toBeDefined();
	});

	test("allows a count property of a sensitive value (review N-6)", async () => {
		const root = await fixture({
			"apps/web/src/log.ts": "console.info(messages.length, prompt?.length, inputs.size);\n",
		});
		await expect(run(root, "no-sensitive-logging")).resolves.toBeDefined();
	});

	test.each([
		["messages.map((message) => message.text)", "messages"],
		["messages[0]", "messages"],
		["prompt.text", "prompt"],
	])("still flags %s", async (argument, identifier) => {
		await expectViolation(
			"no-sensitive-logging",
			{ "apps/web/src/log.ts": `console.info(${argument});\n` },
			`sensitive identifier ${identifier}`,
		);
	});
});

describe("W2/W3 rule evasions (M-13)", () => {
	test.each([
		["namespace import", 'import * as ai from "ai";\nai.generateObject({});\n', "generateObject"],
		[
			"optional namespace access",
			'import * as sdk from "ai";\nsdk?.streamObject({});\n',
			"streamObject",
		],
		[
			"aliased named import",
			'import { generateObject as g } from "ai";\ng({});\n',
			"generateObject",
		],
		[
			"dynamic import",
			'const { streamObject } = await import("ai");\nstreamObject({});\n',
			"streamObject",
		],
	])("no-deprecated-object-api detects %s", async (_name, source, message) => {
		await expectViolation("no-deprecated-object-api", { "apps/web/src/route.ts": source }, message);
	});

	test("no-deprecated-object-api ignores unrelated generateObject helpers", async () => {
		const root = await fixture({
			"apps/web/src/route.ts":
				'import { streamText } from "ai";\nimport * as local from "./local";\nlocal.generateObject();\n',
		});
		await expect(run(root, "no-deprecated-object-api")).resolves.toBeDefined();
	});

	test.each([
		["aliased import", 'import { ToolLoopAgent as A } from "ai";\nconst agent = new A({});\n'],
		["namespace import", 'import * as ai from "ai";\nconst agent = new ai.ToolLoopAgent({});\n'],
	])("guarded-agent-only detects %s", async (_name, source) => {
		await expectViolation(
			"guarded-agent-only",
			{ "packages/feature/src/agent.ts": source },
			"ToolLoopAgent must be guarded",
		);
	});

	test.each([
		[
			"the Experimental_Agent alias",
			'import { Experimental_Agent } from "ai";\nconst agent = new Experimental_Agent({});\n',
		],
		[
			"an aliased Experimental_Agent",
			'import { Experimental_Agent as A } from "ai";\nconst agent = new A({});\n',
		],
		[
			"a namespace Experimental_Agent",
			'import * as ai from "ai";\nconst agent = new ai.Experimental_Agent({});\n',
		],
	])("guarded-agent-only detects %s", async (_name, source) => {
		await expectViolation(
			"guarded-agent-only",
			{ "packages/feature/src/agent.ts": source },
			"ToolLoopAgent must be guarded",
		);
	});

	test("tool-risk-declared checks calls with type arguments", async () => {
		await expectViolation(
			"tool-risk-declared",
			{
				"packages/ai-core/src/aci/tool.ts":
					"defineAciTool<Input, Output<Map<string, number>>>({ description: 'x' });\n",
			},
			"defineAciTool call must declare risk",
		);
	});

	test("tool-risk-declared accepts explicit, shorthand, and generic declarations", async () => {
		const root = await fixture({
			"packages/ai-core/src/aci/tool.ts": [
				'defineAciTool({ description: "a", risk: "read-only" });',
				'defineAciTool({ risk, description: "b" });',
				'defineAciTool({ description: "c", risk });',
				'defineAciTool<Input, Output<Map<string, number>>>({ risk: "write" });',
			].join("\n"),
		});
		await expect(run(root, "tool-risk-declared")).resolves.toMatchObject({
			reports: [{ violations: [] }],
		});
	});
});

describe("--only parsing (L-1)", () => {
	test.each([[[","]], [[" , "]], [[""]]])("rejects an empty selection %j", (values) => {
		expect(() => parseArgs(["--only", ...values])).toThrow("Usage");
	});

	test("rejects unknown rule names", () => {
		expect(() => parseArgs(["--only", "no-dynamic-eval,nope"])).toThrow("Unknown repository rule");
	});

	test("rejects an empty rule list passed to checkRepoRules", async () => {
		const root = await fixture({ "scripts/safe.mjs": "export {};\n" });
		await expect(checkRepoRules({ root, only: [] })).rejects.toThrow("No repository rules");
	});
});

describe("allow-builds-reasoned (L-3)", () => {
	test.each([
		["flow mapping", "allowBuilds: { esbuild: true }\n"],
		["flow sequence", "allowBuilds: [esbuild]\n"],
		["block sequence", "allowBuilds:\n  # reason\n  - esbuild\n"],
		["nested mapping", "allowBuilds:\n  # reason\n  esbuild:\n    enabled: true\n"],
		[
			"mixed indentation",
			"allowBuilds:\n  # reason\n  esbuild: true\n    # reason\n    sharp: true\n",
		],
	])("rejects the unsupported %s format", async (_name, source) => {
		await expectViolation(
			"allow-builds-reasoned",
			{ "pnpm-workspace.yaml": source },
			"unsupported allowBuilds format",
		);
	});

	test("parses four-space block entries", async () => {
		await expectViolation(
			"allow-builds-reasoned",
			{
				"pnpm-workspace.yaml":
					"allowBuilds:\n    # esbuild ships a native binary.\n    esbuild: true\n    sharp: true\n",
			},
			"pnpm-workspace.yaml:4: allowBuilds entry needs an immediate reason comment",
		);
	});

	test("accepts reasoned block entries at any consistent indentation", async () => {
		const root = await fixture({
			"pnpm-workspace.yaml":
				'packages:\n  - "apps/*"\nallowBuilds:\n    # esbuild ships a native binary.\n    esbuild: true\n    # Biome needs no lifecycle script.\n    "@biomejs/biome": false\noverrides: {}\n',
		});
		await expect(run(root, "allow-builds-reasoned")).resolves.toBeDefined();
	});
});

describe("generated directories (L-4)", () => {
	test("skips generated directories during the walk", async () => {
		const root = await fixture({
			"apps/web/.next/x.ts": "eval(source);\n",
			"packages/x/dist/y.ts": "eval(source);\n",
			"packages/x/node_modules/z/index.mjs": "eval(source);\n",
			"packages/x/coverage/c.ts": "eval(source);\n",
			"packages/x/src/safe.ts": "export {};\n",
		});
		await expect(run(root, "no-dynamic-eval")).resolves.toMatchObject({
			reports: [{ fileCount: 1, violations: [] }],
		});
	});
});

describe("workflow-no-agent-loop", () => {
	test.each([
		["a relative import", 'import { createGuardedAgent } from "../agents";\n'],
		["a relative sub-path import", 'import { x } from "../agents/guarded-agent";\n'],
		["a deeper relative import", 'export { x } from "../../agents/index";\n'],
		[
			"a package sub-path import",
			'import { createGuardedAgent } from "@platform/ai-core/agents";\n',
		],
		[
			"a package sub-path import below the entry",
			'import { x } from "@platform/ai-core/agents/guarded";\n',
		],
		["a type-only import", 'import type { GuardedAgent } from "../agents";\n'],
		["a side-effect import", 'import "../agents";\n'],
		["a dynamic import", 'const agents = await import("../agents");\n'],
		[
			"the ToolLoopAgent identifier",
			'import { ToolLoopAgent } from "ai";\nexport { ToolLoopAgent };\n',
		],
		[
			"a namespace use of ToolLoopAgent",
			'import * as ai from "ai";\nconst agent = ai.ToolLoopAgent;\n',
		],
		["ToolLoopAgent as a type", "let agent: ToolLoopAgent | undefined;\n"],
		[
			"the Experimental_Agent alias of ai",
			'import { Experimental_Agent } from "ai";\nnew Experimental_Agent({});\n',
		],
		[
			"a string-indexed ai namespace",
			'import * as ai from "ai";\nconst agent = new ai["ToolLoopAgent"]({});\n',
		],
		[
			"a string-indexed Experimental_Agent",
			'import * as ai from "ai";\nconst agent = ai["Experimental_Agent"];\n',
		],
	])("detects %s in workflows/", async (_name, source) => {
		await expectViolation(
			"workflow-no-agent-loop",
			{ "packages/ai-core/src/workflows/routing.ts": source },
			"workflows and patterns must not use the agent loop",
		);
	});

	test("also scans patterns/ and reports the file and line", async () => {
		const root = await fixture({
			"packages/ai-core/src/patterns/reflection.ts": 'export {};\nimport { x } from "../agents";\n',
		});
		const error = await run(root, "workflow-no-agent-loop").catch((rejection) => rejection);
		expect(error.result.reports[0].violations).toEqual([
			expect.stringContaining("packages/ai-core/src/patterns/reflection.ts:2:"),
		]);
	});

	test("scans test files in those directories as well", async () => {
		await expectViolation(
			"workflow-no-agent-loop",
			{ "packages/ai-core/src/workflows/routing.test.ts": "new ToolLoopAgent({});\n" },
			"workflows and patterns must not use the agent loop",
		);
	});

	test("allows the agent loop in patterns/role-based-cooperation.ts only", async () => {
		const root = await fixture({
			"packages/ai-core/src/patterns/role-based-cooperation.ts":
				'import { createGuardedAgent } from "../agents";\nexport { createGuardedAgent };\n',
			"packages/ai-core/src/patterns/reflection.ts": "export {};\n",
			"packages/ai-core/src/workflows/routing.ts": "export {};\n",
		});
		await expect(run(root, "workflow-no-agent-loop")).resolves.toMatchObject({
			reports: [{ rule: "workflow-no-agent-loop", fileCount: 3, violations: [] }],
		});
		await expectViolation(
			"workflow-no-agent-loop",
			{
				"packages/ai-core/src/workflows/role-based-cooperation.ts": 'import "../agents";\n',
			},
			"workflows and patterns must not use the agent loop",
		);
	});

	test("does not flag other agent-named modules, strings, or comments", async () => {
		const root = await fixture({
			"packages/ai-core/src/workflows/safe.ts": [
				'import { agentLabel } from "./agents-label";',
				'import { chat } from "../models";',
				'const note = "../agents ToolLoopAgent";',
				"// import { x } from '../agents'; ToolLoopAgent",
				"export { agentLabel, chat, note };",
			].join("\n"),
		});
		await expect(run(root, "workflow-no-agent-loop")).resolves.toMatchObject({
			reports: [{ fileCount: 1, violations: [] }],
		});
	});

	test("fails when neither directory has a file to scan", async () => {
		const root = await fixture({ "packages/ai-core/src/rag/a.ts": "export {};\n" });
		await expect(run(root, "workflow-no-agent-loop")).rejects.toThrow(
			"workflow-no-agent-loop: scanned 0 FILES",
		);
	});

	test("prints the scanned FILE count", async () => {
		const root = await fixture({
			"packages/ai-core/src/workflows/a.ts": "export {};\n",
			"packages/ai-core/src/patterns/b.ts": "export {};\n",
			"packages/ai-core/src/rag/c.ts": "export {};\n",
		});
		const result = await run(root, "workflow-no-agent-loop");
		expect(result.output).toBe("workflow-no-agent-loop: scanned 2 FILES");
	});
});

describe("no-sql-raw", () => {
	test.each([
		["a direct call", 'import { sql } from "drizzle-orm";\nsql.raw(text);\n'],
		["an optional call", 'import { sql } from "drizzle-orm";\nsql?.raw(text);\n'],
		["an aliased import", 'import { sql as q } from "drizzle-orm";\nq.raw(text);\n'],
		["a namespace import", 'import * as d from "drizzle-orm";\nd.sql.raw(text);\n'],
		["a bracket access", 'import { sql } from "drizzle-orm";\nsql["raw"](text);\n'],
		["an optional bracket access", 'sql?.["raw"](text);\n'],
		["a parenthesized object", "(sql).raw(text);\n"],
		["a destructured raw", "const { raw } = sql;\nraw(text);\n"],
		["a destructured raw with a rename", "const { raw: unsafeText, other } = sql;\n"],
		["an alias of sql", "const builder = sql;\nbuilder.raw(text);\n"],
		[
			"an alias of the drizzle namespace sql",
			'import * as d from "drizzle-orm";\nconst s = d.sql;\ns.raw(text);\n',
		],
		["postgres.js unsafe", 'const rows = await sql.unsafe("select " + text);\n'],
		[
			"a call inside a template placeholder",
			// Built in pieces so the source file itself holds no `${` inside a plain string.
			`const query = sql\`select $${"{"}sql.raw(column)}\`;\n`,
		],
	])("detects %s", async (_name, source) => {
		await expectViolation(
			"no-sql-raw",
			{ "packages/ai-core/src/rag/store.ts": source },
			"is forbidden",
		);
	});

	test("allows sql.raw in rag/db/migrate.ts only", async () => {
		const root = await fixture({
			"packages/ai-core/src/rag/db/migrate.ts": "sql.raw(statement);\n",
			"packages/ai-core/src/rag/store.ts": "export {};\n",
		});
		await expect(run(root, "no-sql-raw")).resolves.toMatchObject({
			reports: [{ rule: "no-sql-raw", fileCount: 2, violations: [] }],
		});
		await expectViolation(
			"no-sql-raw",
			{ "packages/ai-core/src/rag/db/other.ts": "sql.raw(statement);\n" },
			"sql.raw is forbidden",
		);
	});

	test("does not flag String.raw, other raw members, strings, or comments", async () => {
		const root = await fixture({
			"packages/ai-core/src/rag/safe.ts": [
				"const path = String.raw`a\\b`;",
				"const raw = response.raw;",
				"const note = 'sql.raw(x)';",
				"// sql.raw(x)",
				"export { path, raw, note };",
			].join("\n"),
		});
		await expect(run(root, "no-sql-raw")).resolves.toMatchObject({
			reports: [{ fileCount: 1, violations: [] }],
		});
	});

	test("does not flag raw or unsafe on objects that are not sql", async () => {
		const root = await fixture({
			"packages/ai-core/src/rag/other.ts": [
				"const { raw } = response;",
				"const { unsafe: flag } = options;",
				"const alias = response;",
				"alias.raw(x);",
				"policy.unsafe(x);",
				'import { raw as rawText } from "./text";',
				"export { raw, flag, rawText };",
			].join("\n"),
		});
		await expect(run(root, "no-sql-raw")).resolves.toMatchObject({
			reports: [{ fileCount: 1, violations: [] }],
		});
	});

	test("reports the file and line of the violation", async () => {
		const root = await fixture({
			"packages/ai-core/src/rag/store.ts": "export {};\nsql.raw(x);\n",
		});
		const error = await run(root, "no-sql-raw").catch((rejection) => rejection);
		expect(error.result.reports[0].violations).toEqual([
			"packages/ai-core/src/rag/store.ts:2: sql.raw is forbidden",
		]);
	});

	test("scans only ai-core source files", async () => {
		const root = await fixture({
			"packages/ai-core/src/rag/a.ts": "export {};\n",
			"apps/web/lib/b.ts": "sql.raw(x);\n",
			"packages/ai-core/fixtures/c.ts": "sql.raw(x);\n",
		});
		await expect(run(root, "no-sql-raw")).resolves.toMatchObject({
			reports: [{ fileCount: 1, violations: [] }],
		});
	});

	test("fails when ai-core has no source to scan", async () => {
		const root = await fixture({ "README.md": "empty\n" });
		await expect(run(root, "no-sql-raw")).rejects.toThrow("no-sql-raw: scanned 0 FILES");
	});
});

describe("workflow-no-agent-loop: M3 files", () => {
	const MESSAGE = "workflows and patterns must not use the agent loop";

	test.each([
		"packages/ai-core/src/helpdesk/planner.ts",
		"packages/ai-core/src/helpdesk/replanner.ts",
		"packages/ai-core/src/helpdesk/helpdesk.ts",
		"packages/ai-core/src/requirements/interview.ts",
		"packages/ai-core/src/requirements/personas.ts",
		"packages/ai-core/src/marketing/council.ts",
		"packages/ai-core/src/marketing/moderator.ts",
		"packages/ai-core/src/marketing/profile.ts",
		"packages/ai-core/src/marketing/recommend.ts",
		"packages/ai-core/src/harness/run-harness.ts",
		"packages/ai-core/src/evals/runner.ts",
		"packages/ai-core/src/evals/graders.ts",
		"packages/ai-core/src/evals/history.ts",
	])("detects the agent loop in %s", async (file) => {
		await expectViolation(
			"workflow-no-agent-loop",
			{
				"packages/ai-core/src/workflows/routing.ts": "export {};\n",
				[file]: 'import { ToolLoopAgent } from "ai";\nexport { ToolLoopAgent };\n',
			},
			MESSAGE,
		);
		await expectViolation(
			"workflow-no-agent-loop",
			{
				"packages/ai-core/src/workflows/routing.ts": "export {};\n",
				[file]: 'import { createGuardedAgent } from "../agents";\n',
			},
			MESSAGE,
		);
	});

	test("does not scan the other files of those areas, where the agent loop is allowed", async () => {
		const root = await fixture({
			"packages/ai-core/src/workflows/routing.ts": "export {};\n",
			"packages/ai-core/src/helpdesk/run-helpdesk.ts":
				'import { createGuardedAgent } from "../agents";\n',
			"packages/ai-core/src/marketing/agents.ts":
				'import { createGuardedAgent } from "../agents";\n',
			// These build the harness's agents, so only the control around them is scanned.
			"packages/ai-core/src/harness/initializer.ts":
				'import { createGuardedAgent } from "../agents";\n',
			"packages/ai-core/src/harness/worker.ts": 'import { createGuardedAgent } from "../agents";\n',
		});
		await expect(run(root, "workflow-no-agent-loop")).resolves.toMatchObject({
			reports: [{ fileCount: 1, violations: [] }],
		});
	});

	test("scans only the listed files that exist and counts them", async () => {
		const root = await fixture({
			"packages/ai-core/src/workflows/a.ts": "export {};\n",
			"packages/ai-core/src/helpdesk/planner.ts": "export {};\n",
			"packages/ai-core/src/marketing/moderator.ts": "export {};\n",
		});
		const result = await run(root, "workflow-no-agent-loop");
		expect(result.output).toBe("workflow-no-agent-loop: scanned 3 FILES");
	});

	test("scans the listed files even when workflows/ and patterns/ are empty", async () => {
		const root = await fixture({ "packages/ai-core/src/helpdesk/planner.ts": "export {};\n" });
		await expect(run(root, "workflow-no-agent-loop")).resolves.toMatchObject({
			reports: [{ fileCount: 1, violations: [] }],
		});
	});
});

describe("workflow-no-agent-loop: files that only read the agents' types", () => {
	const RULE = "workflow-no-agent-loop";
	const MESSAGE = "workflows and patterns must not use the agent loop";
	const READERS = [
		"packages/ai-core/src/harness/run-harness.ts",
		"packages/ai-core/src/evals/runner.ts",
		"packages/ai-core/src/evals/graders.ts",
		"packages/ai-core/src/evals/history.ts",
	];

	async function expectAllowed(file, source) {
		const root = await fixture({ [file]: source });
		await expect(run(root, RULE)).resolves.toMatchObject({
			reports: [{ rule: RULE, fileCount: 1, violations: [] }],
		});
	}

	describe.each(READERS)("%s", (file) => {
		test.each([
			["a type-only import", 'import type { LoopLimits, StopReason } from "../agents";\n'],
			["a type-only import below the entry", 'import type { A } from "../agents/guarded-agent";\n'],
			["a type-only namespace import", 'import type * as agents from "../agents";\n'],
			["a type-only default import", 'import type agents from "../agents";\n'],
			["the stop reasons", 'import { STOP_REASONS } from "../agents/stop-reason";\n'],
			[
				"the stop reasons with a type",
				'import { deriveStopReason, type StopReason } from "../agents/stop-reason";\n',
			],
			["a namespace of the stop reasons", 'import * as r from "../agents/stop-reason";\n'],
			["a side-effect import of the stop reasons", 'import "../agents/stop-reason";\n'],
			[
				"a dynamic import of the stop reasons",
				'const r = await import("../agents/stop-reason");\n',
			],
		])("may have %s", async (_name, source) => {
			await expectAllowed(file, source);
		});

		test.each([
			["a value import", 'import { createGuardedAgent } from "../agents";\n'],
			[
				"a value import below the entry",
				'import { createGuardedAgent } from "../agents/guarded-agent";\n',
			],
			[
				"a value beside a type",
				'import { type LoopLimits, createGuardedAgent } from "../agents";\n',
			],
			// The compiler keeps `import {} from "../agents"` for these, which loads the module.
			["an inline type specifier", 'import { type LoopLimits } from "../agents";\n'],
			["only inline type specifiers", 'import { type A, type B } from "../agents";\n'],
			["an empty import", 'import {} from "../agents";\n'],
			["a default import", 'import agents from "../agents";\n'],
			["a default import named type", 'import type from "../agents";\n'],
			["a default import named type beside a value", 'import type, { a } from "../agents";\n'],
			["a namespace import", 'import * as agents from "../agents";\n'],
			["a dynamic import", 'const agents = await import("../agents");\n'],
			["a require call", 'const agents = require("../agents");\n'],
			["a side-effect import", 'import "../agents";\n'],
			["a value re-export", 'export { createGuardedAgent } from "../agents";\n'],
			["a star re-export", 'export * from "../agents";\n'],
			["a type re-export", 'export type { StopReason } from "../agents";\n'],
			[
				"a re-export of the stop reasons",
				'export { STOP_REASONS } from "../agents/stop-reason";\n',
			],
			["a look-alike module", 'import { x } from "../agents/stop-reason-x";\n'],
			["a module below stop-reason", 'import { x } from "../agents/stop-reason/loop";\n'],
			["a path that leaves stop-reason", 'import { x } from "../agents/stop-reason/../guarded";\n'],
			["another directory's stop-reason", 'import { x } from "../x/agents/stop-reason";\n'],
			["the package entry", 'import { x } from "@platform/ai-core/agents";\n'],
			["a package sub-path", 'import { x } from "@platform/ai-core/agents/stop-reason";\n'],
			["the loop class as a type", 'import type { ToolLoopAgent } from "../agents";\n'],
			["the loop class from ai", 'import type { ToolLoopAgent } from "ai";\n'],
			[
				"a value import after a type-only one",
				'import type { A } from "../agents";\nimport { b } from "../agents";\n',
			],
		])("must not have %s", async (_name, source) => {
			await expectViolation(RULE, { [file]: source }, MESSAGE);
		});
	});

	test("reports only the line that brings in a value", async () => {
		const root = await fixture({
			[READERS[0]]:
				'import type { LoopLimits } from "../agents";\nimport { createGuardedAgent } from "../agents";\n',
		});
		const error = await run(root, RULE).catch((rejection) => rejection);
		expect(error.result.reports[0].violations).toEqual([`${READERS[0]}:2: ${MESSAGE}`]);
	});

	test.each([
		"packages/ai-core/src/workflows/routing.ts",
		"packages/ai-core/src/patterns/reflection.ts",
		"packages/ai-core/src/helpdesk/planner.ts",
		"packages/ai-core/src/marketing/council.ts",
	])("gives no such allowance to %s", async (file) => {
		for (const source of [
			'import type { LoopLimits } from "../agents";\n',
			'import { STOP_REASONS } from "../agents/stop-reason";\n',
		]) {
			await expectViolation(
				RULE,
				{ "packages/ai-core/src/workflows/demos.ts": "export {};\n", [file]: source },
				MESSAGE,
			);
		}
	});
});

describe("mcp-import-scope", () => {
	const MESSAGE = "@ai-sdk/mcp may be imported only inside packages/ai-core/src/mcp/";

	test.each([
		["a static import", 'import { createMCPClient } from "@ai-sdk/mcp";\n'],
		["a type-only import", 'import type { MCPClient } from "@ai-sdk/mcp";\n'],
		["a re-export", 'export { createMCPClient } from "@ai-sdk/mcp";\n'],
		["a sub-path import", 'import { x } from "@ai-sdk/mcp/mcp-stdio";\n'],
		["a side-effect import", 'import "@ai-sdk/mcp";\n'],
		["a dynamic import", 'const mod = await import("@ai-sdk/mcp");\n'],
		["a require call", 'const mod = require("@ai-sdk/mcp");\n'],
	])("detects %s outside mcp/", async (_name, source) => {
		await expectViolation(
			"mcp-import-scope",
			{
				"packages/ai-core/src/mcp/client.ts": "export {};\n",
				"packages/ai-core/src/agents/x.ts": source,
			},
			MESSAGE,
		);
	});

	test.each([
		"apps/web/lib/server/mcp.ts",
		"packages/ai-core/src/files/server.ts",
		"packages/ai-core/src/mcpish/client.ts",
		"packages/eval-suite/tests/x.test.ts",
	])("detects the import in %s", async (file) => {
		await expectViolation(
			"mcp-import-scope",
			{ [file]: 'import { createMCPClient } from "@ai-sdk/mcp";\n' },
			MESSAGE,
		);
	});

	test("allows the import anywhere inside packages/ai-core/src/mcp/, tests included", async () => {
		const root = await fixture({
			"packages/ai-core/src/mcp/client.ts": 'import { createMCPClient } from "@ai-sdk/mcp";\n',
			"packages/ai-core/src/mcp/stdio/transport.ts": 'import { x } from "@ai-sdk/mcp/mcp-stdio";\n',
			"packages/ai-core/src/mcp/client.test.ts": 'import type { MCPClient } from "@ai-sdk/mcp";\n',
			"apps/web/lib/server/platform.ts":
				'import { createMcpRegistry } from "@platform/ai-core/mcp";\n',
		});
		await expect(run(root, "mcp-import-scope")).resolves.toMatchObject({
			reports: [{ rule: "mcp-import-scope", fileCount: 4, violations: [] }],
		});
	});

	test("does not flag similar package names, strings, or comments", async () => {
		const root = await fixture({
			"packages/ai-core/src/agents/safe.ts": [
				'import { a } from "@ai-sdk/mcp-extras";',
				'import { b } from "@ai-sdk/anthropic";',
				'const note = "@ai-sdk/mcp";',
				'// import { c } from "@ai-sdk/mcp";',
				"export { a, b, note };",
			].join("\n"),
		});
		await expect(run(root, "mcp-import-scope")).resolves.toMatchObject({
			reports: [{ fileCount: 1, violations: [] }],
		});
	});

	test("reports the file and line", async () => {
		const root = await fixture({
			"apps/web/lib/a.ts": 'export {};\nimport { x } from "@ai-sdk/mcp";\n',
		});
		const error = await run(root, "mcp-import-scope").catch((rejection) => rejection);
		expect(error.result.reports[0].violations).toEqual([
			expect.stringContaining("apps/web/lib/a.ts:2:"),
		]);
	});

	test("fails when there is no code to scan", async () => {
		const root = await fixture({ "README.md": "empty\n" });
		await expect(run(root, "mcp-import-scope")).rejects.toThrow(
			"mcp-import-scope: scanned 0 FILES",
		);
	});
});

describe("import scope rules: indirect forms", () => {
	const DYNAMIC = "dynamic import/require needs a string literal specifier";

	test.each([
		["mcp-import-scope", "a template-literal import", "await import(`@ai-sdk/mcp`);\n", DYNAMIC],
		[
			"mcp-import-scope",
			"a variable specifier",
			"const name = 'x';\nawait import(name);\n",
			DYNAMIC,
		],
		[
			"mcp-import-scope",
			"a createRequire alias",
			'import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\nload("@ai-sdk/mcp");\n',
			"@ai-sdk/mcp may be imported only inside",
		],
		[
			"sandbox-import-scope",
			"a createRequire alias",
			'import { createRequire } from "node:module";\nconst r = createRequire(import.meta.url);\nr("@e2b/code-interpreter");\n',
			"@e2b/code-interpreter may be imported only in",
		],
		["sandbox-import-scope", "a variable specifier", "await import(name);\n", DYNAMIC],
	])("%s detects %s", async (rule, _name, source, message) => {
		await expectViolation(rule, { "packages/ai-core/src/analysis/a.ts": source }, message);
	});

	test.each([
		["packages/ai-core/src/agents/d.mjs", 'import { x } from "@ai-sdk/mcp";\n'],
		["packages/ai-core/src/agents/e.js", 'const x = require("@ai-sdk/mcp");\n'],
		["scripts/seed.ts", 'import { x } from "@ai-sdk/mcp";\n'],
		["tooling/vitest/x.mts", 'import { x } from "@ai-sdk/mcp";\n'],
	])("mcp-import-scope scans %s", async (file, source) => {
		await expectViolation(
			"mcp-import-scope",
			{ [file]: source },
			"@ai-sdk/mcp may be imported only inside",
		);
	});

	test("allows a createRequire alias for other packages and literal dynamic imports", async () => {
		const root = await fixture({
			"packages/ai-core/src/agents/ok.ts":
				'import { createRequire } from "node:module";\nconst r = createRequire(import.meta.url);\nr("zod");\nawait import("zod");\n',
		});
		await expect(run(root, "mcp-import-scope")).resolves.toMatchObject({
			reports: [{ fileCount: 1, violations: [] }],
		});
	});

	test("does not apply the dynamic-specifier ban inside the allowed places", async () => {
		const mcp = await fixture({ "packages/ai-core/src/mcp/loader.ts": "await import(name);\n" });
		await expect(run(mcp, "mcp-import-scope")).resolves.toMatchObject({
			reports: [{ violations: [] }],
		});
		const e2b = await fixture({ "packages/ai-core/src/sandbox/e2b.ts": "await import(name);\n" });
		await expect(run(e2b, "sandbox-import-scope")).resolves.toMatchObject({
			reports: [{ violations: [] }],
		});
	});
});

describe("sandbox-import-scope", () => {
	const E2B_MESSAGE =
		"@e2b/code-interpreter may be imported only in packages/ai-core/src/sandbox/e2b.ts";
	const DOCKER_MESSAGE =
		"Docker socket access may appear only inside packages/ai-core/src/sandbox/docker/";

	test.each([
		["a static import", 'import { Sandbox } from "@e2b/code-interpreter";\n'],
		["a type-only import", 'import type { Sandbox } from "@e2b/code-interpreter";\n'],
		["a dynamic import", 'const sdk = await import("@e2b/code-interpreter");\n'],
		["a re-export", 'export { Sandbox } from "@e2b/code-interpreter";\n'],
	])("detects %s outside sandbox/e2b.ts", async (_name, source) => {
		await expectViolation(
			"sandbox-import-scope",
			{ "packages/ai-core/src/sandbox/mock.ts": source },
			E2B_MESSAGE,
		);
	});

	test("does not allow the e2b SDK in the e2b test or in other sandbox files", async () => {
		await expectViolation(
			"sandbox-import-scope",
			{
				"packages/ai-core/src/sandbox/e2b.test.ts":
					'import { Sandbox } from "@e2b/code-interpreter";\n',
			},
			E2B_MESSAGE,
		);
	});

	test.each([
		["a socketPath option", 'const options = { socketPath: "/var/run/docker.sock" };\n'],
		["a socketPath property read", "const path = agent.socketPath;\n"],
		["a docker.sock path string", 'const sock = "/var/run/docker.sock";\n'],
		["a macOS docker.sock path", 'const sock = ".docker/run/docker.sock";\n'],
	])("detects %s outside sandbox/docker/", async (_name, source) => {
		await expectViolation(
			"sandbox-import-scope",
			{ "packages/ai-core/src/analysis/run.ts": source },
			DOCKER_MESSAGE,
		);
	});

	test("allows the SDK in sandbox/e2b.ts and the socket in sandbox/docker/", async () => {
		const root = await fixture({
			"packages/ai-core/src/sandbox/e2b.ts": 'import { Sandbox } from "@e2b/code-interpreter";\n',
			"packages/ai-core/src/sandbox/docker/engine.ts":
				'import http from "node:http";\nconst options = { socketPath: "/var/run/docker.sock" };\n',
			"packages/ai-core/src/sandbox/docker/engine.test.ts":
				'const sock = "/var/run/docker.sock";\n',
			"packages/ai-core/src/ports/http.ts": 'import http from "node:http";\nexport { http };\n',
		});
		await expect(run(root, "sandbox-import-scope")).resolves.toMatchObject({
			reports: [{ rule: "sandbox-import-scope", fileCount: 4, violations: [] }],
		});
	});

	test("allows the test support that opens the Docker socket to the container suite", async () => {
		// The hermetic guard names the sockets it lets the container suite reach, and the skip helper
		// reads the probe's result; neither opens a connection. Other test files are still held to the rule.
		const root = await fixture({
			"tooling/vitest/network-guard.ts":
				'const paths = ["/var/run/docker.sock"];\nexport { paths };\n',
			"tooling/vitest/setup-hermetic.test.ts":
				'const sock = "/var/run/docker.sock";\nexport { sock };\n',
			"packages/ai-core/src/testing/container-only.ts": "export const s = result.socketPath;\n",
			"packages/ai-core/src/testing/container-only.test.ts":
				'export const s = { socketPath: "/s.sock" };\n',
		});
		await expect(run(root, "sandbox-import-scope")).resolves.toMatchObject({
			reports: [{ rule: "sandbox-import-scope", fileCount: 4, violations: [] }],
		});
	});

	test("still flags the socket in other tooling and testing files", async () => {
		await expectViolation(
			"sandbox-import-scope",
			{
				"tooling/vitest/global-setup-local.ts": 'const sock = "/var/run/docker.sock";\n',
				"tooling/vitest/network-guard.test.ts": 'const sock = "/var/run/docker.sock";\n',
				"packages/ai-core/src/testing/local-only.ts": "export const s = agent.socketPath;\n",
				"packages/ai-core/src/testing/container-only-extra.ts":
					"export const s = agent.socketPath;\n",
			},
			DOCKER_MESSAGE,
		);
	});

	test("does not flag node:http used without a Docker socket", async () => {
		const root = await fixture({
			"packages/ai-core/src/ports/http.ts": 'import http from "node:http";\nexport { http };\n',
		});
		await expect(run(root, "sandbox-import-scope")).resolves.toMatchObject({
			reports: [{ fileCount: 1, violations: [] }],
		});
	});

	test("does not flag similar names or comments", async () => {
		const root = await fixture({
			"packages/ai-core/src/analysis/safe.ts": [
				'import { a } from "@e2b/other";',
				"// socketPath docker.sock @e2b/code-interpreter",
				"const socketPathLabel = 1;",
				"export { a, socketPathLabel };",
			].join("\n"),
		});
		await expect(run(root, "sandbox-import-scope")).resolves.toMatchObject({
			reports: [{ fileCount: 1, violations: [] }],
		});
	});

	test("fails when there is no code to scan", async () => {
		const root = await fixture({ "README.md": "empty\n" });
		await expect(run(root, "sandbox-import-scope")).rejects.toThrow(
			"sandbox-import-scope: scanned 0 FILES",
		);
	});
});

describe("rule registry", () => {
	test("lists fifteen rules including the M2, M3, approval, and hub-guide-links rules", async () => {
		const { RULE_NAMES } = await import("./check-repo-rules.mjs");
		expect(RULE_NAMES).toHaveLength(15);
		expect(RULE_NAMES).toEqual(
			expect.arrayContaining([
				"workflow-no-agent-loop",
				"no-sql-raw",
				"mcp-import-scope",
				"sandbox-import-scope",
				"approval-config-scope",
				"hub-guide-links",
			]),
		);
		expect(new Set(RULE_NAMES).size).toBe(RULE_NAMES.length);
	});

	test("the mise task runs every registered rule once", async () => {
		const { RULE_NAMES } = await import("./check-repo-rules.mjs");
		const mise = readFileSync(new URL("../mise.toml", import.meta.url), "utf8");
		const wired = mise.match(/check-repo-rules\.mjs --only ([\w,-]+)/u)?.[1].split(",") ?? [];
		expect(wired.toSorted()).toEqual(RULE_NAMES.toSorted());
	});

	test("accepts the new rules in --only", () => {
		expect(parseArgs(["--only", "no-sql-raw,workflow-no-agent-loop"])).toEqual({
			only: ["no-sql-raw", "workflow-no-agent-loop"],
		});
	});
});

describe("check-repo-rules CLI", () => {
	test("exits 0 and prints the per-rule scan counts", async () => {
		const root = await fixture({ "scripts/safe.mjs": "export {};\n" });
		const io = memoryIo({ argv: ["--only", "no-dynamic-eval"], cwd: root });

		await expect(main(io)).resolves.toBe(0);
		expect(io.stdoutText()).toBe("no-dynamic-eval: scanned 1 FILES\n");
		expect(io.stderrText()).toBe("");
	});

	test("exits 1 and reports the violation", async () => {
		const root = await fixture({ "scripts/unsafe.mjs": "eval(source);\n" });
		const io = memoryIo({ argv: ["--only", "no-dynamic-eval"], cwd: root });

		await expect(main(io)).resolves.toBe(1);
		expect(io.stdoutText()).toBe("");
		expect(io.stderrText()).toContain("scripts/unsafe.mjs:1: dynamic eval is forbidden");
	});

	test("exits 1 when a selected rule scans zero files", async () => {
		const root = await fixture({ "README.md": "empty\n" });
		const io = memoryIo({ argv: ["--only", "tool-risk-declared"], cwd: root });

		await expect(main(io)).resolves.toBe(1);
		expect(io.stderrText()).toContain("tool-risk-declared: scanned 0 FILES");
	});

	test("exits 1 on invalid arguments", async () => {
		const io = memoryIo({ argv: ["--only"], cwd: await fixture({}) });

		await expect(main(io)).resolves.toBe(1);
		expect(io.stderrText()).toContain("Usage: node scripts/check-repo-rules.mjs");
	});

	test("runs main through runIfMain instead of reading process state itself", () => {
		const source = readFileSync(new URL("check-repo-rules.mjs", import.meta.url), "utf8");

		expect(source).toContain("await runIfMain(import.meta.url, main);");
		expect(source).not.toMatch(/process\.(argv|exitCode)/u);
	});
});

// The files outside workflows/ and patterns/ whose control flow must be plain code. Each new one is
// listed here, so a file that is renamed or never created fails this test instead of silently
// leaving the rule's scan. The rule scans only the listed files that exist.
const WORKFLOW_FILES_NOW = [
	"packages/ai-core/src/helpdesk/planner.ts",
	"packages/ai-core/src/helpdesk/replanner.ts",
	"packages/ai-core/src/helpdesk/helpdesk.ts",
	"packages/ai-core/src/requirements/interview.ts",
	"packages/ai-core/src/requirements/personas.ts",
	"packages/ai-core/src/marketing/council.ts",
	"packages/ai-core/src/marketing/moderator.ts",
	"packages/ai-core/src/marketing/profile.ts",
	"packages/ai-core/src/marketing/recommend.ts",
	"packages/ai-core/src/harness/run-harness.ts",
	"packages/ai-core/src/evals/runner.ts",
	"packages/ai-core/src/evals/graders.ts",
	"packages/ai-core/src/evals/history.ts",
];

describe("workflow-no-agent-loop: the real tree", () => {
	const repoRoot = path.resolve(import.meta.dirname, "..");

	function countTypeScriptFiles(directory) {
		return readdirSync(path.join(repoRoot, directory), { recursive: true }).filter((name) =>
			String(name).endsWith(".ts"),
		).length;
	}

	test("the listed files exist", () => {
		for (const file of WORKFLOW_FILES_NOW) {
			expect(existsSync(path.join(repoRoot, file)), file).toBe(true);
		}
	});

	test("scans every file of workflows/ and patterns/ and every file listed above, and no other", async () => {
		const expected =
			countTypeScriptFiles("packages/ai-core/src/workflows") +
			countTypeScriptFiles("packages/ai-core/src/patterns") +
			WORKFLOW_FILES_NOW.length;

		const { reports } = await checkRepoRules({ root: repoRoot, only: ["workflow-no-agent-loop"] });

		expect(reports).toHaveLength(1);
		expect(reports[0].violations).toEqual([]);
		expect(reports[0].fileCount).toBe(expected);
	});
});

describe("approval-config-scope", () => {
	const RULE = "approval-config-scope";
	const SOURCE = "packages/ai-core/src/analysis/agent.ts";
	const GUARDED = "packages/ai-core/src/agents/guarded-agent.ts";
	const TOOL_SET = "packages/ai-core/src/aci/tool-set.ts";
	const SETTING = "approval settings may appear only in";
	const CONVERSION = "toTool may be called only in";
	const TOOLS = "tools may be passed to generateText or streamText only in";
	const OPAQUE = "a model call must be given its options as an object literal outside";

	async function expectClean(files) {
		const root = await fixture(files);
		await expect(run(root, RULE)).resolves.toMatchObject({
			reports: [{ rule: RULE, fileCount: Object.keys(files).length, violations: [] }],
		});
	}

	async function violationsOf(files) {
		const root = await fixture(files);
		const error = await run(root, RULE).then(
			() => expect.unreachable(`${RULE} accepted the fixture`),
			(rejection) => rejection,
		);
		return error.result.reports[0].violations;
	}

	describe("approval settings", () => {
		test.each([
			["toolApproval as a key", "new Agent({ toolApproval: decide });\n"],
			["toolApproval as a shorthand", "const settings = { model, toolApproval };\n"],
			["toolApproval as a member", "settings.toolApproval = decide;\n"],
			["a quoted needsApproval key", 'tool({ "needsApproval": true });\n'],
			["a needsApproval method", "tool({ needsApproval() { return false; } });\n"],
			["a bracket access", 'settings["needsApproval"] = false;\n'],
			["the approval secret", "call({ experimental_toolApprovalSecret: secret });\n"],
			["an optional read of the secret", "read(settings?.experimental_toolApprovalSecret);\n"],
		])("detects %s", async (_name, source) => {
			await expectViolation(RULE, { [SOURCE]: source }, SETTING);
		});

		test.each([
			["a test file", "packages/ai-core/src/aci/tool-set.test.ts"],
			["the testing helpers", "packages/ai-core/src/testing/approval.ts"],
			["the test of the guarded agent", "packages/ai-core/src/agents/guarded-agent.test.ts"],
			["another guarded-agent.ts", "apps/web/lib/agents/guarded-agent.ts"],
			["the tool set", TOOL_SET],
			["a component", "apps/web/components/Panel.tsx"],
			["a script", "scripts/run.mjs"],
		])("has no exemption for %s", async (_name, file) => {
			await expectViolation(RULE, { [file]: "const x = { needsApproval: true };\n" }, SETTING);
		});

		test("allows them in the guarded agent, and ignores comments and prose", async () => {
			await expectClean({
				[GUARDED]:
					"const s = { toolApproval, experimental_toolApprovalSecret: secret, needsApproval };\n",
				[SOURCE]: [
					"// toolApproval: needsApproval",
					"/* experimental_toolApprovalSecret */",
					'const note = "toolApproval is set by the guarded agent";',
					"const approval = { toolApprovalStatus: note };",
				].join("\n"),
			});
		});

		test("reports the file, the line and the name", async () => {
			await expect(
				violationsOf({ [SOURCE]: "export {};\nsettings.toolApproval = decide;\n" }),
			).resolves.toEqual([`${SOURCE}:2: ${SETTING} ${GUARDED} (toolApproval)`]);
		});
	});

	describe("toTool", () => {
		test.each([
			["a call", "const t = aciTool.toTool(runtime);\n"],
			["an optional member", "const t = aciTool?.toTool(runtime);\n"],
			["an optional call", "const t = aciTool.toTool?.(runtime);\n"],
			["a member on its own line", "const t = aciTool\n\t.toTool(runtime);\n"],
			["a bracket access", 'const t = aciTool["toTool"](runtime);\n'],
			["a detached reference", "const convert = aciTool.toTool.bind(aciTool);\n"],
			["a destructured method", "const { name, toTool } = aciTool;\n"],
			["a renamed destructured method", "const { toTool: convert } = aciTool;\n"],
			["a destructured parameter", "function f({ toTool }: AnyAciTool) {}\n"],
			["a call inside a template", `const s = \`\${aciTool.toTool(runtime)}\`;\n`],
		])("detects %s", async (_name, source) => {
			await expectViolation(RULE, { [SOURCE]: source }, CONVERSION);
		});

		test("allows the tool set, declarations, strings and comments", async () => {
			await expectClean({
				[TOOL_SET]: "const converted = aciTool.toTool(sealed);\n",
				[SOURCE]: [
					"// aciTool.toTool(runtime)",
					'const note = "toTool";',
					"const tool = { name, toTool(runtime) { return runtime; } };",
					"interface Convertible { toTool(runtime: ToolRuntime): Tool; }",
					"type Fake = { toTool: () => Tool };",
				].join("\n"),
			});
		});

		test("does not allow guarded-agent.ts or another tool-set.ts", async () => {
			const source = "aciTool.toTool(runtime);\n";
			await expectViolation(RULE, { [GUARDED]: source }, CONVERSION);
			await expectViolation(RULE, { "apps/web/lib/tool-set.ts": source }, CONVERSION);
		});
	});

	describe("tools on a model call", () => {
		test.each([
			["a shorthand", "await generateText({ model, tools });\n"],
			["a key", "streamText({ model, tools: registry });\n"],
			["a quoted key", 'generateText({ model, "tools": registry });\n'],
			["a computed string key", 'generateText({ model, ["tools"]: registry });\n'],
			["a method key", "generateText({ model, tools() { return {}; } });\n"],
			[
				"a call over many lines",
				"await generateText({\n\tmodel: pick(a, b),\n\tonError: () => {},\n\ttools:\n\t\tbuild(),\n});\n",
			],
			["a conditional spread", "generateText({ model, ...(flag ? { tools } : {}) });\n"],
			["the other branch of a spread", "generateText({ model, ...flag ? {} : { tools } });\n"],
			["a guarded spread", "generateText({ model, ...(flag && { tools: set }) });\n"],
			["a spread of a helper's argument", "generateText({ model, ...options({ tools }) });\n"],
			["an argument chosen by a ternary", "generateText(flag ? { model } : { model, tools });\n"],
			["an optional call", "deps.generateText?.({ tools });\n"],
			["type arguments", "generateText<Tools, Output>({ tools });\n"],
			["nested type arguments", "streamText<Record<string, Array<Tool>>>({ tools });\n"],
			["an object type argument", "streamText<{ a: Tool; b: Tool }>({ tools });\n"],
			[
				"an aliased import",
				'import { generateText as ask } from "ai";\nawait ask({ model, tools });\n',
			],
			["a local alias", "const run = streamText;\nrun({ tools });\n"],
			["a local alias of a namespace member", "const run = ai.generateText;\nrun({ tools });\n"],
			["a renamed destructuring", "const { streamText: run } = sdk;\nrun({ tools });\n"],
			["a namespace call", 'import * as ai from "ai";\nai.generateText({ tools });\n'],
			["a bracket call", 'ai["streamText"]({ tools });\n'],
			[
				"a key after a template substitution",
				`generateText({ prompt: \`a \${first} b \${second({ x })} c\`, tools });\n`,
			],
			["a call inside a template", `const s = \`\${generateText({ tools })}\`;\n`],
			["a key after brackets held in strings", 'generateText({ stop: "}", end: ")", tools });\n'],
			["a call in a test-named source file", "generateText({ tools });\n"],
			["the low-memory stream", "experimental_streamTextLowMemory({ model, tools });\n"],
			[
				"an aliased import of the low-memory stream",
				'import { experimental_streamTextLowMemory as run } from "ai";\nrun({ tools });\n',
			],
		])("detects %s", async (_name, source) => {
			await expectViolation(RULE, { [SOURCE]: source }, TOOLS);
		});

		test("does not flag calls that pass no tools option", async () => {
			await expectClean({
				[SOURCE]: [
					"generateText({ model, prompt: tools, toolChoice, activeTools: tools.length });",
					"generateText({ model, providerOptions: { acme: { tools: [] } } });",
					"generateText({ model, messages: [{ role, tools }] });",
					"generateText({ model, prompt: flag ? fallback : tools });",
					"generateText({ model, prompt: join(model, tools), ...tools });",
					`generateText({ model, prompt: \`\${tools} and \${list({ tools })}\`, ...extra });`,
					'generateText({ model, prompt: "{ tools }" }); // generateText({ tools })',
					"streamText({ model, onError: () => { const seen = { tools }; } });",
					"createGuardedAgent({ model, tools });",
					"const result = generateText({ model });",
					"result({ tools });",
					"const after = { tools };",
				].join("\n"),
			});
		});

		test("does not take the value of an injected function for a model call", async () => {
			await expectClean({
				[SOURCE]: [
					"const deps = { generateText: async (options) => fake(options) };",
					"const build = async ({ model, tools }) => createGuardedAgent({ model, tools });",
				].join("\n"),
			});
		});

		test("reports the line of the tools key", async () => {
			await expect(
				violationsOf({ [SOURCE]: "generateText({\n\tmodel,\n\ttools,\n});\n" }),
			).resolves.toEqual([`${SOURCE}:3: ${TOOLS} ${GUARDED}`]);
		});

		test("allows the guarded agent only", async () => {
			await expectClean({ [GUARDED]: "streamText({ model, tools });\n" });
			await expectViolation(RULE, { [TOOL_SET]: "streamText({ model, tools });\n" }, TOOLS);
		});
	});

	describe("options a model call hides", () => {
		test.each([
			["a variable", "const options = { model, tools };\nawait generateText(options);\n"],
			["a wrapper's parameter", "const ask = (options) => streamText(options);\n"],
			["a member", "generateText(deps.options);\n"],
			["the result of a call", "generateText(build({ model }));\n"],
			["a ternary", "generateText(flag ? first : second);\n"],
			["the branch of a ternary", "const r = flag ? generateText(first) : undefined;\n"],
			["type arguments", "generateText<Tools>(options);\n"],
			["an optional call", "deps.generateText?.(options);\n"],
			["an alias", "const run = streamText;\nrun(options);\n"],
			["the low-memory stream", "experimental_streamTextLowMemory(options);\n"],
		])("detects %s", async (_name, source) => {
			await expectViolation(RULE, { [SOURCE]: source }, OPAQUE);
		});

		test("reports the line of the call", async () => {
			await expect(violationsOf({ [SOURCE]: "\nawait generateText(options);\n" })).resolves.toEqual(
				[`${SOURCE}:2: ${OPAQUE} ${GUARDED}`],
			);
		});

		test("allows literals, declarations, the guarded agent and test code", async () => {
			const opaque = "generateText(options);\n";
			await expectClean({
				[GUARDED]: opaque,
				"packages/ai-core/src/models/a.test.ts": opaque,
				"packages/ai-core/src/testing/helpers.ts": opaque,
				[SOURCE]: [
					"generateText({ model, prompt });",
					"generateText(\n\t{ model, prompt },\n);",
					"generateText({ model, ...options });",
					"function generateText(options) { return options; }",
					"const fake = { generateText(options) { return options; } };",
					"interface Sdk { generateText(options: Options): Result; streamText(options?: Options): Result }",
					"// generateText(options)",
				].join("\n"),
			});
		});
	});

	describe("test code", () => {
		const SOURCE_USING_BOTH = "aciTool.toTool(runtime);\ngenerateText({ model, tools });\n";

		test.each([
			"packages/ai-core/src/aci/a.test.ts",
			"packages/ai-core/src/models/a.local.test.ts",
			"packages/ai-core/src/rag/a.db.test.ts",
			"packages/ai-core/src/rag/a.pg.test.ts",
			"packages/ai-core/src/sandbox/a.container.test.ts",
			"packages/ai-core/src/testing/helpers.ts",
		])("may call toTool and pass tools in %s", async (file) => {
			await expectClean({ [file]: SOURCE_USING_BOTH });
		});

		test.each([
			"packages/ai-core/src/aci/test.ts",
			"packages/ai-core/src/aci/a.test.helpers.ts",
			"apps/web/app/testing/page.tsx",
			"apps/web/components/Panel.test.tsx",
			"apps/web/e2e/a.spec.ts",
		])("does not treat %s as test code", async (file) => {
			await expect(violationsOf({ [file]: SOURCE_USING_BOTH })).resolves.toHaveLength(2);
		});
	});

	test("fails when there is no code to scan", async () => {
		const root = await fixture({ "README.md": "empty\n" });
		await expect(run(root, RULE)).rejects.toThrow(`${RULE}: scanned 0 FILES`);
	});

	// A rescan from each opening would be quadratic and run far past the test timeout.
	test("scans hostile input in time linear in its length", async () => {
		const root = await fixture({
			[SOURCE]: [
				"generateText<".repeat(20_000),
				"generateText({ a: ".repeat(20_000),
				"const { toTool, ".repeat(20_000),
				"generateText(a, ".repeat(20_000),
			].join("\n"),
		});
		const error = await run(root, RULE).catch((rejection) => rejection);
		// Only the calls with a variable are violations, all on the last line.
		const [{ violations }] = error.result.reports;
		expect(violations).toEqual([`${SOURCE}:4: ${OPAQUE} ${GUARDED}`]);
	});

	// Reads every source file while the other suites share the machine, so it gets more than 5 s.
	test("passes on the real repository", { timeout: 30_000 }, async () => {
		const { reports } = await checkRepoRules({
			root: path.resolve(import.meta.dirname, ".."),
			only: [RULE],
		});

		expect(reports[0].violations).toEqual([]);
		expect(reports[0].fileCount).toBeGreaterThan(0);
	});
});

describe("hub-guide-links", () => {
	const RULE = "hub-guide-links";
	const HUB_PREFIX = "https://github.com/Fukuchan77/vaz-agentic-ai-next/blob/main/";

	const VALID_CURRICULUM = [
		"# カリキュラム",
		"",
		"## ロードマップ",
		"",
		"| Phase | モジュール | 要件 | 出典 |",
		"|---|---|---|---|",
		"| 1 | 1-0 導入 | x | y |",
		"| | 1-1 開発環境 | x | y |",
		"| | 1-2 ツール | x | y |",
		"",
		"## 本番実装との対応",
		"",
		"| モジュール | ハブの対応ページ |",
		"|---|---|",
		"| 1-0 | AE（`docs/guide/agentic-engineering.md`） |",
		"| 1-1 | `CLAUDE.md`、`AGENTS.md` |",
		"| 1-2 | PE（`docs/guide/prompt-engineering.md`）、LE（`docs/guide/loop-engineering.md`） |",
		"",
		"最終更新日: 2026-12-30",
	].join("\n");

	function moduleDoc(links) {
		return [
			"# モジュール",
			"",
			"## 本番ではどう作るか",
			"",
			...links.map((target) => `- [link](${HUB_PREFIX}${target})`),
			"",
			"## 完成時点のタグ",
		].join("\n");
	}

	test("passes when all existing module docs match the mapping table and allows auxiliary hub links", async () => {
		const root = await fixture({
			"specs/curriculum/README.md": VALID_CURRICULUM,
			"docs/modules/1-0-intro.md": moduleDoc([
				"docs/guide/agentic-engineering.md",
				"docs/adr/0005-durable-workflow-engine.md",
			]),
			"docs/modules/1-1-dev.md": moduleDoc(["CLAUDE.md", "AGENTS.md"]),
			"docs/modules/1-2-tools.md": moduleDoc([
				"docs/guide/prompt-engineering.md",
				"docs/guide/loop-engineering.md",
				"packages/agents/src/supervisor.ts",
			]),
		});
		const result = await run(root, RULE);
		expect(result.output).toBe("hub-guide-links: scanned 3 FILES (excluded: none)");
		expect(result.reports[0]).toMatchObject({
			rule: RULE,
			fileCount: 3,
			excluded: [],
			violations: [],
		});
	});

	test("excludes uncreated module docs from fileCount and prints them in output", async () => {
		const root = await fixture({
			"specs/curriculum/README.md": VALID_CURRICULUM,
			"docs/modules/1-0-intro.md": moduleDoc(["docs/guide/agentic-engineering.md"]),
		});
		const result = await run(root, RULE);
		expect(result.output).toBe("hub-guide-links: scanned 1 FILES (excluded: 1-1, 1-2)");
		expect(result.reports[0]).toMatchObject({
			fileCount: 1,
			excluded: ["1-1", "1-2"],
			violations: [],
		});
	});

	test("reports missing expected hub links and missing section", async () => {
		await expectViolation(
			RULE,
			{
				"specs/curriculum/README.md": VALID_CURRICULUM,
				"docs/modules/1-2-tools.md": moduleDoc(["docs/guide/prompt-engineering.md"]),
			},
			"missing hub link for docs/guide/loop-engineering.md",
		);
		await expectViolation(
			RULE,
			{
				"specs/curriculum/README.md": VALID_CURRICULUM,
				"docs/modules/1-0-intro.md": "# モジュール\n\n## 学習目標\n",
			},
			"missing hub link for docs/guide/agentic-engineering.md",
		);
	});

	test("reports unexpected guide or root-instruction links not in the mapping table", async () => {
		await expectViolation(
			RULE,
			{
				"specs/curriculum/README.md": VALID_CURRICULUM,
				"docs/modules/1-0-intro.md": moduleDoc([
					"docs/guide/agentic-engineering.md",
					"docs/guide/loop-engineering.md",
				]),
			},
			"unexpected hub link not in mapping table: docs/guide/loop-engineering.md",
		);
	});

	test("reports duplicate, missing, or unexpected module IDs in the mapping table", async () => {
		await expectViolation(
			RULE,
			{
				"specs/curriculum/README.md": `${VALID_CURRICULUM}\n| 1-0 | AE（\`docs/guide/agentic-engineering.md\`） |\n`,
				"docs/modules/1-0-intro.md": moduleDoc(["docs/guide/agentic-engineering.md"]),
			},
			"duplicate module ID in hub mapping table: 1-0",
		);
		await expectViolation(
			RULE,
			{
				"specs/curriculum/README.md": VALID_CURRICULUM.replace(
					"| 1-2 | PE（`docs/guide/prompt-engineering.md`）、LE（`docs/guide/loop-engineering.md`） |\n",
					"",
				),
				"docs/modules/1-0-intro.md": moduleDoc(["docs/guide/agentic-engineering.md"]),
			},
			"module 1-2 from roadmap is missing in hub mapping table",
		);
		await expectViolation(
			RULE,
			{
				"specs/curriculum/README.md": VALID_CURRICULUM.replace(
					"最終更新日: 2026-12-30",
					"| 9-9 | AE（`docs/guide/agentic-engineering.md`） |\n\n最終更新日: 2026-12-30",
				),
				"docs/modules/1-0-intro.md": moduleDoc(["docs/guide/agentic-engineering.md"]),
			},
			"unexpected module 9-9 in hub mapping table",
		);
	});

	test("fails when no module documents exist to scan", async () => {
		const root = await fixture({
			"specs/curriculum/README.md": VALID_CURRICULUM,
		});
		await expect(run(root, RULE)).rejects.toThrow("hub-guide-links: scanned 0 FILES");
	});
});
