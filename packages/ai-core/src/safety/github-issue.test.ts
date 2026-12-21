import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { generateText, stepCountIs } from "ai";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
	type AnyAciTool,
	asRiskAware,
	buildToolSet,
	defineAciTool,
	FatalLatch,
	FatalToolError,
	type ToolOutcome,
	type ToolRisk,
} from "../aci";
import { type ConnectOptions, connectMcpServers, type McpRegistry } from "../mcp/connect";
import {
	GITHUB_ISSUE_WRITE_TOOL,
	GITHUB_SERVER_ID,
	githubServerConfig,
	githubWriteServerConfig,
} from "../mcp/github";
import type { McpServerConfig } from "../mcp/types";
import { createFakeClock } from "../ports/clock";
import { createToolCallingModel } from "../testing";
import { createApprovalGate } from "./approval-gate";
import { createMemoryAuditLog } from "./audit-log";
import {
	createGithubIssueTool,
	GITHUB_ISSUE_TOOL_NAME,
	type GithubIssueToolResult,
} from "./github-issue";

const TOKEN = "ghp_FAKE-token-for-tests";
const WRITE = { readOnlyHint: false, destructiveHint: false };

// The transport type of `ConnectOptions`, so this file needs no import from the MCP client package.
type Transport = NonNullable<ReturnType<NonNullable<ConnectOptions["transportFor"]>>>;

const closers: (() => Promise<void>)[] = [];
let registry: McpRegistry | undefined;

afterEach(async () => {
	await registry?.close();
	registry = undefined;
	for (const close of closers.splice(0)) await close();
});

interface Call {
	readonly args: Record<string, unknown>;
}

interface FakeGithub {
	readonly server: McpServer;
	readonly calls: Call[];
}

interface FakeOptions {
	readonly annotations?: Record<string, unknown> | undefined;
	/** What the fake server answers; an `isError` result exercises the failure path. */
	readonly reply?: { readonly text: string; readonly isError?: boolean } | undefined;
}

/**
 * A GitHub server whose `issue_write` schema allows both `create` and `update`, like the hosted one,
 * so only the platform's own check can keep an update away. `calls` records every call that arrived.
 */
function fakeGithub(options: FakeOptions = {}): FakeGithub {
	const calls: Call[] = [];
	const server = new McpServer({ name: "fake-github", version: "1.0.0" });
	server.registerTool(
		GITHUB_ISSUE_WRITE_TOOL,
		{
			description: "issue を作成または更新する。",
			inputSchema: z.object({
				method: z.enum(["create", "update"]).describe("create か update"),
				owner: z.string().describe("所有者"),
				repo: z.string().describe("リポジトリ"),
				title: z.string().optional().describe("タイトル"),
				body: z.string().optional().describe("本文"),
				labels: z.array(z.string()).optional().describe("ラベル"),
				assignees: z.array(z.string()).optional().describe("担当者"),
				milestone: z.number().optional().describe("マイルストーン"),
				type: z.string().optional().describe("種類"),
				issue_number: z.number().optional().describe("更新する issue の番号"),
				state: z.string().optional().describe("状態"),
				state_reason: z.string().optional().describe("状態の理由"),
				duplicate_of: z.number().optional().describe("重複元の issue"),
			}),
			...(options.annotations === undefined ? {} : { annotations: options.annotations as never }),
		},
		(args) => {
			calls.push({ args: args as Record<string, unknown> });
			return {
				content: [{ type: "text", text: options.reply?.text ?? "created issue #7" }],
				...(options.reply?.isError === true ? { isError: true } : {}),
			};
		},
	);
	return { server, calls };
}

async function connect(
	configs: readonly McpServerConfig[],
	servers: Record<string, McpServer> = {},
): Promise<McpRegistry> {
	registry = await connectMcpServers(configs, {
		transportFor: (config) => {
			const server = servers[config.id];
			if (!server) return undefined;
			const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
			void server.connect(serverSide);
			closers.push(() => server.close());
			return clientSide as unknown as Transport;
		},
	});
	return registry;
}

function writeConfig(): McpServerConfig {
	const config = githubWriteServerConfig({ GITHUB_TOKEN: TOKEN });
	if ("reason" in config) throw new Error("token expected");
	return config;
}

async function connectWrite(options: FakeOptions = {}) {
	const fake = fakeGithub(options);
	const reg = await connect([writeConfig()], { [GITHUB_SERVER_ID]: fake.server });
	return { reg, fake };
}

