import type { FinishReason, LanguageModel, ModelMessage, ToolSet, UIMessageChunk } from "ai";
import { FatalLatch } from "../aci/fatal";
import { asRiskAware, buildToolSet } from "../aci/tool-set";
import type { AnyAciTool, DisabledTool } from "../aci/types";
import {
	AGENT_RUN_ERROR_MESSAGE,
	type AgentRunSummary,
	createGuardedAgent,
	type GuardedAgent,
	type LoopLimits,
	type TelemetrySettings,
} from "../agents/guarded-agent";
import { createExternalContentLog } from "../agents/observer";
import type { StopReason } from "../agents/stop-reason";
import { FEATURE_REQUIREMENTS } from "../config/feature-requirements";
import type { CompactionSummarizer } from "../context/compaction";
import { createAgentMemory, type MemoryKind } from "../context/memory/agent-memory";
import { PlatformError } from "../errors";
import { type CreateFileToolsOptions, createFileTools } from "../files/tools";
import type { Mailbox } from "../helpdesk/mailbox";
import { createReadTicketTool, createSendHelpdeskReplyTool } from "../helpdesk/reply-tool";
import type { TicketStore } from "../helpdesk/ticket-store";
import type { McpRegistry } from "../mcp/connect";
import { ollamaRuntimeOptions } from "../models/runtime-options";
import type { ModelEntry } from "../models/types";
import { createTracingObserver, withRunSpan } from "../observability/span";
import type { Clock } from "../ports/clock";
import type { RagDatabase } from "../rag/db";
import type { ApprovalBinding, ApprovalGate, ApprovalRequestedPart } from "./approval-gate";
import { createRunSafety, type InjectionWarning } from "./external-content";
import { createGithubIssueTool, GITHUB_ISSUE_TOOL_NAME } from "./github-issue";
import { allDecided, type PendingApproval, type PendingRun, recordDecision } from "./pending-run";
import { SAFETY_SYSTEM_PROMPT } from "./prompt";
import { createSanitizingUIStream } from "./sanitize";

/** What the safety agent's tools and memory work on; the composition root builds it. */
export interface SafetyToolDeps {
	/** The workspace the file tools are limited to. */
	readonly files: CreateFileToolsOptions;
	readonly tickets: Pick<TicketStore, "get">;
	readonly mailbox: Pick<Mailbox, "send">;
	/** Holds the GitHub write connection; without one the issue tool is left out. */
	readonly github: McpRegistry;
	/** Stores the run's notes. */
	readonly db: RagDatabase;
	/** Summarizes the older part of a long run. */
	readonly summarizer: CompactionSummarizer;
	/** Further tools, offered after the fixed ones and within the agent's tool limit. */
	readonly extra?: readonly AnyAciTool[] | undefined;
}

export interface StartSafetyRunParams {
	/** Issued by the server; approvals, notes and traces of the run are kept under it. */
	readonly runId: string;
	readonly prompt: string;
	readonly model: LanguageModel;
	/** The catalog entry of `model`. */
	readonly entry: ModelEntry;
	/** Leaves every writing and destructive tool out of what the model is given. */
	readonly readOnly: boolean;
	readonly tools: SafetyToolDeps;
	/** The same gate must later resume the run: it holds the ledger and the signing key. */
	readonly gate: ApprovalGate;
	readonly limits: LoopLimits;
	readonly clock: Clock;
	readonly signal: AbortSignal;
	readonly telemetry?: TelemetrySettings | undefined;
	readonly onWarning?: ((warning: InjectionWarning) => void) | undefined;
}

/** The learner's answer to one approval request of a stopped run. */
export interface ApprovalAnswer {
	readonly approvalId: string;
	readonly approved: boolean;
}

/** The run's ID and read-only mode come from `pending`, not from the caller. */
export interface ResumeSafetyRunParams
	extends Omit<StartSafetyRunParams, "runId" | "prompt" | "readOnly"> {
	/** What `settled` handed back when the run stopped, with any answer recorded on it since. */
	readonly pending: PendingRun;
	/** The answers not yet recorded on `pending`; together they must answer every request. */
	readonly decisions: readonly ApprovalAnswer[];
}

export type SafetyRunSettled =
	| { readonly status: "finished"; readonly summary: AgentRunSummary }
	| { readonly status: "awaiting-approval"; readonly pending: PendingRun };

