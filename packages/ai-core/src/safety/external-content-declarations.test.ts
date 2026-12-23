// Every ACI tool of the platform either declares that its result is content from outside, or is listed
// here with the reason it does not. A missing declaration means the result is not delimited, not
// checked for injections, and leaves the run untainted, so no tool may slip in without a decision.
//
// Two checks make the table complete. A scan of the non-test source finds every place a tool is
// defined, so a new definition fails until it has a row. The real factories then build the tools, so a
// row is compared with the declaration the run would act on.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAst } from "vitest/node";
import { createThinkTool } from "../aci/think-tool";
import { createCalculatorTool } from "../aci/tools/calculator";
import { createCurrencyConvertTool } from "../aci/tools/currency";
import { createCurrentTimeTool } from "../aci/tools/current-time";
import { createSearchKnowledgeBaseTool } from "../aci/tools/search-knowledge-base";
import { createWeatherTool } from "../aci/tools/weather";
import { createWebSearchTool } from "../aci/tools/web-search";
import { type AnyAciTool, TOOL_RISKS } from "../aci/types";
import type { ExternalContentKind } from "../agents/observer";
import { createRunPythonTool } from "../analysis/run-python-tool";
import { createNoteTools, createSemanticMemoryTools } from "../context/memory/tools";
import { createReadToolOutputTool, createToolOutputStore } from "../context/tool-output-store";
import { createFileTools } from "../files/tools";
import { createHarnessTools } from "../harness/tools";
import { createReadTicketTool, createSendHelpdeskReplyTool } from "../helpdesk/reply-tool";
import { adaptMcpTool } from "../mcp/adapt";
import { GITHUB_ISSUE_WRITE_TOOL, GITHUB_SERVER_ID } from "../mcp/github";
import { createSubagent, SUBAGENT_KINDS } from "../research/subagents";
import { createResearchTools } from "../research/tools";
import { createGithubIssueTool } from "./github-issue";

type Decision =
	| { readonly declares: ExternalContentKind }
	| { readonly declares: undefined; readonly because: string };

interface DefinitionFile {
	/** How many `defineAciTool(...)` calls the file holds. */
	readonly definitions: number;
	/** The tools those calls make, built by the factories the platform itself uses. */
	readonly build: () => readonly AnyAciTool[];
	readonly tools: Readonly<Record<string, Decision>>;
}

const declares = (kind: ExternalContentKind): Decision => ({ declares: kind });
const notDeclared = (because: string): Decision => ({ declares: undefined, because });

const OWN_CONFIRMATION = notDeclared("Returns only a confirmation of what the model itself asked.");
const OWN_MEMORY = notDeclared(
	"Returns what the agent itself saved. Saving is a write tool, so a tainted run needs approval.",
);
const OWN_WORKSPACE = notDeclared(
	"Files and command output the harness's own agents made in the container are not from outside.",
);
// The abstracts are delimited inside the child run. Its summary reaches the Supervisor unmarked, which
// is bounded by the Supervisor holding only these three read-only tools.
const CHILD_SUMMARY = notDeclared("Returns a summary written by the sub-agent's own model.");

/** Building a tool only reads its definition; nothing here is ever executed. */
const unused = {} as never;

function adaptedMcpTools(): readonly AnyAciTool[] {
	const description = ["MCP のツール。", "使うとき: 試すとき。", "使わないとき: 他。", "例: {}"];
	// The server chooses names and schemas per connection, so the rule is checked for every risk
	// class, from a trusted and from an untrusted server, instead of for a list of tools.
	return TOOL_RISKS.flatMap((risk) =>
		[true, false].map((trustErrorMeta) => {
			const adapted = adaptMcpTool(
				`mcp-${risk}`,
				{ inputSchema: { jsonSchema: { type: "object", properties: {} } }, execute: () => unused },
				{ serverId: "any", risk, description: description.join("\n"), trustErrorMeta },
			);
			if (!adapted.ok) throw new Error(adapted.reason);
			return adapted.tool;
		}),
	);
}

function githubIssueTool(): readonly AnyAciTool[] {
	const built = createGithubIssueTool({
		status: () => [
			{
				id: GITHUB_SERVER_ID,
				state: "connected",
				tools: [{ name: GITHUB_ISSUE_WRITE_TOOL, risk: "write", registered: true }],
			},
		],
		toolsFor: () => [{ name: GITHUB_ISSUE_WRITE_TOOL, risk: "write" } as never],
		close: async () => undefined,
	});
	if (built.status !== "ready") throw new Error("the issue tool was not built");
	return [built.tool];
}