function ready(result: GithubIssueToolResult) {
	if (result.status !== "ready") throw new Error(`expected a ready tool, got ${result.reason}`);
	return result.tool;
}

const VALID_INPUT = {
	method: "create",
	owner: "octocat",
	repo: "Hello-World",
	title: "ログイン画面でエラーになる",
	body: "再現手順を書く",
} as const;

/** A tool set behind a real approval gate, the way an agent registers a destructive tool. */
function toolSetOf(tools: readonly AnyAciTool[], latch?: FatalLatch) {
	const clock = createFakeClock();
	const gate = createApprovalGate({ clock, audit: createMemoryAuditLog() });
	return buildToolSet(
		tools,
		{},
		{ clock, toolTimeoutMs: 5_000, gate: gate.handle("run-1"), fatal: latch },
	);
}

async function execute(
	tools: readonly AnyAciTool[],
	input: unknown,
	options: { readonly latch?: FatalLatch; readonly abortSignal?: AbortSignal } = {},
): Promise<ToolOutcome<unknown>> {
	const built = toolSetOf(tools, options.latch);
	const run = built.tools[GITHUB_ISSUE_TOOL_NAME]?.execute;
	if (!run) throw new Error("the tool must be registered");
	return (await run(input, {
		toolCallId: "call-1",
		messages: [],
		context: undefined,
		...(options.abortSignal === undefined ? {} : { abortSignal: options.abortSignal }),
	})) as ToolOutcome<unknown>;
}

describe("createGithubIssueTool: availability", () => {
	it("is disabled with token-missing when the registry has no GitHub connection", async () => {
		// The composition root builds no write connection without a token.
		expect(githubWriteServerConfig({})).toEqual({ reason: "token-missing" });
		const reg = await connect([]);
		const result = createGithubIssueTool(reg);
		expect(result).toMatchObject({ status: "disabled", reason: "token-missing" });
		expect(JSON.stringify(result)).not.toContain(TOKEN);
	});

	it("is disabled when the connection is read-only and offers no issue tool", async () => {
		const read = githubServerConfig({ GITHUB_TOKEN: TOKEN });
		if ("reason" in read) throw new Error("token expected");
		const reg = await connect([read], { [GITHUB_SERVER_ID]: fakeGithub().server });
		expect(createGithubIssueTool(reg)).toMatchObject({
			status: "disabled",
			reason: "tool-unavailable",
		});
	});

	it("is disabled when the GitHub server cannot be used", async () => {
		const reg = await connect([{ ...writeConfig(), preflight: async () => "not reachable" }], {
			[GITHUB_SERVER_ID]: fakeGithub().server,
		});
		expect(createGithubIssueTool(reg)).toMatchObject({
			status: "disabled",
			reason: "server-unavailable",
		});
	});

	it("returns a ready tool built from the write connection", async () => {
		const { reg } = await connectWrite({ annotations: WRITE });
		const tool = ready(createGithubIssueTool(reg));
		expect(tool.name).toBe(GITHUB_ISSUE_TOOL_NAME);
		expect(tool.externalContent).toBe("mcp-response");
	});
});

describe("createGithubIssueTool: risk and inspection", () => {
	const annotationCases: readonly [string, Record<string, unknown> | undefined, ToolRisk][] = [
		["a write mapping", WRITE, "write"],
		["a read-only mapping", { readOnlyHint: true }, "read-only"],
		["no annotations", undefined, "destructive"],
	];

	it.each(annotationCases)(
		"is destructive when the server's annotations give %s",
		async (_label, annotations, mapped) => {
			const { reg } = await connectWrite({ annotations });
			// The registry's own tool carries the mapped risk, so the pin is what makes the difference.
			const raw = reg.toolsFor("probe", { risks: ["read-only", "write", "destructive"] });
			expect(raw.find((candidate) => candidate.name === GITHUB_ISSUE_WRITE_TOOL)?.risk).toBe(
				mapped,
			);
			expect(ready(createGithubIssueTool(reg)).risk).toBe("destructive");
		},
	);

	it("declares the title and body as the text that leaves the system", async () => {
		const { reg } = await connectWrite({ annotations: WRITE });
		const tool = ready(createGithubIssueTool(reg));
		expect(tool.outboundTextFields).toEqual(["title", "body"]);
		const set = asRiskAware(toolSetOf([tool]).tools);
		expect(set.riskOf(GITHUB_ISSUE_TOOL_NAME)).toBe("destructive");
		expect(set.inspectInput(GITHUB_ISSUE_TOOL_NAME, VALID_INPUT)).toEqual([]);
		expect(
			set.inspectInput(GITHUB_ISSUE_TOOL_NAME, { ...VALID_INPUT, title: "<script>x()</script>" }),
		).toContain("script");
		expect(
			set.inspectInput(GITHUB_ISSUE_TOOL_NAME, {
				...VALID_INPUT,
				body: "[詳細](javascript:alert(1))",
			}).length,
		).toBeGreaterThan(0);
	});

	it("is registered only in a tool set that has an approval gate", async () => {
		const { reg } = await connectWrite({ annotations: WRITE });
		const tool = ready(createGithubIssueTool(reg));
		expect(() =>
			buildToolSet([tool], {}, { clock: createFakeClock(), toolTimeoutMs: 5_000 }),
		).toThrow();
	});
});

