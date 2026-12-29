import {
	type FinishReason,
	InvalidToolApprovalError,
	InvalidToolApprovalSignatureError,
	type LanguageModel,
	type ModelMessage,
	ToolCallNotFoundForApprovalError,
	type ToolSet,
	type UIMessageChunk,
} from "ai";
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
import type { LedgerFailureReason } from "./approval-ledger";
import { createRunSafety, type InjectionWarning } from "./external-content";
import { createGithubIssueTool, GITHUB_ISSUE_TOOL_NAME } from "./github-issue";
import {
	allDecided,
	exhaustedStopReason,
	mergeSegment,
	type PendingApproval,
	type PendingRun,
	type RunUsage,
	recordDecision,
	remainingBudget,
} from "./pending-run";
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

/**
 * The run's ID and read-only mode come from `pending`, not from the caller. `limits` are those of
 * the whole run, as at the start: what the earlier segments used is taken off them here.
 */
export interface ResumeSafetyRunParams
	extends Omit<StartSafetyRunParams, "runId" | "prompt" | "readOnly"> {
	/** What `settled` handed back when the run stopped, with any answer recorded on it since. */
	readonly pending: PendingRun;
	/** The answers not yet recorded on `pending`; together they must answer every request. */
	readonly decisions: readonly ApprovalAnswer[];
}

export type SafetyRunSettled =
	/** `summary` covers the whole run, the parts before each wait for approval included. */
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
	/** The tools this run was not given, and why; empty when it ended without building an agent. */
	readonly disabled: readonly DisabledTool[];
}

/**
 * What became of the answers. Unless the run was resumed, nothing ran, no approval was spent and
 * `pending` is unchanged, and the answer named by `approvalId` is in the audit log if that can be
 * written. `resumed` says the answers were taken: the run may end at once, when a limit has
 * nothing left.
 */
export type ResumeSafetyRunResult =
	| { readonly status: "resumed"; readonly run: SafetyRunHandle }
	/**
	 * The answer does not match a waiting request. The right answers can still resume the run,
	 * unless its approvals were already spent (`consumed`).
	 */
	| {
			readonly status: "rejected";
			readonly approvalId: string;
			readonly reason: Exclude<LedgerFailureReason, "expired"> | "already-decided";
	  }
	/** The request expired while it was waiting; it can never be answered again. */
	| { readonly status: "expired"; readonly approvalId: string };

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
const overReason = (stopReason: RunOver) =>
	`The learner approved this action, but the run had already ended (${stopReason}), so it was not run.`;
/** How a run that takes no more work ended. */
type RunOver = NonNullable<ReturnType<typeof exhaustedStopReason>> | "aborted";
/** Shown to the learner, who approved the action and must not read that it was refused. */
const OVER_TEXTS: Readonly<Record<RunOver, string>> = {
	"step-limit": "ステップ数の上限に達していた",
	"token-budget": "トークン数の上限に達していた",
	timeout: "実行時間の上限に達していた",
	aborted: "実行が中断されていた",
};

const NOTHING_USED: RunUsage = {
	usedSteps: 0,
	usedTokens: { input: 0, output: 0, cacheRead: 0, reasoning: 0 },
	usedMs: 0,
	toolsCalled: [],
};