/** Keyed by the path below `src`. */
const TABLE: Readonly<Record<string, DefinitionFile>> = {
	"aci/think-tool.ts": {
		definitions: 1,
		build: () => [createThinkTool({ enabled: true }) as AnyAciTool],
		tools: { think: notDeclared("Returns a fixed acknowledgement.") },
	},
	"aci/tools/calculator.ts": {
		definitions: 1,
		build: () => [createCalculatorTool()],
		tools: { calculator: notDeclared("Computes from the expression the model wrote.") },
	},
	"aci/tools/currency.ts": {
		definitions: 1,
		build: () => [createCurrencyConvertTool()],
		tools: { currencyConvert: notDeclared("Computes with the platform's own fixed rate table.") },
	},
	"aci/tools/current-time.ts": {
		definitions: 1,
		build: () => [createCurrentTimeTool(unused)],
		tools: { currentTime: notDeclared("Reads the platform's clock.") },
	},
	"aci/tools/search-knowledge-base.ts": {
		definitions: 1,
		build: () => [createSearchKnowledgeBaseTool(unused)],
		tools: { searchKnowledgeBase: declares("rag-result") },
	},
	"aci/tools/weather.ts": {
		definitions: 1,
		build: () => [createWeatherTool(unused)],
		tools: { weather: declares("tool-result") },
	},
	"aci/tools/web-search.ts": {
		definitions: 1,
		build: () => [createWebSearchTool(unused)],
		tools: { webSearch: declares("web-page") },
	},
	"analysis/run-python-tool.ts": {
		definitions: 1,
		build: () => [createRunPythonTool({ session: unused, log: unused, executionTimeoutMs: 1 })],
		tools: {
			// Neither sandbox provider allows outbound network access (not yet observed on a real E2B
			// service), so generated code has nowhere to fetch a page from. The analysis agent also
			// holds no tool but this one.
			runPython: notDeclared("Output of code run on the learner's own upload, in a sandbox."),
		},
	},
	"context/memory/tools.ts": {
		definitions: 4,
		build: () => [
			...Object.values(createNoteTools({ scope: "s", store: unused })),
			...Object.values(createSemanticMemoryTools({ scope: "s", store: unused, embedding: unused })),
		],
		tools: {
			writeNote: OWN_CONFIRMATION,
			readNotes: OWN_MEMORY,
			remember: OWN_CONFIRMATION,
			recall: OWN_MEMORY,
		},
	},
	"context/tool-output-store.ts": {
		definitions: 1,
		build: () => [createReadToolOutputTool(createToolOutputStore(), { safety: unused })],
		tools: {
			readToolOutput: notDeclared(
				"Delimits each fragment itself, under the origin of the stored output, not its own name.",
			),
		},
	},
	"files/tools.ts": {
		definitions: 1,
		build: () => createFileTools({ root: import.meta.dirname }),
		tools: {
			listFiles: declares("file-content"),
			readFile: declares("file-content"),
			searchFiles: declares("file-content"),
			findAndReadFiles: declares("file-content"),
			writeFile: OWN_CONFIRMATION,
			deleteFile: OWN_CONFIRMATION,
		},
	},
	"harness/tools.ts": {
		definitions: 5,
		build: () => [
			...createHarnessTools({ role: "initializer", session: unused }),
			...createHarnessTools({
				role: "worker",
				session: unused,
				verification: { verifyTimeoutMs: 1 } as never,
			}),
		],
		tools: {
			readFile: OWN_WORKSPACE,
			listFiles: OWN_WORKSPACE,
			writeFile: OWN_WORKSPACE,
			runCommand: OWN_WORKSPACE,
			markFeaturePassing: OWN_WORKSPACE,
		},
	},
	"helpdesk/reply-tool.ts": {
		definitions: 2,
		build: () => [createSendHelpdeskReplyTool(unused), createReadTicketTool(unused)],
		tools: {
			sendHelpdeskReply: notDeclared(
				"Returns the reply the model wrote and the learner approved, with its ids and time.",
			),
			readTicket: declares("tool-result"),
		},
	},
	"mcp/adapt.ts": {
		definitions: 1,
		build: adaptedMcpTools,
		tools: {
			"mcp-read-only": declares("mcp-response"),
			"mcp-write": declares("mcp-response"),
			"mcp-destructive": declares("mcp-response"),
		},
	},
	"research/subagents.ts": {
		definitions: 3,
		build: () => SUBAGENT_KINDS.map((kind) => createSubagent(kind, unused)),
		tools: {
			searchPapers: CHILD_SUMMARY,
			readPapers: CHILD_SUMMARY,
			assessMarketImpact: CHILD_SUMMARY,
		},
	},
	"research/tools.ts": {
		definitions: 2,
		build: () => Object.values(createResearchTools({ client: unused })),
		tools: {
			searchArxiv: declares("arxiv-abstract"),
			getPaperAbstract: declares("arxiv-abstract"),
		},
	},
	"safety/github-issue.ts": {
		definitions: 1,
		build: githubIssueTool,
		tools: { createGithubIssue: declares("mcp-response") },
	},
};

