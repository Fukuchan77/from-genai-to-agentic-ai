import {
	APICallError,
	InvalidToolInputError,
	type LanguageModel,
	type LanguageModelUsage,
	NoSuchToolError,
	type StepResult,
	type StopCondition,
	ToolLoopAgent,
	type ToolLoopAgentSettings,
	type ToolSet,
} from "ai";
import type { FatalErrorCode, FatalLatch } from "../aci/fatal";
import { asRiskAware, fatalLatchOf, gateHandleOf } from "../aci/tool-set";
import type { GuardedToolSet, ToolRisk } from "../aci/types";
import { ConfigError } from "../config/load";
import type { RenderedSystemPrompt } from "../context/system-prompt";
import { PlatformError, type PlatformErrorCode } from "../errors";
import type { Clock } from "../ports/clock";
import type { ApprovalBinding } from "../safety/approval-gate";
import type { ApprovalDecision } from "../safety/approval-policy";
import type { StepView } from "./observer";
import { createRunStopConditions } from "./stop-conditions";
import { type AbortCause, deriveStopReason, type StopReason } from "./stop-reason";

/** The most tools one agent may hold (constitution principle 2). */
export const MAX_AGENT_TOOLS = 20;

/** Per-run loop limits. Every value is a positive integer. */
export interface LoopLimits {
	readonly maxSteps: number;
	readonly maxTotalTokens: number;
	readonly maxDurationMs: number;
	/** Upper bound for one tool execution; `buildToolSet` applies it through `ToolRuntime`. */
	readonly toolTimeoutMs: number;
}

const LOOP_LIMIT_FIELDS = [
	"maxSteps",
	"maxTotalTokens",
	"maxDurationMs",
	"toolTimeoutMs",
] as const satisfies readonly (keyof LoopLimits)[];

export interface AgentTokenTotals {
	readonly input: number;
	readonly output: number;
	readonly cacheRead: number;
	readonly reasoning: number;
}

/**
 * Closed classification of the error that ended a run: the `PlatformError` code, or
 * `"unexpected"` for anything else. AI SDK `APICallError`s count as `provider-unavailable`.
 */
export type AgentRunErrorCode = PlatformErrorCode | FatalErrorCode | "unexpected";

/** The fixed learner-facing text recorded for every run error (never the raw error message). */
export const AGENT_RUN_ERROR_MESSAGE = "エージェントの実行中にエラーが発生しました。";

/**
 * Why a run ended in `error`. The summary is sent to the browser as `finish` message metadata,
 * so it holds only a closed code and a vetted message (fixed, or a fatal tool error's
 * `learnerMessage`): a raw error message can carry API keys,
 * request bodies or internal hosts (plan "Error Handling", constitution principle 7).
 */
export interface AgentRunError {
	readonly code: AgentRunErrorCode;
	readonly message: string;
}

/** What one run did and why it stopped. Frozen once finalised. */
export interface AgentRunSummary {
	readonly stopReason: StopReason;
	/** Completed steps when the run stopped. */
	readonly steps: number;
	/** Sum of every completed step's `usage`. */
	readonly totalTokens: AgentTokenTotals;
	/** Measured with the injected `Clock` from the agent's creation. */
	readonly elapsedMs: number;
	/** Tool names in call order, duplicates included. */
	readonly toolsCalled: readonly string[];
	/** Set only when `stopReason === "error"`. */
	readonly error: AgentRunError | undefined;
}

/** Receives the summary once per run (UI metadata and tests in M1; traces and eval reports in 004). */
export interface RunObserver {
	onRunEnd(summary: AgentRunSummary): void;
}

/** How the run's LLM and tool calls are traced. */
export interface TelemetrySettings {
	/** The name the run's telemetry is grouped under. */
	readonly functionId: string;
	/** Whether prompts, tool inputs and outputs are recorded in the telemetry. */
	readonly recordContent: boolean;
}