/** What differs between the parts of one run that stops for approval. */
interface Segment {
	readonly messages: readonly ModelMessage[];
	readonly readOnly: boolean;
	/** True when an earlier part read content from outside. */
	readonly tainted: boolean;
	/** What the earlier parts used. */
	readonly used: RunUsage;
	/** The run's root span, when an earlier part had one. */
	readonly traceParent: string | undefined;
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
 * before anything runs, so a configuration error is thrown to the caller. `run.limits` are those of
 * this segment alone. `onFault` is given every raw error of the run, which goes nowhere else.
 */
function runSegment(
	run: RunSettings,
	segment: Segment,
	onFault: (error: unknown) => void = () => {},
): SafetyRunHandle {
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
		// Observers hear of the run once, where it ends, and then of all of it.
		const finished = (segmentSummary: AgentRunSummary): SafetyRunSettled => {
			const summary = mergeSegment(segment.used, segmentSummary);
			tracing.onRunEnd(summary);
			return { status: "finished", summary };
		};
		// Settles the run and gives the fixed text; the raw error goes no further than `onFault`.
		const onError = (error: unknown): string => {
			onFault(error);
			return guarded.onError(error);
		};
		const fail = async (error: unknown): Promise<AgentRunSummary> => {
			send({ type: "error", errorText: onError(error) });
			return guarded.done;
		};
		try {
			const result = await guarded.agent.stream({
				messages: [...segment.messages],
				abortSignal: guarded.abortSignal,
			});
			source = createSanitizingUIStream(result.toUIMessageStream({ onError })).getReader();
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
			const soFar = mergeSegment(segment.used, summary);
			return {
				status: "awaiting-approval",
				pending: {
					runId,
					messages,
					approvals,
					taint: safety.tainted(),
					usedSteps: soFar.steps,
					usedTokens: soFar.totalTokens,
					usedMs: soFar.elapsedMs,
					toolsCalled: soFar.toolsCalled,
					readOnly: segment.readOnly,
					// Later segments hang under the first one's span, not under each other.
					traceParent: segment.traceParent ?? traceParent,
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
		settled: withRunSpan(RUN_SPAN_NAME, { runId, traceParent: segment.traceParent }, drive),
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
		used: NOTHING_USED,
		traceParent: undefined,
	});
}

/** An answer that matches no request that can still be answered. */
interface Mismatch {
	readonly approvalId: string;
	readonly reason: LedgerFailureReason | "already-decided";
}

/**
 * Matches the answers to the waiting requests and spends the approvals: all of them, or, when one
 * answer does not match, none.
 */
function spendApprovals(
	gate: ApprovalGate,
	pending: PendingRun,
	decisions: readonly ApprovalAnswer[],
): { readonly approvals: readonly PendingApproval[] } | { readonly mismatch: Mismatch } {
	let answered = pending;
	for (const { approvalId, approved } of decisions) {
		const asked = answered.approvals.find((each) => each.approvalId === approvalId);
		if (asked === undefined) return { mismatch: { approvalId, reason: "unknown" } };
		if (asked.decision !== undefined) {
			return { mismatch: { approvalId, reason: "already-decided" } };
		}
		answered = recordDecision(answered, approvalId, approved);
	}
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
		return { mismatch: { approvalId: verdict.approvalId, reason: verdict.reason } };
	}
	return { approvals: answered.approvals };
}

/** Writes an answer that runs nothing to the audit log. */
function recordRefusedAnswer(
	gate: ApprovalGate,
	pending: PendingRun,
	approvalId: string,
	reason: string,
): void {
	const asked = pending.approvals.find((each) => each.approvalId === approvalId);
	try {
		gate.record({
			runId: pending.runId,
			approvalId,
			// An ID the run never issued belongs to no tool.
			toolName: asked?.toolName ?? "",
			input: asked?.input ?? null,
			decision: reason === "expired" ? "expired" : "rejected",
			reason,
		});
	} catch {
		// Nothing runs either way, and the gate remembers that its log is failing.
	}
}

/** An HMAC-SHA-256 in base64url without padding, which is how the SDK signs a request. */
const SIGNATURE_SHAPE = /^[\w-]{43}$/u;

/**
 * Empties each request signature that has not even the shape of one. The SDK would fail to decode
 * it with an error that names no approval; an empty one it refuses as a wrong signature.
 */
function withReadableSignatures(messages: readonly ModelMessage[]): ModelMessage[] {
	return messages.map((message) => {
		if (message.role !== "assistant" || !Array.isArray(message.content)) return message;
		const content = message.content.map((part) =>
			part?.type === "tool-approval-request" &&
			part.signature !== undefined &&
			!(typeof part.signature === "string" && SIGNATURE_SHAPE.test(part.signature))
				? { ...part, signature: "" }
				: part,
		);
		return { ...message, content };
	});
}

/**
 * Names the SDK's refusal to act on an answer because the kept messages no longer hold what was
 * approved. The SDK checks every approved call before it runs the first one.
 */
function approvalFaultOf(error: unknown) {
	if (InvalidToolApprovalSignatureError.isInstance(error)) {
		return { approvalId: error.approvalId, reason: "signature-mismatch" };
	}
	if (
		InvalidToolApprovalError.isInstance(error) ||
		ToolCallNotFoundForApprovalError.isInstance(error)
	) {
		return { approvalId: error.approvalId, reason: "request-not-found" };
	}
	return undefined;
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
 * Takes the answers of a run that has a limit with nothing left: the run ends with `stopReason`
 * and no agent is built. The approvals are spent already. An approved one is recorded as
 * `expired`, never as `approved`, so the log does not read as if its action had run.
 */
function endWithoutRunning(
	gate: ApprovalGate,
	pending: PendingRun,
	approvals: readonly PendingApproval[],
	stopReason: RunOver,
): SafetyRunHandle {
	const { runId } = pending;
	for (const { approvalId, toolName, input, decision } of approvals) {
		const answer =
			decision === true
				? ({ decision: "expired", reason: overReason(stopReason) } as const)
				: ({ decision: "denied" } as const);
		try {
			gate.record({ runId, approvalId, toolName, input, ...answer });
		} catch {
			// Nothing runs either way, and the gate remembers that its log is failing.
		}
	}
	const stream = new ReadableStream<UIMessageChunk>({
		start(controller) {
			controller.enqueue({ type: "start" });
			// Closes the parts that still wait on the screen. An approved one cannot be closed as denied:
			// the client holds the learner's yes on it, and the SDK refuses a message that says both.
			for (const { toolCallId, decision } of approvals) {
				controller.enqueue(
					decision === true
						? {
								type: "tool-output-error",
								toolCallId,
								errorText: `承認されましたが、${OVER_TEXTS[stopReason]}ため、この操作は実行しませんでした。`,
							}
						: { type: "tool-output-denied", toolCallId },
				);
			}
			controller.enqueue({ type: "finish" });
			controller.close();
		},
	});
	const settle = async (): Promise<SafetyRunSettled> => {
		const summary = mergeSegment(pending, {
			stopReason,
			steps: 0,
			totalTokens: NOTHING_USED.usedTokens,
			elapsedMs: 0,
			toolsCalled: [],
			error: undefined,
		});
		createTracingObserver().onRunEnd(summary);
		return { status: "finished", summary };
	};
	return {
		stream,
		settled: withRunSpan(RUN_SPAN_NAME, { runId, traceParent: pending.traceParent }, settle),
		disabled: [],
	};
}

/**
 * Continues a run that stopped for approval, once every request has an answer: an approved call
 * runs with the input it was asked for, a denied one is reported to the model as denied, and the
 * agent goes on. The run is tainted from the start if it was when it stopped.
 *
 * The limits cover the whole run. The resumed part gets what the earlier ones left of the steps,
 * tokens and run time (the time limit of one tool call is not a total and stays whole); the wait
 * for the learner counts as neither. When one of the three has nothing left, the answers are taken
 * but no agent is built and nothing runs: the run ends with that limit's stop reason, or as
 * aborted when the caller's signal already was.
 *
 * An answer that does not match a request that can still be answered is recorded and returned as
 * `rejected` or `expired`. When the kept messages no longer hold the request or the call of an
 * approval, or its signature does not match, the server's own state cannot be trusted: the resumed
 * run then ends as an error without running any call, and the audit log says so. The SDK checks the
 * signatures of approved calls only, and a run stopped before that check ends as aborted.
 *
 * Throws a `PlatformError` when a request is left unanswered; nothing is spent. A configuration
 * error is thrown as at the start, but by then the approvals are spent.
 */
export function resumeSafetyRun(params: ResumeSafetyRunParams): ResumeSafetyRunResult {
	const { pending, decisions, ...settings } = params;
	const run = { ...settings, runId: pending.runId };
	const spent = spendApprovals(run.gate, pending, decisions);
	if ("mismatch" in spent) {
		const { approvalId, reason } = spent.mismatch;
		recordRefusedAnswer(run.gate, pending, approvalId, reason);
		return reason === "expired"
			? { status: "expired", approvalId }
			: { status: "rejected", approvalId, reason };
	}
	const remaining = remainingBudget(pending, run.limits);
	const exhausted = exhaustedStopReason(remaining);
	if (exhausted !== undefined) {
		const stopReason = run.signal.aborted ? "aborted" : exhausted;
		return {
			status: "resumed",
			run: endWithoutRunning(run.gate, pending, spent.approvals, stopReason),
		};
	}
	const answers: ModelMessage = {
		role: "tool",
		content: spent.approvals.map((approval) => recordAnswer(run.gate, run.runId, approval)),
	};
	const segment: Segment = {
		messages: [...withReadableSignatures(pending.messages), answers],
		readOnly: pending.readOnly,
		tainted: pending.taint,
		used: pending,
		traceParent: pending.traceParent,
	};
	const limits: LoopLimits = {
		...run.limits,
		maxSteps: remaining.steps,
		maxTotalTokens: remaining.tokens,
		maxDurationMs: remaining.ms,
	};
	const handle = runSegment({ ...run, limits }, segment, (error) => {
		const fault = approvalFaultOf(error);
		if (fault) recordRefusedAnswer(run.gate, pending, fault.approvalId, fault.reason);
	});
	return { status: "resumed", run: handle };
}