const SOURCE_ROOT = join(import.meta.dirname, "..");
const FACTORY = "defineAciTool";
const FACTORY_FILE = "aci/define-tool.ts";
/** The AI SDK's own ways to make a tool: a tool made with them has no declaration to check. */
const RAW_BUILDERS = new Set(["tool", "dynamicTool"]);

/** Every non-test source file below `root`, by its path from there. */
function readSources(root: string): ReadonlyMap<string, string> {
	const sources = new Map<string, string>();
	for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile() || !/\.[cm]?tsx?$/u.test(entry.name)) continue;
		if (/\.test\.[cm]?tsx?$/u.test(entry.name)) continue;
		const path = join(entry.parentPath, entry.name);
		sources.set(relative(root, path).split(sep).join("/"), readFileSync(path, "utf8"));
	}
	return sources;
}

interface SyntaxNode {
	readonly type: string;
	readonly [key: string]: unknown;
}

function isNode(value: unknown): value is SyntaxNode {
	return typeof value === "object" && value !== null && "type" in value;
}

/** A module name written out in the source: a string, or a template literal with no placeholder. */
function moduleName(value: unknown): unknown {
	if (isNode(value) && value.type === "TemplateLiteral") {
		const quasis = value.quasis as readonly { value: { cooked: string } }[];
		return quasis.length === 1 ? quasis[0]?.value.cooked : undefined;
	}
	return nameOf(value);
}

/** The name of an identifier, or the text of a string used as an import or export name. */
function nameOf(value: unknown): unknown {
	return isNode(value) ? (value.name ?? value.value) : undefined;
}

function isAiSdk(source: unknown): boolean {
	const name = moduleName(source);
	return typeof name === "string" && (name === "ai" || name.startsWith("@ai-sdk/"));
}

interface Scan {
	/** `defineAciTool(...)` calls per file. */
	readonly definitions: Readonly<Record<string, number>>;
	/** Places that could make a tool the call count does not see. */
	readonly unfollowed: readonly string[];
}

function scanSources(sources: ReadonlyMap<string, string>): Scan {
	const definitions: Record<string, number> = {};
	const unfollowed: string[] = [];

	for (const [file, code] of sources) {
		const report = (what: string) => unfollowed.push(`${file}: ${what}`);
		const visit = (node: SyntaxNode, parent: SyntaxNode | undefined, key: string): void => {
			const type = node.type;
			if (type === "ImportSpecifier" || type === "ExportSpecifier") {
				const [from, to] =
					type === "ImportSpecifier" ? [node.imported, node.local] : [node.local, node.exported];
				const renamed = nameOf(from) !== nameOf(to);
				if (renamed && nameOf(from) === FACTORY) report(`${FACTORY} is renamed`);
				return;
			}
			if (type === "Identifier" && node.name === FACTORY) {
				if (parent?.type === "CallExpression" && key === "callee") {
					definitions[file] = (definitions[file] ?? 0) + 1;
				} else if (!(file === FACTORY_FILE && parent?.type === "VariableDeclarator")) {
					report(`${FACTORY} is used without being called`);
				}
			}
			// A required module is a whole object: what is then taken from it is not followed.
			const required =
				type === "CallExpression" && nameOf(node.callee) === "require"
					? (node.arguments as readonly unknown[])[0]
					: type === "TSExternalModuleReference" && parent?.importKind !== "type"
						? node.expression
						: undefined;
			if (file !== FACTORY_FILE && isAiSdk(required)) report("the AI SDK is required");
			const isModuleLink =
				type === "ImportDeclaration" ||
				type === "ExportNamedDeclaration" ||
				type === "ExportAllDeclaration" ||
				type === "ImportExpression";
			if (isModuleLink && file !== FACTORY_FILE && isAiSdk(node.source)) {
				if (node.importKind !== "type" && node.exportKind !== "type") {
					if (type === "ExportAllDeclaration" || type === "ImportExpression") {
						report("the whole AI SDK module is taken");
					}
					for (const specifier of (node.specifiers ?? []) as SyntaxNode[]) {
						if (specifier.type === "ImportNamespaceSpecifier") {
							report("the whole AI SDK module is taken");
						}
						const taken = nameOf(specifier.imported ?? specifier.local);
						if (specifier.importKind !== "type" && RAW_BUILDERS.has(taken as string)) {
							report(`the AI SDK's ${String(taken)} is taken`);
						}
					}
				}
			}
			for (const [childKey, child] of Object.entries(node)) {
				for (const item of Array.isArray(child) ? child : [child]) {
					if (isNode(item)) visit(item, node, childKey);
				}
			}
		};
		visit(parseAst(code, { lang: "ts" }, file) as unknown as SyntaxNode, undefined, "");
	}
	return { definitions, unfollowed };
}

