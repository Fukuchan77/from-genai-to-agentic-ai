import { z } from "zod";
import {
	type AciTool,
	type AciToolContext,
	type AnyAciTool,
	buildToolSet,
	defineAciTool,
	FatalLatch,
	formatInputGuide,
	TOOL_RISKS,
	ToolExecutionError,
	type ToolOutcome,
	type ToolRisk,
} from "../aci";
import { runIrreversible } from "../aci/define-tool";
import { createExternalContentLog } from "../agents/observer";
import type { McpRegistry } from "../mcp/connect";
import { GITHUB_ISSUE_WRITE_TOOL, GITHUB_SERVER_ID } from "../mcp/github";
import type { Clock } from "../ports/clock";
import { createRunSafety } from "./external-content";

/** The name the model sees. The server's own tool name (`issue_write`) also updates issues. */
export const GITHUB_ISSUE_TOOL_NAME = "createGithubIssue";

/** Creating an issue posts text to a third party and cannot be undone, whatever the server's hints say. */
const PINNED_RISK: ToolRisk = "destructive";

const AGENT_ID = "github-issue";

/** A tool set must be given a time limit; `withoutTimeLimit` keeps this one from ever firing. */
const UNUSED_TIMEOUT_MS = 1;

/**
 * For every failure of a request that was sent: a lost connection or a server error does not say
 * whether the issue exists, so a retry could create it twice.
 */
const UNCONFIRMED_NEXT_ACTION =
	"自動で再試行せず、issue が作成されていないかを学習者に確認してもらってください。作り直すには、改めて承認が必要です。";

/** GitHub rejects a title over 256 characters and a body over 65,536. */
const MAX_TITLE_LENGTH = 256;
const MAX_BODY_LENGTH = 65_536;

const DESCRIPTION = [
	"GitHub のリポジトリに issue を 1 件作成する（破壊的。承認が必要）。",
	"使うとき: owner と repo で指すリポジトリに、title と body を持つ新しい issue を作りたいとき。labels、assignees、milestone、type は任意。",
	"使わないとき: 既存の issue を更新・閉じるとき（このツールは作成だけで、method は create しか受け付けない）、issue を読むとき・探すとき。",
	"例: method=create, owner=octocat, repo=Hello-World, title=ログイン画面でエラーになる, body=再現手順を書く",
].join("\n");

/**
 * Strict on purpose: the hosted tool creates and updates with one name, and the connection can
 * only filter by that name. Fixing `method` to `create` and refusing every other key (the update-only
 * `issue_number`, `state`, ...) is what keeps an update from ever reaching the server.
 */
const issueInputSchema = z.strictObject({
	method: z.literal("create").describe("操作の種類。必ず create にする。"),
	owner: z.string().min(1).max(100).describe("リポジトリの所有者（ユーザー名または組織名）。"),
	repo: z.string().min(1).max(100).describe("リポジトリの名前。"),
	title: z
		.string()
		.min(1)
		.max(MAX_TITLE_LENGTH)
		.describe(`issue のタイトル（${MAX_TITLE_LENGTH} 文字以内）。`),
	body: z
		.string()
		.max(MAX_BODY_LENGTH)
		.optional()
		.describe(`issue の本文（${MAX_BODY_LENGTH} 文字以内）。省略すると本文なし。`),
	labels: z
		.array(z.string().min(1).max(50))
		.max(20)
		.optional()
		.describe("付けるラベルの名前の配列。"),
	assignees: z
		.array(z.string().min(1).max(100))
		.max(10)
		.optional()
		.describe("担当者のユーザー名の配列。"),
	milestone: z.number().int().positive().optional().describe("マイルストーンの番号。"),
	type: z.string().min(1).max(100).optional().describe("issue の種類の名前。"),
});

export type GithubIssueInput = z.infer<typeof issueInputSchema>;

export type GithubIssueDisabledReason =
	/** The registry holds no GitHub write connection: the composition root omits it without `GITHUB_TOKEN`. */
	| "token-missing"
	/** The connection exists but the server could not be reached or refused it. */
	| "server-unavailable"
	/** The server answered but offers no issue tool under the allow-list (a read-only connection, say). */
	| "tool-unavailable";

export type GithubIssueToolResult =
	| { readonly status: "ready"; readonly tool: AciTool<GithubIssueInput, string> }
	| {
			readonly status: "disabled";
			readonly reason: GithubIssueDisabledReason;
			/** Learner-facing text; holds no secret. */
			readonly message: string;
	  };

const DISABLED_MESSAGES: Readonly<Record<GithubIssueDisabledReason, string>> = {
	"token-missing":
		"GitHub の書き込み接続がありません（環境変数 GITHUB_TOKEN が未設定です）。issue 作成ツールは無効です。",
	"server-unavailable":
		"GitHub のサーバーに接続できないため、issue 作成ツールは無効です。接続の状態を確認してください。",
	"tool-unavailable":
		"GitHub のサーバーが issue 作成ツールを公開していないため、このツールは無効です。",
};