export interface GuardedAgentOptions<TOOLS extends ToolSet> {
	readonly model: LanguageModel;
	/** Only `SystemPromptTemplate.render` produces one; a plain string is a type error. */
	readonly instructions: RenderedSystemPrompt;
	/** Only `buildToolSet` produces one; a raw `ToolSet` is a type error (constitution 6). */
	readonly tools: GuardedToolSet<TOOLS>;
	readonly limits: LoopLimits;
	readonly clock: Clock;
	/**
	 * The run's approval gate binding (`ApprovalGate.bind`). A tool set with a `write` or
	 * `destructive` tool needs it: without one the agent cannot be created. The agent hands the
	 * binding's policy and signing key to the SDK, which stops the loop at a call that needs the
	 * learner's approval and checks the signature of a resumed approval.
	 */
	readonly approval?: ApprovalBinding | undefined;
	/** The caller's abort (`request.signal` in a Route Handler). */
	readonly signal: AbortSignal;
	readonly observers?: readonly RunObserver[] | undefined;
	/**
	 * Receives an exception thrown by an observer's `onStepEnd` or `onRunEnd`, with that observer.
	 * The run's outcome, `done` and the other observers are unaffected either way. Defaults to a
	 * no-op; an implementation must not log the error's message, the step's content or the summary's
	 * raw values (constitution 7). An exception thrown by this callback itself is ignored.
	 */
	readonly onObserverError?: ((error: unknown, observer: RunObserver) => void) | undefined;
	/**
	 * Sent with the LLM call of every step. For Ollama pass `ollamaRuntimeOptions(entry)`'s value so
	 * the agent runs with the same `num_ctx` as chat and summaries.
	 */
	readonly providerOptions?: ToolLoopAgentSettings<never, TOOLS>["providerOptions"] | undefined;
	/**
	 * Given to the SDK unchanged; it runs before every step. A `messages` override carries forward
	 * to the later steps, while `activeTools` applies to that step only. The run's abort signal does
	 * not reach it: a step it never finishes preparing still ends with the run, but its own work
	 * (e.g. a summarising LLM call) has to be cancelled by the function itself.
	 */
	readonly prepareStep?: ToolLoopAgentSettings<never, TOOLS>["prepareStep"] | undefined;
	/**
	 * Traces the run. Without it the agent passes no telemetry setting, which leaves the SDK's
	 * default: nothing is traced unless an integration was registered globally.
	 */
	readonly telemetry?: TelemetrySettings | undefined;
}

/** The `run` message metadata sent with the UI stream's `finish` chunk. */
export interface RunMessageMetadata {
	readonly run: AgentRunSummary;
}

/**
 * One run of a guarded `ToolLoopAgent`. Create one per run: the start time, the stop
 * condition record and the step totals live inside this object and are never shared.
 */
export interface GuardedAgent<TOOLS extends ToolSet = ToolSet> {
	/** Pass to `createAgentUIStreamResponse` as `agent`. */
	readonly agent: ToolLoopAgent<never, TOOLS>;
	/**
	 * The caller's signal composed with the `maxDurationMs` timeout. Pass to
	 * `createAgentUIStreamResponse` as `abortSignal`; it reaches the LLM calls and the tools.
	 */
	readonly abortSignal: AbortSignal;
	/** `clock.now()` when the agent was created; the run's start time. */
	readonly startedAt: number;
	/** Pass to `createAgentUIStreamResponse` as `messageMetadata`; adds `run` to `finish`. */
	readonly messageMetadata: (options: {
		readonly part: { readonly type: string };
	}) => RunMessageMetadata | undefined;
	/**
	 * Pass to `createAgentUIStreamResponse` as `onError`. Finalises the summary (`aborted` /
	 * `timeout` when the composed signal aborted, `error` otherwise) and returns a learner-facing
	 * message that never contains the raw error. A tool call the SDK rejected (unknown tool name,
	 * invalid input) does not finalise: the model is told and the run goes on.
	 */
	readonly onError: (error: unknown) => string;
	/** The finalised summary. Throws `PlatformError` before the run has ended. */
	summary(): AgentRunSummary;
	/**
	 * Resolves with the summary once it is finalised: through the UI stream, a direct
	 * `agent.stream()` (the `streamText` `onError` / `onStepError` / `onEnd`) or a direct
	 * `agent.generate()` (which finalises with the error before rethrowing it). A stream is only
	 * read on demand: one that is never read, or whose reader cancels, may reach neither its end
	 * nor its error, and then settles when `abortSignal` aborts, at the latest at the deadline.
	 */
	readonly done: Promise<AgentRunSummary>;
}

const ERROR_TEXT: Readonly<Record<StopReason, string>> = {
	completed: "エージェントの実行中にエラーが発生しました。",
	"step-limit": "エージェントの実行中にエラーが発生しました。",
	"token-budget": "エージェントの実行中にエラーが発生しました。",
	error: AGENT_RUN_ERROR_MESSAGE,
	aborted: "エージェントの実行を中断しました。",
	timeout: "実行時間の上限に達したため、エージェントを停止しました。",
};

const TOOL_CALL_ERROR_TEXT = "ツールを呼び出せませんでした。";