const listedDefinitions = Object.fromEntries(
	Object.entries(TABLE).map(([file, { definitions }]) => [file, definitions]),
);

describe("external content declarations: every definition has a row", () => {
	const sources = readSources(SOURCE_ROOT);

	it("finds exactly the listed definitions in the source", () => {
		expect(sources.size).toBeGreaterThan(0);
		const scan = scanSources(sources);
		expect(scan.unfollowed).toEqual([]);
		expect(scan.definitions).toEqual(listedDefinitions);
	});

	const newTool = `\nexport const added = ${FACTORY}({ name: "added" });\n`;

	it.each([
		["a new file", "added/new-tool.ts"],
		["a file that already has tools", "aci/tools/calculator.ts"],
	])("counts a tool added in %s", (_where, file) => {
		const changed = new Map(sources).set(file, `${sources.get(file) ?? ""}${newTool}`);
		expect(scanSources(changed).definitions[file]).toBe((listedDefinitions[file] ?? 0) + 1);
	});

	it.each([
		["renames the factory", `import { ${FACTORY} as make } from "../aci";\nmake({});`],
		["renames it on the way out", `export { ${FACTORY} as make } from "./define-tool";`],
		["passes the factory on", `const make = ${FACTORY};`],
		["calls it on a namespace", `aci.${FACTORY}({});`],
		["takes the AI SDK's tool", 'import { tool as make } from "ai";'],
		["takes the AI SDK's dynamicTool", 'export { dynamicTool } from "ai";'],
		["takes the whole AI SDK", 'import * as ai from "ai";'],
		["re-exports the whole AI SDK", 'export * from "ai";'],
		["loads the AI SDK later", 'const ai = await import("ai");'],
		["names the module of a later load in a template literal", "const ai = await import(`ai`);"],
		["loads the AI SDK with require", 'const ai = require("ai");'],
		[
			"takes from an AI SDK package with require",
			'const { tool } = require("@ai-sdk/provider-utils");',
		],
		["names the required module in a template literal", "const ai = require(`ai`);"],
		["loads the AI SDK with an import assignment", 'import ai = require("ai");'],
	])("does not accept code that %s", (_what, code) => {
		expect(scanSources(new Map([["added.ts", code]])).unfollowed).not.toEqual([]);
	});

	it("ignores comments, strings, type imports and other modules", () => {
		const code = [
			'const fs = require("node:fs");',
			'const helpers = require("ai-helpers");',
			'const text2 = require.resolve("ai");',
			'import type sdk = require("ai");',
			`// ${FACTORY}({})`,
			`const text = "${FACTORY}({})";`,
			'import type { Tool, tool } from "ai";',
			'import { type ToolSet, jsonSchema } from "ai";',
		].join("\n");
		expect(scanSources(new Map([["added.ts", code]]))).toEqual({
			definitions: {},
			unfollowed: [],
		});
	});

	it("reads every source file below the root and no test file", () => {
		const root = mkdtempSync(join(tmpdir(), "tool-sources-"));
		try {
			for (const file of ["a.ts", "deep/er/b.ts", "a.test.ts", "deep/c.local.test.ts", "d.json"]) {
				mkdirSync(dirname(join(root, file)), { recursive: true });
				writeFileSync(join(root, file), "");
			}
			expect([...readSources(root).keys()].sort()).toEqual(["a.ts", "deep/er/b.ts"]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("external content declarations: each tool matches its row", () => {
	it.each(Object.entries(TABLE))("%s", (_file, { build, tools }) => {
		const built = build();
		expect([...new Set(built.map((tool) => tool.name))].sort()).toEqual(Object.keys(tools).sort());
		expect(built.map((tool) => [tool.name, tool.externalContent])).toEqual(
			built.map((tool) => [tool.name, tools[tool.name]?.declares]),
		);
	});
});
