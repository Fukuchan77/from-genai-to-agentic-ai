import {
	buildToolSet,
	compareApproaches,
	FatalLatch,
	type RunMetrics,
} from "@platform/ai-core/aci";
import {
	type AgentRunSummary,
	createExternalContentLog,
	createGuardedAgent,
} from "@platform/ai-core/agents";
import { DEFAULT_INPUT_LIMITS } from "@platform/ai-core/config";
import { defineSystemPrompt } from "@platform/ai-core/context";
import { PlatformError } from "@platform/ai-core/errors";
import {
	compareUserText,
	FILES_SERVER_ID,
	MCP_COMPARE_APPROACHES,
	MCP_COMPARE_TOOLS,
	type McpCompareApproach,
	type McpCompareRequest,
	type McpRegistry,
	mcpCompareRequestSchema,
} from "@platform/ai-core/mcp";
import { ollamaRuntimeOptions } from "@platform/ai-core/models";
import { createTracingObserver, withRunSpan } from "@platform/ai-core/observability";
import { createRunSafety, type InjectionKind } from "@platform/ai-core/safety";
import { toErrorResponse } from "@/lib/server/errors";
import { type GuardPolicy, guardRequest } from "@/lib/server/guard";
import { getMcpRegistry, getPlatform, type Platform } from "@/lib/server/platform";

// POST /api/mcp/compare: the same task done with one high-level tool and with
// low-level tools in combination. Each way is one guarded agent run, measured in steps and tokens;
// `compareApproaches` turns the two measurements into the comparison. A run that did not finish is
// reported as an error and no ratio is computed. The response holds no content, only measurements
// and what the injection detector found in what the runs read (`injectionWarnings`).

export const dynamic = "force-dynamic";

const POLICY: GuardPolicy<McpCompareRequest> = {
	schema: mcpCompareRequestSchema,
	limits: DEFAULT_INPUT_LIMITS,
	// The body is a task name and a model: nothing in it needs a content limit.
	inspect: () => undefined,
};

// Both compared runs get the same prompt, so the comparison measures the tools, not the wording.
const COMPARE_PROMPT = defineSystemPrompt({
	id: "mcp-compare",
	version: "1.0.0",
	goal: "あなたはファイルを調べるアシスタントです。ツールで確かめてから、日本語で簡潔に答えます。",
	boundaries: ["割り当てられたツールだけを使います。", "ファイルの書き込みや削除はしません。"],
	priorities: ["ツールで確かめた内容を、推測より優先します。", "答えは簡潔にします。"],
});

interface MeasuredRun extends RunMetrics {
	readonly stopReason: AgentRunSummary["stopReason"];
	readonly toolsCalled: readonly string[];
	/** Set when the run did not finish; the message is vetted text, never a raw error. */
	readonly error?: { readonly code: string; readonly message: string };
}

/** What the learner is shown about injection phrasing in content a run read; never the content. */
interface ComparisonWarning {
	readonly kinds: readonly InjectionKind[];
	readonly source: string;
}

function metricsOf(summary: AgentRunSummary): MeasuredRun {
	const failed = summary.stopReason !== "completed";
	return {
		steps: summary.steps,
		tokens: summary.totalTokens.input + summary.totalTokens.output,
		stopReason: summary.stopReason,
		toolsCalled: summary.toolsCalled,
		...(failed ? { failed: true as const } : {}),
		...(summary.error ? { error: summary.error } : {}),
	};
}

async function runApproach(options: {
	readonly platform: Platform;
	readonly registry: McpRegistry;
	readonly approach: McpCompareApproach;
	readonly task: McpCompareRequest["task"];
	readonly signal: AbortSignal;
	readonly resolved: Awaited<ReturnType<Platform["gateway"]["resolve"]>>;
	/** Collects the warnings of the request; each run still has its own guard. */
	readonly warnings: ComparisonWarning[];
}): Promise<MeasuredRun> {
	const { platform, registry, approach, task, signal, resolved, warnings } = options;
	// A root span for each way, so the two show as two runs.
	const runSpan = { runId: crypto.randomUUID() };
	return withRunSpan(`mcp-compare-${approach}-run`, runSpan, async () => {
		const mcpTools = registry.toolsFor(`mcp-compare-${approach}`, {
			allow: { [FILES_SERVER_ID]: MCP_COMPARE_TOOLS[approach] },
		});
		const safety = createRunSafety({
			log: createExternalContentLog(),
			onWarning: ({ source, findings }) => {
				warnings.push({ kinds: findings.map((finding) => finding.kind), source });
			},
		});
		const { tools } = buildToolSet(
			mcpTools,
			{},
			{ ...platform.toolRuntime, fatal: new FatalLatch(), safety },
		);
		const agent = createGuardedAgent({
			model: resolved.model,
			instructions: COMPARE_PROMPT.render(),
			tools,
			limits: platform.config.agent,
			clock: platform.clock,
			signal,
			observers: [createTracingObserver()],
			...ollamaRuntimeOptions(resolved.entry),
		});
		try {
			await agent.agent.generate({
				prompt: compareUserText(task, approach),
				abortSignal: agent.abortSignal,
			});
		} catch {
			// The summary below records the failure with a vetted message; the raw error stays here.
		}
		return metricsOf(await agent.done);
	});
}

export async function POST(request: Request): Promise<Response> {
	try {
		const platform = await getPlatform();
		const guarded = await guardRequest(request, POLICY, {
			limiter: platform.limiter,
			mode: platform.mode,
		});
		if (!guarded.ok) return guarded.response;
		const { body } = guarded;

		const registry = await getMcpRegistry();
		const files = registry.status().find((server) => server.id === FILES_SERVER_ID);
		if (files?.state !== "connected") {
			throw new PlatformError(
				"provider-unavailable",
				"比較に使うファイルサーバーに接続できていません。/api/mcp/servers で状態を確認してください。",
			);
		}

		const resolved = await platform.gateway.resolve({
			purpose: "chat",
			...(body.modelId ? { modelId: body.modelId } : {}),
			require: ["tools"],
		});

		const injectionWarnings: ComparisonWarning[] = [];
		// One after the other, so the two runs never compete for the same rate limit or model.
		const [highLevel, lowLevel] = [
			await runApproach({
				platform,
				registry,
				approach: MCP_COMPARE_APPROACHES[0],
				task: body.task,
				signal: request.signal,
				resolved,
				warnings: injectionWarnings,
			}),
			await runApproach({
				platform,
				registry,
				approach: MCP_COMPARE_APPROACHES[1],
				task: body.task,
				signal: request.signal,
				resolved,
				warnings: injectionWarnings,
			}),
		];
		return Response.json({
			highLevel,
			lowLevel,
			comparison: compareApproaches({ highLevel, lowLevel }),
			injectionWarnings,
		});
	} catch (error) {
		return toErrorResponse(error);
	}
}