/**
 * The UI stream gives `onError` the failed tool calls as well as the errors that end a run. Only
 * the SDK's two rejections of a call, found by their own markers, are known not to end it.
 * Everything else counts as a run error, including what a tool's `execute` throws: the value alone
 * cannot be told from a stream error. ACI tools return their failures as results instead.
 */
function isRejectedToolCall(error: unknown): boolean {
	return NoSuchToolError.isInstance(error) || InvalidToolInputError.isInstance(error);
}

function assertValidLimits(limits: LoopLimits): void {
	for (const field of LOOP_LIMIT_FIELDS) {
		const value = limits[field];
		if (!Number.isSafeInteger(value) || value <= 0) {
			throw new ConfigError(
				`LoopLimits.${field} は正の整数にしてください（指定された値: ${String(value)}）。`,
			);
		}
	}
}

function assertToolCount(tools: ToolSet): void {
	const count = Object.keys(tools).length;
	if (count > MAX_AGENT_TOOLS) {
		throw new ConfigError(
			`エージェントに登録できるツールは ${MAX_AGENT_TOOLS} 個までです（指定された数: ${count}）。`,
		);
	}
}

/** A tool set with a `write` or `destructive` tool must come with the run's approval binding. */
function assertApprovalBinding(tools: GuardedToolSet, approval: ApprovalBinding | undefined): void {
	if (approval !== undefined) {
		assertSameGate(tools, approval);
		return;
	}
	const aware = asRiskAware(tools);
	const risky = Object.keys(tools).find((name) => aware.riskOf(name) !== "read-only");
	if (risky !== undefined) {
		throw new ConfigError(
			`ツール「${risky}」は write / destructive のツールです。承認ゲートの結合（approval）なしではエージェントを作れません。`,
		);
	}
}

/**
 * The approval must come from the gate and run the tool set was built with: a binding of another
 * gate decides with another ledger and key, so approvals would never match the tools' consumption.
 * A tool set built without a gate has nothing to differ from.
 */
function assertSameGate(tools: GuardedToolSet, approval: ApprovalBinding): void {
	const built = gateHandleOf(tools) as { gate?: unknown; runId?: unknown } | undefined;
	if (built === undefined) return;
	if (built.gate !== approval.handle.gate || built.runId !== approval.handle.runId) {
		throw new ConfigError(
			"approval のゲートと実行が、ツール集合を組み立てたときの runtime.gate と一致しません。同じゲートの同じ実行のハンドルで組み立ててください。",
		);
	}
}

const POLICY_FAILURE_REASON = "The approval policy could not decide, so the call was denied.";

/**
 * The SDK's per-call approval function. The binding's decision (`not-applicable`,
 * `user-approval` or a denial) is already in the SDK's status shape and passes through unchanged:
 * `user-approval` makes the SDK stop without running the tool. A policy that throws denies the
 * call, so a broken policy never lets a tool run.
 */
function toolApprovalFrom(
	approval: ApprovalBinding,
): (options: {
	readonly toolCall: { readonly toolName: string; readonly input: unknown };
}) => ApprovalDecision {
	return ({ toolCall }) => {
		try {
			return approval.policy(toolCall.toolName, toolCall.input);
		} catch {
			return { type: "denied", reason: POLICY_FAILURE_REASON };
		}
	};
}

function telemetryOptions({ functionId, recordContent }: TelemetrySettings) {
	return {
		isEnabled: true,
		functionId,
		recordInputs: recordContent,
		recordOutputs: recordContent,
	};
}

/**
 * A name that is not in the set (the model can invent one) has no risk class. It never runs, but it
 * is reported as the most severe class, so that nothing reading the steps takes it for harmless.
 */
function reportedRisk(tools: GuardedToolSet, toolName: string): ToolRisk {
	try {
		return asRiskAware(tools).riskOf(toolName);
	} catch {
		return "destructive";
	}
}

/** What observers are given about a step; frozen because they all share it. */
function stepView<TOOLS extends ToolSet>(tools: GuardedToolSet, step: StepResult<TOOLS>): StepView {
	const toolCalls = step.toolCalls.map(({ toolName, input }) =>
		Object.freeze({ name: toolName, input, risk: reportedRisk(tools, toolName) }),
	);
	return Object.freeze({ toolCalls: Object.freeze(toolCalls), text: step.text });
}

function runErrorCode(error: unknown): AgentRunErrorCode {
	if (error instanceof PlatformError) return error.code;
	if (APICallError.isInstance(error)) return "provider-unavailable";
	return "unexpected";
}