function disabled(reason: GithubIssueDisabledReason): GithubIssueToolResult {
	return { status: "disabled", reason, message: DISABLED_MESSAGES[reason] };
}

/** The stricter of two risk classes (`read-only` < `write` < `destructive`). */
function stricterRisk(left: ToolRisk, right: ToolRisk): ToolRisk {
	return TOOL_RISKS.indexOf(left) >= TOOL_RISKS.indexOf(right) ? left : right;
}

/**
 * The inner tool set's clock, whose time limit never fires: the wait for the server has no upper
 * bound on purpose. A limit (or a stop) that cancelled the request would report a failure for an
 * issue the server may still create, and invite a retry that creates it twice.
 */
function withoutTimeLimit(clock: Clock): Clock {
	return { now: () => clock.now(), timeoutSignal: () => new AbortController().signal };
}

/**
 * Calls the registry's tool. It is a `write` or `destructive` tool that only `buildToolSet` can
 * convert, so it runs through a private tool set. That set is reachable only from the outer tool,
 * which `buildToolSet` has already put behind the run's approval gate, so the handle it gets just
 * carries the approval the outer call ran under. The outer call's abort signal is not handed on,
 * for the reason given on `withoutTimeLimit`.
 *
 * The set needs a run safety because the inner tool returns outside content, but this one records
 * nothing: only `execute` is called here, and the outer tool declares the same kind of content, so
 * the run's own safety delimits the result and marks the run.
 */
async function callRegistryTool(
	inner: AnyAciTool,
	input: GithubIssueInput,
	context: AciToolContext,
): Promise<string> {
	const latch = new FatalLatch();
	const { tools } = buildToolSet(
		[inner],
		{},
		{
			clock: withoutTimeLimit(context.clock),
			toolTimeoutMs: UNUSED_TIMEOUT_MS,
			fatal: latch,
			gate: { approvalIdOf: () => context.approvalId },
			safety: createRunSafety({ log: createExternalContentLog() }),
		},
	);
	const converted = tools[inner.name];
	if (converted?.execute === undefined) {
		throw new ToolExecutionError("GitHub の issue 作成ツールを実行できません。", {
			nextAction: "ツールを使わずに回答してください。",
		});
	}
	const outcome = (await converted.execute(input, {
		toolCallId: context.toolCallId,
		messages: [],
		context: undefined,
	})) as ToolOutcome<string>;
	// An authentication failure must end the run, so hand it to the outer tool's own latch.
	if (latch.error !== undefined) throw latch.error;
	if (!outcome.ok) {
		throw new ToolExecutionError(outcome.failure.summary, {
			nextAction: UNCONFIRMED_NEXT_ACTION,
		});
	}
	return outcome.data;
}

/**
 * Takes the issue-creation tool out of the registry's GitHub write connection and puts the platform's
 * own definition in front of it: the risk is pinned to `destructive` (never below what the server's
 * annotations map to), the title and body are inspected before approval, and the input is the strict
 * `method: "create"` schema, so an update never reaches the server. Without a GitHub write connection
 * (no `GITHUB_TOKEN`) the result is `disabled`, so the rest of an agent's tools still work.
 */
export function createGithubIssueTool(registry: McpRegistry): GithubIssueToolResult {
	const server = registry.status().find((status) => status.id === GITHUB_SERVER_ID);
	if (server === undefined) return disabled("token-missing");
	if (server.state !== "connected") return disabled("server-unavailable");
	const registered = server.tools.some(
		(tool) => tool.name === GITHUB_ISSUE_WRITE_TOOL && tool.registered,
	);
	if (!registered) return disabled("tool-unavailable");

	const inner = registry
		.toolsFor(AGENT_ID, {
			allow: { [GITHUB_SERVER_ID]: [GITHUB_ISSUE_WRITE_TOOL] },
			risks: TOOL_RISKS,
		})
		.find((candidate) => candidate.name === GITHUB_ISSUE_WRITE_TOOL);
	if (inner === undefined) return disabled("tool-unavailable");

	const tool = defineAciTool<GithubIssueInput, string>({
		name: GITHUB_ISSUE_TOOL_NAME,
		description: DESCRIPTION,
		inputSchema: issueInputSchema,
		risk: stricterRisk(inner.risk, PINNED_RISK),
		// The server's reply is content from outside, like any MCP result.
		externalContent: "mcp-response",
		outboundTextFields: ["title", "body"],
		execute: async (input, context) => {
			// `execute` can be called without the SDK's validation, so the schema is enforced here too.
			const parsed = issueInputSchema.safeParse(input);
			if (!parsed.success) {
				throw new ToolExecutionError(formatInputGuide(parsed.error, issueInputSchema));
			}
			// A run that was already stopped or timed out sends nothing; once the request is on its
			// way, the outcome is what the server answers, not the time limit.
			return runIrreversible(context, () => callRegistryTool(inner, parsed.data, context));
		},
	});
	return { status: "ready", tool };
}