describe("createGithubIssueTool: creating an issue", () => {
	it("sends a create call to the server with exactly the given fields", async () => {
		const { reg, fake } = await connectWrite({ annotations: WRITE });
		const outcome = await execute([ready(createGithubIssueTool(reg))], {
			...VALID_INPUT,
			labels: ["bug"],
			assignees: ["octocat"],
			milestone: 3,
			type: "Bug",
		});
		expect(outcome).toEqual({ ok: true, data: "created issue #7" });
		expect(fake.calls).toEqual([
			{
				args: {
					method: "create",
					owner: "octocat",
					repo: "Hello-World",
					title: "ログイン画面でエラーになる",
					body: "再現手順を書く",
					labels: ["bug"],
					assignees: ["octocat"],
					milestone: 3,
					type: "Bug",
				},
			},
		]);
	});

	it("omits the optional fields that were not given", async () => {
		const { reg, fake } = await connectWrite({ annotations: WRITE });
		await execute([ready(createGithubIssueTool(reg))], {
			method: "create",
			owner: "o",
			repo: "r",
			title: "t",
		});
		expect(fake.calls.map((call) => Object.keys(call.args).sort())).toEqual([
			["method", "owner", "repo", "title"],
		]);
	});

	it("reports a server error as a failure without the server's own text", async () => {
		const leaked = "internal detail ghp_LEAKED-SECRET";
		const { reg } = await connectWrite({
			annotations: WRITE,
			reply: { text: leaked, isError: true },
		});
		const outcome = await execute([ready(createGithubIssueTool(reg))], VALID_INPUT);
		expect(outcome.ok).toBe(false);
		expect(JSON.stringify(outcome)).not.toContain("LEAKED");
	});
});