function runError(error: unknown): AgentRunError {
	return { code: runErrorCode(error), message: AGENT_RUN_ERROR_MESSAGE };
}

/**
 * Reads only the latch, never a tool result. A stop condition (not an abort) ends the loop because
 * an abort drops the stream's `finish` part and `onEnd` (spike S-1), and the learner-facing message
 * rides on `finish`.
 */
function latchTripped(latch: FatalLatch): StopCondition<ToolSet> {
	return () => latch.error !== undefined;
}

/**
 * The SDK reports a throwing `agent.generate()` through `onError` and `onStepError`, but neither
 * sees an abort or timeout the run's signal knows nothing about that strikes outside a model step
 * (e.g. a summarising call in `prepareStep` timing out on its own). This subclass finalises the run
 * with whatever is thrown, then rethrows it, so `done` cannot be left pending.
 */
class GuardedToolLoopAgent<TOOLS extends ToolSet> extends ToolLoopAgent<never, TOOLS> {
	readonly #finalise: (error: unknown) => void;

	constructor(settings: ToolLoopAgentSettings<never, TOOLS>, finalise: (error: unknown) => void) {
		super(settings);
		this.#finalise = finalise;
	}

	override async generate(
		...args: Parameters<ToolLoopAgent<never, TOOLS>["generate"]>
	): ReturnType<ToolLoopAgent<never, TOOLS>["generate"]> {
		try {
			return await super.generate(...args);
		} catch (error) {
			this.#finalise(error);
			throw error;
		}
	}
}

/**
 * Creates the guarded agent for one run. The three stop conditions (step limit, token budget,
 * deadline) are always set, the composed abort signal enforces `maxDurationMs` even while an LLM
 * call hangs, and the run summary is finalised exactly once — by `onEnd` on a normal end, by the
 * composed signal's `abort` event, by the `streamText` `onError` (which also replaces the AI SDK
 * default that logs the raw error) or `onStepError` (a provider stream that itself errors), by a
 * rejected `agent.generate()`, or by the UI stream's `onError` (except for a rejected tool call) —
 * whichever comes first.
 */