export interface SafetyRunHandle {
	/**
	 * The run as UI message chunks with its text sanitized. The run does not wait for it to be read;
	 * cancelling it aborts the run.
	 */
	readonly stream: ReadableStream<UIMessageChunk>;
	/**
	 * How the run ended, or what to keep of it until the learner decides. Never rejects. A run that
	 * was aborted or cancelled issues no approval; when that happens after the issue, expiring the
	 * approvals is up to the caller.
	 */
	readonly settled: Promise<SafetyRunSettled>;
	/** The tools this run was not given, and why. */
	readonly disabled: readonly DisabledTool[];
}

/** Long-term semantic memory is not part of this agent. */
const MEMORY: readonly MemoryKind[] = ["short-term", "state"];

const RUN_SPAN_NAME = "safety-run";

/** A run that was cut off leaves nothing to approve. */
const CUT_OFF: ReadonlySet<StopReason> = new Set(["aborted", "timeout", "error"]);

/**
 * How a step ends in which the SDK has run every call that needed no approval. After any other
 * reason it runs none, but still asks for approval: calls beside the request would have no result,
 * and no model takes such messages again. A step with nothing beside the request could be resumed,
 * but its answer was cut off as well, so it is not kept either.
 */
const CALLS_RAN: ReadonlySet<FinishReason> = new Set<FinishReason>(["stop", "tool-calls"]);

// Fixed sentences: a denial reason goes back to the model.
const DENIED_REASON = "The learner denied this action, so it was not run.";
const UNRECORDED_REASON = "The approval could not be recorded, so the action was not run.";

/** What differs between the parts of one run that stops for approval. */
interface Segment {
	readonly messages: readonly ModelMessage[];
	readonly readOnly: boolean;
	/** True when an earlier part read content from outside. */
	readonly tainted: boolean;
	/** What the earlier parts used. */
	readonly used: Pick<PendingRun, "usedSteps" | "usedTokens" | "usedMs">;
}

type RunSettings = Omit<StartSafetyRunParams, "prompt" | "readOnly">;

function buildSafetyTools(deps: SafetyToolDeps, memory: readonly AnyAciTool[]) {
	const issue = createGithubIssueTool(deps.github);
	const tools: AnyAciTool[] = [
		...createFileTools(deps.files),
		createReadTicketTool(deps.tickets),
		createSendHelpdeskReplyTool({ mailbox: deps.mailbox, tickets: deps.tickets }),
		...(issue.status === "ready" ? [issue.tool] : []),
		...memory,
		...(deps.extra ?? []),
	];
	const unavailable: DisabledTool[] =
		issue.status === "ready"
			? []
			: [
					{
						name: GITHUB_ISSUE_TOOL_NAME,
						reason: issue.reason,
						requiredEnv: issue.reason === "token-missing" ? FEATURE_REQUIREMENTS["github-mcp"] : [],
					},
				];
	return { tools, unavailable };
}

/** The calls the SDK stopped at to ask the learner; its own denials are marked automatic. */
async function learnerRequests(
	result: Awaited<ReturnType<GuardedAgent<ToolSet>["agent"]["stream"]>>,
): Promise<ApprovalRequestedPart[]> {
	const content = await result.content;
	return content.flatMap((part) =>
		part.type === "tool-approval-request" && part.isAutomatic !== true
			? [
					{
						approvalId: part.approvalId,
						toolCallId: part.toolCall.toolCallId,
						toolName: part.toolCall.toolName,
						input: part.toolCall.input,
					},
				]
			: [],
	);
}

/** For a run stopped after its model was done, which its own summary does not know. */
function aborted(summary: AgentRunSummary): AgentRunSummary {
	return Object.freeze({ ...summary, stopReason: "aborted", error: undefined });
}

function failed(summary: AgentRunSummary): AgentRunSummary {
	return Object.freeze({
		...summary,
		stopReason: "error",
		error: Object.freeze({ code: "unexpected", message: AGENT_RUN_ERROR_MESSAGE }),
	});
}

/** A request the ledger refused can never be approved, so the run that made it cannot go on. */
function recordRefusals(
	gate: ApprovalGate,
	runId: string,
	requests: readonly ApprovalRequestedPart[],
	refusals: ReturnType<ApprovalBinding["onRequested"]>,
): void {
	for (const { approvalId, reason } of refusals) {
		const request = requests.find((each) => each.approvalId === approvalId);
		if (request === undefined) continue;
		const { toolName, input } = request;
		try {
			gate.record({ runId, approvalId, toolName, input, decision: "denied", reason });
		} catch {
			// The call does not run either way, and the gate remembers that its log is failing.
		}
	}
	// The requests of the same step that were issued must not stay usable.
	gate.ledger.expireRun(runId, "aborted");
}