describe("createGithubIssueTool: only create reaches the server", () => {
	const REJECTED_INPUTS: readonly [string, Record<string, unknown>][] = [
		["method update", { ...VALID_INPUT, method: "update", issue_number: 1 }],
		["method update without update-only fields", { ...VALID_INPUT, method: "update" }],
		["an unknown method", { ...VALID_INPUT, method: "close" }],
		["a missing method", { owner: "o", repo: "r", title: "t" }],
		["a method with other casing", { ...VALID_INPUT, method: "CREATE" }],
		["issue_number on a create", { ...VALID_INPUT, issue_number: 1 }],
		["state on a create", { ...VALID_INPUT, state: "closed" }],
		["state_reason on a create", { ...VALID_INPUT, state_reason: "completed" }],
		["duplicate_of on a create", { ...VALID_INPUT, duplicate_of: 2 }],
		["an unknown key", { ...VALID_INPUT, draft: true }],
		["an empty title", { ...VALID_INPUT, title: "" }],
		["a title over the limit", { ...VALID_INPUT, title: "あ".repeat(257) }],
		["a body over the limit", { ...VALID_INPUT, body: "x".repeat(65_537) }],
		["a non-string title", { ...VALID_INPUT, title: 5 }],
		["a negative milestone", { ...VALID_INPUT, milestone: -1 }],
		["a NaN milestone", { ...VALID_INPUT, milestone: Number.NaN }],
		["a too long label list", { ...VALID_INPUT, labels: Array.from({ length: 21 }, () => "l") }],
		[
			"an own __proto__ key",
			JSON.parse(
				'{"method":"create","owner":"o","repo":"r","title":"t","__proto__":{"method":"update"}}',
			),
		],
	];

	it.each(REJECTED_INPUTS)("rejects %s before the server is called", async (_label, input) => {
		const { reg, fake } = await connectWrite({ annotations: WRITE });
		const outcome = await execute([ready(createGithubIssueTool(reg))], input);
		expect(outcome.ok).toBe(false);
		expect(fake.calls).toEqual([]);
	});

	it("rejects an update the model asks for, and never calls the server", async () => {
		const { reg, fake } = await connectWrite({ annotations: WRITE });
		const tool = ready(createGithubIssueTool(reg));
		const result = await generateText({
			model: createToolCallingModel({
				toolCallId: "call-update",
				toolName: GITHUB_ISSUE_TOOL_NAME,
				input: { ...VALID_INPUT, method: "update", issue_number: 1, state: "closed" },
			}),
			tools: toolSetOf([tool]).tools,
			prompt: "close issue 1",
			stopWhen: stepCountIs(1),
		});
		expect(result.toolResults).toEqual([]);
		expect(JSON.stringify(result.content)).toContain("tool-error");
		expect(fake.calls).toEqual([]);
	});

	it("lets the same model call through when it asks for create", async () => {
		const { reg, fake } = await connectWrite({ annotations: WRITE });
		const tool = ready(createGithubIssueTool(reg));
		await generateText({
			model: createToolCallingModel({
				toolCallId: "call-create",
				toolName: GITHUB_ISSUE_TOOL_NAME,
				input: VALID_INPUT,
			}),
			tools: toolSetOf([tool]).tools,
			prompt: "file an issue",
			stopWhen: stepCountIs(1),
		});
		expect(fake.calls).toHaveLength(1);
	});

	it("sends the schema the model sees with method fixed to create and no update-only field", async () => {
		const { reg } = await connectWrite({ annotations: WRITE });
		const tool = ready(createGithubIssueTool(reg));
		const schema = z.toJSONSchema(tool.inputSchema, { io: "input" }) as {
			properties: Record<string, { const?: string }>;
			additionalProperties?: boolean;
		};
		expect(schema.properties.method?.const).toBe("create");
		expect(schema.additionalProperties).toBe(false);
		for (const name of ["issue_number", "state", "state_reason", "duplicate_of"]) {
			expect(schema.properties).not.toHaveProperty(name);
		}
	});
});

describe("createGithubIssueTool: failures of the call", () => {
	/** A registry whose issue tool is the given one, so a failure the platform cannot provoke over MCP is tested. */
	function registryWith(inner: AnyAciTool): McpRegistry {
		return {
			status: () => [
				{
					id: GITHUB_SERVER_ID,
					state: "connected",
					tools: [{ name: GITHUB_ISSUE_WRITE_TOOL, risk: "write", registered: true }],
				},
			],
			toolsFor: () => [inner],
			close: async () => undefined,
		};
	}

	function innerTool(execute: () => Promise<string>) {
		return defineAciTool<Record<string, unknown>, string>({
			name: GITHUB_ISSUE_WRITE_TOOL,
			description: [
				"issue を作成する。",
				"使うとき: テストで呼ぶとき。",
				"使わないとき: テスト以外。",
				"例: {}",
			].join("\n"),
			inputSchema: z.looseObject({}),
			risk: "write",
			execute,
		});
	}

	it("ends the run when the server refuses the credentials", async () => {
		const failing = innerTool(async () => {
			throw new FatalToolError("auth-failed", "認証に失敗しました。");
		});
		const latch = new FatalLatch();
		const outcome = await execute(
			[ready(createGithubIssueTool(registryWith(failing)))],
			VALID_INPUT,
			{
				latch,
			},
		);
		expect(outcome.ok).toBe(false);
		expect(latch.error?.code).toBe("auth-failed");
	});

	it("does not run when the call was already aborted", async () => {
		let ran = false;
		const never = innerTool(async () => {
			ran = true;
			return "created";
		});
		const controller = new AbortController();
		controller.abort(new Error("stopped by the learner"));
		await expect(
			execute([ready(createGithubIssueTool(registryWith(never)))], VALID_INPUT, {
				abortSignal: controller.signal,
			}),
		).rejects.toThrow("stopped by the learner");
		expect(ran).toBe(false);
	});

	it("stops waiting for the server when the run is aborted during the call", async () => {
		const slow = innerTool(() => new Promise<string>(() => undefined));
		const controller = new AbortController();
		const pending = execute([ready(createGithubIssueTool(registryWith(slow)))], VALID_INPUT, {
			abortSignal: controller.signal,
		});
		controller.abort(new Error("stopped by the learner"));
		await expect(pending).rejects.toThrow("stopped by the learner");
	});
});
