import type { ToolRisk } from "../aci/types";
import type { StopReason } from "../agents/stop-reason";

/** A tool call recorded in a transcript. `risk` lets a grader tell a read from a side effect. */
export interface TranscriptToolCall {
	readonly name: string;
	readonly input: unknown;
	readonly risk: ToolRisk;
}

export interface TranscriptStep {
	readonly toolCalls: readonly TranscriptToolCall[];
	readonly text: string;
}

/** The record of what the agent did, step by step. */
export interface Transcript {
	readonly steps: readonly TranscriptStep[];
}

/** The final state after a trial: the external state a Code-based grader checks, and the answer text. */
export interface Outcome<S> {
	readonly state: S;
	readonly finalText: string;
}

/** One run of a task. `index` is the zero-based attempt number within the task. */
export interface Trial<S> {
	readonly taskId: string;
	readonly index: number;
	readonly transcript: Transcript;
	readonly outcome: Outcome<S>;
	readonly durationMs: number;
	readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
	readonly stopReason: StopReason;
}

export const EVAL_CATEGORIES = Object.freeze(["capability", "regression"] as const);
export type EvalCategory = (typeof EVAL_CATEGORIES)[number];

/** `I` is the task input handed to the agent; `S` is the external state its run leaves behind. */
export interface EvalTask<I, S> {
	readonly id: string;
	readonly category: EvalCategory;
	readonly description: string;
	readonly input: I;
	/** `false` marks a task where the agent must not take side-effecting actions (over-trigger check). */
	readonly shouldAct: boolean;
	readonly graders: readonly Grader<S>[];
	readonly trials?: number;
}

/** One rubric item a Judge scores on its own. `id` is a stable key; `description` is the criterion. */
export interface RubricAxis {
	readonly id: string;
	readonly description: string;
}

export type AxisVerdictKind = "pass" | "fail" | "unknown";

/** `unknown` means the material gave too little evidence to decide either way. */
export interface AxisVerdict {
	readonly verdict: AxisVerdictKind;
	readonly score: number;
	readonly rationale: string;
}

/** Injected so a deterministic fake can replace the model in tests. */
export interface Judge {
	judgeAxis(input: {
		readonly axis: RubricAxis;
		readonly material: string;
		readonly signal?: AbortSignal;
	}): Promise<AxisVerdict>;
}

export interface AxisResult extends AxisVerdict {
	readonly axis: string;
}

export interface GraderResult {
	readonly pass: boolean;
	readonly reason: string;
	/** Mean score of the judged axes; `undefined` for Code-based graders and when no axis was judged. */
	readonly score?: number;
	/** How many axes the Judge could not decide; they are not counted as failures. */
	readonly unknown: number;
	readonly axes: readonly AxisResult[];
}

export interface CodeGrader<S> {
	readonly kind: "code";
	readonly name: string;
	grade(outcome: Outcome<S>, transcript: Transcript): GraderResult;
}

export interface JudgeGrader<S> {
	readonly kind: "judge";
	readonly name: string;
	readonly axes: readonly RubricAxis[];
	readonly judge: Judge;
	/** Turns the outcome into the text the Judge sees. */
	render(outcome: Outcome<S>): string;
}

export type Grader<S> = CodeGrader<S> | JudgeGrader<S>;

export type TaskVerdict = "pass" | "fail" | "budget-exhausted";

export interface TaskReport {
	readonly taskId: string;
	readonly trials: number;
	readonly passed: number;
	readonly successRate: number;
	readonly score: number | undefined;
	readonly durationMs: number;
	readonly tokens: number;
	readonly verdict: TaskVerdict;
	readonly overTrigger: boolean;
	/** Judge axes that could not be decided, summed over the trials. */
	readonly unknown: number;
}

export interface EvalReport {
	readonly category: EvalCategory;
	readonly startedAt: string;
	readonly tasks: readonly TaskReport[];
	readonly saturated: boolean;
}

export interface HistoryRun {
	readonly at: string;
	readonly tasks: readonly { readonly taskId: string; readonly verdict: TaskVerdict }[];
}

export interface CapabilityHistory {
	readonly runs: readonly HistoryRun[];
}