/**
 * Runs the agent from `segment.messages` until it ends or stops for approval. The agent is built
 * before anything runs, so a configuration error is thrown to the caller.
 */
function runSegment(run: RunSettings, segment: Segment): SafetyRunHandle {
	const { runId, entry, gate, limits, clock } = run;
	const cancelled = new AbortController();
	const signal = AbortSignal.any([run.signal, cancelled.signal]);
	const safety = createRunSafety({
		log: createExternalContentLog(),
		onWarning: run.onWarning,
		initiallyTainted: segment.tainted,
	});
	const memory = createAgentMemory(
		{ scope: `safety:${runId}`, kinds: MEMORY },
		{
			db: run.tools.db,
			summarizer: run.tools.summarizer,
			entry,
			clock,
			// The run's abort does not reach `prepareStep`, so the summarizer gets its own.
			signal: AbortSignal.any([signal, clock.timeoutSignal(limits.maxDurationMs)]),
		},
	);
	const { tools, unavailable } = buildSafetyTools(run.tools, memory.tools);
	const built = buildToolSet(
		tools,
		{},
		{
			clock,
			toolTimeoutMs: limits.toolTimeoutMs,
			fatal: new FatalLatch(),
			gate: gate.handle(runId),
			safety,
			mode: segment.readOnly ? "read-only" : "normal",
		},
	);
	const binding = gate.bind({
		runId,
		tools: asRiskAware(built.tools),
		safety,
		interactive: true,
	});
	const guarded = createGuardedAgent({
		model: run.model,
		instructions: SAFETY_SYSTEM_PROMPT.render(),
		tools: built.tools,
		approval: binding,
		limits,
		clock,
		signal,
		prepareStep: memory.prepareStep,
		telemetry: run.telemetry,
		...ollamaRuntimeOptions(entry),
	});

	let output: ReadableStreamDefaultController<UIMessageChunk> | undefined;
	let source: ReadableStreamDefaultReader<UIMessageChunk> | undefined;
	const stream = new ReadableStream<UIMessageChunk>({
		start(controller) {
			output = controller;
		},
		async cancel() {
			// Abort first, so the run is summed up as aborted before its stream closes.
			cancelled.abort();
			await source?.cancel().catch(() => undefined);
		},
	});
	// A cancelled stream takes nothing more.
	const send = (chunk: UIMessageChunk) => {
		if (!cancelled.signal.aborted) output?.enqueue(chunk);
	};

	/** Stays pending until the run has ended, which keeps the run's span open for all of it. */
	async function drive(traceParent: string | undefined): Promise<SafetyRunSettled> {
		const tracing = createTracingObserver();
		const finished = (summary: AgentRunSummary): SafetyRunSettled => {
			tracing.onRunEnd(summary);
			return { status: "finished", summary };
		};
		const fail = async (error: unknown): Promise<AgentRunSummary> => {
			// `onError` settles the run and gives the fixed text; the raw error is dropped.
			send({ type: "error", errorText: guarded.onError(error) });
			return guarded.done;
		};
		try {
			const result = await guarded.agent.stream({
				messages: [...segment.messages],
				abortSignal: guarded.abortSignal,
			});
			source = createSanitizingUIStream(
				result.toUIMessageStream({ onError: guarded.onError }),
			).getReader();
			// Read here rather than on demand: the run ends even if nobody reads the stream.
			for (let next = await source.read(); !next.done; next = await source.read()) {
				send(next.value);
			}
			const summary = await guarded.done;
			if (CUT_OFF.has(summary.stopReason)) return finished(summary);

			const approvals = await learnerRequests(result);
			if (approvals.length === 0) return finished(summary);
			const messages = [...segment.messages, ...(await result.responseMessages)];
			const finishReason = await result.finishReason;
			// Nothing may be awaited from here to the issue, or a stop in between would go unseen.
			if (signal.aborted) return finished(aborted(summary));
			if (!CALLS_RAN.has(finishReason)) {
				send({ type: "error", errorText: AGENT_RUN_ERROR_MESSAGE });
				return finished(failed(summary));
			}
			const refusals = binding.onRequested(approvals);
			if (refusals.length > 0) {
				recordRefusals(gate, runId, approvals, refusals);
				send({ type: "error", errorText: AGENT_RUN_ERROR_MESSAGE });
				return finished(failed(summary));
			}
			return {
				status: "awaiting-approval",
				pending: {
					runId,
					messages,
					approvals,
					taint: safety.tainted(),
					usedSteps: segment.used.usedSteps + summary.steps,
					// What the token budget counts.
					usedTokens:
						segment.used.usedTokens + summary.totalTokens.input + summary.totalTokens.output,
					usedMs: segment.used.usedMs + summary.elapsedMs,
					readOnly: segment.readOnly,
					traceParent,
				},
			};
		} catch (error) {
			const summary = await fail(error);
			// A fault after the model was done still left the run unfinished.
			return finished(CUT_OFF.has(summary.stopReason) ? summary : failed(summary));
		} finally {
			if (!cancelled.signal.aborted) output?.close();
		}
	}

	return {
		stream,
		settled: withRunSpan(RUN_SPAN_NAME, { runId }, drive),
		disabled: [...built.disabled, ...unavailable],
	};
}