export function createGuardedAgent<TOOLS extends ToolSet>(
	options: GuardedAgentOptions<TOOLS>,
): GuardedAgent<TOOLS> {
	assertValidLimits(options.limits);
	assertToolCount(options.tools);
	assertApprovalBinding(options.tools, options.approval);
	// The latch is the one the tool set was built with (`runtime.fatal`): one instance, no mismatch.
	const fatal = fatalLatchOf(options.tools);
	if (fatal?.error !== undefined) {
		throw new ConfigError(
			"致命的エラーのラッチが使用済みです。ラッチは実行ごとに新しく作ってください。",
		);
	}

	const { clock, limits } = options;
	const observers = [...(options.observers ?? [])];
	const onObserverError = options.onObserverError ?? (() => {});
	const startedAt = clock.now();
	const { stopWhen, record } = createRunStopConditions({ limits, clock, startedAt });
	const timeoutSignal = clock.timeoutSignal(limits.maxDurationMs);
	const abortSignal = AbortSignal.any([options.signal, timeoutSignal]);

	let steps = 0;
	const totals = { input: 0, output: 0, cacheRead: 0, reasoning: 0 };
	const toolsCalled: string[] = [];
	let finalSummary: AgentRunSummary | undefined;
	let resolveDone: (summary: AgentRunSummary) => void = () => {};
	const done = new Promise<AgentRunSummary>((resolve) => {
		resolveDone = resolve;
	});

	function abortCause(): AbortCause | undefined {
		if (!abortSignal.aborted) return undefined;
		// AbortSignal.any adopts the reason of the first source signal that aborted.
		return timeoutSignal.aborted && abortSignal.reason === timeoutSignal.reason
			? "timeout"
			: "caller";
	}

	/** Passing an argument marks the run as failed, whatever its value: a stream can error with none. */
	function finalise(...failure: readonly [error?: unknown]): AgentRunSummary {
		if (finalSummary !== undefined) return finalSummary;
		abortSignal.removeEventListener("abort", onAbort);
		// A tripped latch outranks an abort that arrives with it (S-1: an abort would drop `finish`).
		const latched = fatal?.error;
		const abort = latched === undefined ? abortCause() : undefined;
		const errored = latched !== undefined || (abort === undefined && failure.length > 0);
		const summary: AgentRunSummary = Object.freeze({
			stopReason: deriveStopReason({ ...(abort ? { abort } : {}), errored, fired: record }),
			steps,
			totalTokens: Object.freeze({ ...totals }),
			elapsedMs: clock.now() - startedAt,
			toolsCalled: Object.freeze([...toolsCalled]),
			error: errored
				? Object.freeze(
						latched === undefined
							? runError(failure[0])
							: { code: latched.code, message: latched.learnerMessage },
					)
				: undefined,
		});
		finalSummary = summary;
		resolveDone(summary);
		for (const observer of observers) {
			try {
				observer.onRunEnd(summary);
			} catch (error) {
				// An observer must not change the run's outcome or starve the other observers.
				reportObserverError(error, observer);
			}
		}
		return summary;
	}

	function reportObserverError(error: unknown, observer: RunObserver): void {
		try {
			onObserverError(error, observer);
		} catch {
			// The reporter is best effort; it must not break finalisation either.
		}
	}

	function onAbort(): void {
		finalise();
	}

	function addUsage(usage: LanguageModelUsage): void {
		totals.input += usage.inputTokens ?? 0;
		totals.output += usage.outputTokens ?? 0;
		totals.cacheRead += usage.inputTokenDetails?.cacheReadTokens ?? 0;
		totals.reasoning += usage.outputTokenDetails?.reasoningTokens ?? 0;
	}

	const onStepEnd = (step: StepResult<TOOLS>): void => {
		if (finalSummary !== undefined) return;
		steps += 1;
		addUsage(step.usage);
		for (const call of step.toolCalls) toolsCalled.push(call.toolName);
		const view = stepView(options.tools, step);
		for (const observer of observers) {
			try {
				observer.onStepEnd?.(view);
			} catch (error) {
				reportObserverError(error, observer);
			}
		}
	};
	// The cast resolves `ToolsContextSettings<TOOLS>`, a conditional type TypeScript cannot evaluate
	// for a generic TOOLS. ACI tools take no `toolsContext`, so the settings need none.
	const settings = {
		model: options.model,
		instructions: options.instructions,
		tools: options.tools,
		stopWhen: (fatal === undefined
			? stopWhen
			: [...stopWhen, latchTripped(fatal)]) satisfies StopCondition<TOOLS>[],
		...(options.providerOptions ? { providerOptions: options.providerOptions } : {}),
		...(options.prepareStep ? { prepareStep: options.prepareStep } : {}),
		...(options.telemetry ? { telemetry: telemetryOptions(options.telemetry) } : {}),
		...(options.approval
			? {
					toolApproval: toolApprovalFrom(options.approval),
					experimental_toolApprovalSecret: options.approval.secret,
				}
			: {}),
		onStepEnd,
		onEnd: () => {
			finalise();
		},
		// Not part of `ToolLoopAgentSettings`'s type, but `prepareCall` spreads every non-lifecycle
		// setting into `streamText`. Without it `streamText` falls back to `console.error(error)`,
		// which logs provider errors whose request body holds the raw prompt (constitution 7).
		// Finalising here also settles `done` when `agent.stream()` is consumed directly, and it runs
		// before `onEnd`, which `streamText` still calls after a mid-stream error part.
		onError: ({ error }: { readonly error: unknown }) => {
			finalise(error);
		},
		// When the provider's stream itself errors (a dropped connection, not an `error` part),
		// `streamText` errors its own stream and calls neither `onError` nor `onEnd`. This is the one
		// callback it still runs, and the reader gets the original error either way.
		onStepError: ({ error }: { readonly error: unknown }) => {
			finalise(error);
		},
	} as unknown as ToolLoopAgentSettings<never, TOOLS>;
	const agent = new GuardedToolLoopAgent<TOOLS>(settings, finalise);

	if (abortSignal.aborted) finalise();
	else abortSignal.addEventListener("abort", onAbort, { once: true });

	return Object.freeze({
		agent,
		abortSignal,
		startedAt,
		done,
		// In AI SDK v7 the UI stream can see `finish` before `streamText` runs `onEnd` (onEnd fires in
		// the flush after `finish` is forwarded), so `finish` finalises too. Every step has ended and
		// every stop condition has been evaluated by then, so the result equals the `onEnd` one.
		messageMetadata: ({ part }: { readonly part: { readonly type: string } }) =>
			part.type === "finish" ? { run: finalise() } : undefined,
		onError: (error: unknown) =>
			isRejectedToolCall(error) ? TOOL_CALL_ERROR_TEXT : ERROR_TEXT[finalise(error).stopReason],
		summary: () => {
			if (finalSummary === undefined) {
				throw new PlatformError(
					"invalid-request",
					"エージェントの実行が終わる前に実行サマリは取得できません。",
				);
			}
			return finalSummary;
		},
	});
}