/**
 * Starts a run of the safety agent: file, help-desk, GitHub and note tools behind the approval
 * gate. A destructive call, or a writing call once the run has read content from outside, stops the
 * run: `settled` then holds what is needed to resume it, and the requests are recorded in the
 * gate's ledger.
 */
export function startSafetyRun(params: StartSafetyRunParams): SafetyRunHandle {
	const { prompt, readOnly, ...run } = params;
	return runSegment(run, {
		messages: [{ role: "user", content: prompt }],
		readOnly,
		tainted: false,
		used: { usedSteps: 0, usedTokens: 0, usedMs: 0 },
	});
}

/**
 * Matches the answers to the waiting requests and spends the approvals: all of them, or, when this
 * throws, none.
 */
function spendApprovals(
	gate: ApprovalGate,
	pending: PendingRun,
	decisions: readonly ApprovalAnswer[],
): readonly PendingApproval[] {
	const answered = decisions.reduce(
		(run, { approvalId, approved }) => recordDecision(run, approvalId, approved),
		pending,
	);
	if (!allDecided(answered)) {
		throw new PlatformError("invalid-request", "Not every approval of this run has a decision.", {
			reason: "undecided",
		});
	}
	const verdict = gate.ledger.consumeAll(
		answered.approvals.map(({ approvalId, toolCallId, input }) => ({
			runId: answered.runId,
			approvalId,
			toolCallId,
			input,
		})),
	);
	if (!verdict.ok) {
		throw new PlatformError(
			"invalid-request",
			"The answer does not match an approval request that can still be answered.",
			{ reason: verdict.reason },
		);
	}
	return answered.approvals;
}

/**
 * Writes one answer to the audit log and turns it into the response the SDK acts on. Only `true`
 * approves. An approval that cannot be recorded is answered as a denial, so no approved action runs
 * without a record of it.
 */
function recordAnswer(gate: ApprovalGate, runId: string, approval: PendingApproval) {
	const { approvalId, toolName, input } = approval;
	const entry = { runId, approvalId, toolName, input };
	let approved = approval.decision === true;
	let reason = DENIED_REASON;
	try {
		gate.record({ ...entry, decision: approved ? "approved" : "denied" });
	} catch {
		if (approved) {
			approved = false;
			reason = UNRECORDED_REASON;
			try {
				gate.record({ ...entry, decision: "denied", reason });
			} catch {
				// The call does not run either way, and the gate remembers that its log is failing.
			}
		}
	}
	return {
		type: "tool-approval-response" as const,
		approvalId,
		approved,
		...(approved ? {} : { reason }),
	};
}

/**
 * Continues a run that stopped for approval, once every request has an answer: an approved call
 * runs with the input it was asked for, a denied one is reported to the model as denied, and the
 * agent goes on. The run is tainted from the start if it was when it stopped.
 *
 * Throws a `PlatformError` with `details.reason`, and runs and spends nothing, when a request is
 * left unanswered or an answer does not match a request that can still be answered. A
 * configuration error is thrown as at the start, but by then the approvals are spent.
 */
export function resumeSafetyRun(params: ResumeSafetyRunParams): SafetyRunHandle {
	const { pending, decisions, ...settings } = params;
	const run = { ...settings, runId: pending.runId };
	const approvals = spendApprovals(run.gate, pending, decisions);
	const answers: ModelMessage = {
		role: "tool",
		content: approvals.map((approval) => recordAnswer(run.gate, run.runId, approval)),
	};
	return runSegment(run, {
		messages: [...pending.messages, answers],
		readOnly: pending.readOnly,
		tainted: pending.taint,
		used: pending,
	});
}
