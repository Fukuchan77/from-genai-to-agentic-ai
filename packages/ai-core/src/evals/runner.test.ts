import { describe, expect, it, vi } from "vitest";
import { PlatformError } from "../errors";
import { createFakeClock } from "../ports/clock";
import { codeResult } from "./graders";
import { type RunEvalSuiteParams, runEvalSuite, type TrialResult } from "./runner";
import type { CodeGrader, EvalCategory, EvalTask, Judge, JudgeGrader, Transcript } from "./types";

interface State {
	readonly ok: boolean;
}

const START = Date.UTC(2026, 11, 16, 9, 30, 0);

const stateGrader: CodeGrader<State> = {
	kind: "code",
	name: "state-ok",
	grade: (outcome) => codeResult(outcome.state.ok, outcome.state.ok ? "ok" : "not ok"),
};

function task(
	id: string,
	overrides: Partial<EvalTask<null, State>> = {},
	category: EvalCategory = "capability",
): EvalTask<null, State> {
	return {
		id,
		category,
		description: `task ${id}`,
		input: null,
		shouldAct: true,
		graders: [stateGrader],
		...overrides,
	};
}

const EMPTY: Transcript = { steps: [] };

function result(ok: boolean, overrides: Partial<TrialResult<State>> = {}): TrialResult<State> {
	return {
		transcript: EMPTY,
		outcome: { state: { ok }, finalText: "" },
		durationMs: 10,
		usage: { inputTokens: 3, outputTokens: 2 },
		stopReason: "completed",
		...overrides,
	};
}

/** `plan[taskId][trialIndex]` decides each trial; a missing entry passes. */
function scripted(
	plan: Record<string, readonly (boolean | TrialResult<State> | Error)[]> = {},
): RunEvalSuiteParams<null, State>["execute"] {
	return vi.fn(async (t: EvalTask<null, State>, index: number) => {
		const step = plan[t.id]?.[index] ?? true;
		if (step instanceof Error) throw step;
		return typeof step === "boolean" ? result(step) : step;
	});
}

function params(
	overrides: Partial<RunEvalSuiteParams<null, State>> = {},
): RunEvalSuiteParams<null, State> {
	return {
		tasks: [task("a")],
		category: "capability",
		execute: scripted(),
		trials: 3,
		clock: createFakeClock(START),
		signal: new AbortController().signal,
		...overrides,
	};
}

describe("runEvalSuite: trial counts", () => {
	it("runs the task's own trial count, and the argument for tasks without one", async () => {
		const execute = scripted();
		const report = await runEvalSuite(
			params({ tasks: [task("a", { trials: 5 }), task("b")], trials: 2, execute }),
		);
		expect(report.tasks.map((t) => [t.taskId, t.trials])).toEqual([
			["a", 5],
			["b", 2],
		]);
		expect(vi.mocked(execute).mock.calls.map(([t, index]) => [t.id, index])).toEqual([
			["a", 0],
			["a", 1],
			["a", 2],
			["a", 3],
			["a", 4],
			["b", 0],
			["b", 1],
		]);
	});

	it("runs a regression task exactly once, whatever trial count is configured", async () => {
		const execute = scripted();
		const report = await runEvalSuite(
			params({
				category: "regression",
				tasks: [task("r1", { trials: 3 }, "regression"), task("r2", {}, "regression")],
				trials: 3,
				execute,
			}),
		);
		expect(report.tasks.map((t) => t.trials)).toEqual([1, 1]);
		expect(execute).toHaveBeenCalledTimes(2);
	});

	it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 101])(
		"rejects a trial count of %s before running anything",
		async (bad) => {
			const execute = scripted();
			await expect(runEvalSuite(params({ trials: bad, execute }))).rejects.toBeInstanceOf(
				PlatformError,
			);
			await expect(
				runEvalSuite(params({ tasks: [task("a"), task("b", { trials: bad })], execute })),
			).rejects.toBeInstanceOf(PlatformError);
			expect(execute).not.toHaveBeenCalled();
		},
	);

	it("accepts the largest allowed trial count", async () => {
		const report = await runEvalSuite(params({ trials: 100 }));
		expect(report.tasks[0]?.trials).toBe(100);
	});
});

describe("runEvalSuite: input checks", () => {
	it("rejects duplicate task ids, even across categories, before running anything", async () => {
		const execute = scripted();
		await expect(
			runEvalSuite(params({ tasks: [task("a"), task("a", {}, "regression")], execute })),
		).rejects.toThrow(/duplicate/i);
		expect(execute).not.toHaveBeenCalled();
	});

	it("rejects an unknown category", async () => {
		await expect(
			runEvalSuite(params({ category: "smoke" as unknown as EvalCategory })),
		).rejects.toBeInstanceOf(PlatformError);
	});

	it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
		"rejects a token budget of %s",
		async (bad) => {
			const execute = scripted();
			await expect(runEvalSuite(params({ budgetTokens: bad, execute }))).rejects.toBeInstanceOf(
				PlatformError,
			);
			expect(execute).not.toHaveBeenCalled();
		},
	);

	it("rejects a clock that returns an invalid time before running anything", async () => {
		const execute = scripted();
		const clock = { ...createFakeClock(START), now: () => Number.NaN };
		await expect(runEvalSuite(params({ clock, execute }))).rejects.toBeInstanceOf(PlatformError);
		expect(execute).not.toHaveBeenCalled();
	});

	it("gives an empty report and makes no calls for an empty task list", async () => {
		const execute = scripted();
		const report = await runEvalSuite(params({ tasks: [], execute }));
		expect(report).toEqual({
			category: "capability",
			startedAt: "2026-12-16T09:30:00.000Z",
			tasks: [],
			saturated: false,
			status: "completed",
		});
		expect(execute).not.toHaveBeenCalled();
	});
});

describe("runEvalSuite: category filter", () => {
	it("neither runs nor reports tasks of the other category", async () => {
		const execute = scripted();
		const report = await runEvalSuite(
			params({
				category: "regression",
				tasks: [task("cap"), task("reg", {}, "regression")],
				execute,
			}),
		);
		expect(report.category).toBe("regression");
		expect(report.tasks.map((t) => t.taskId)).toEqual(["reg"]);
		expect(vi.mocked(execute).mock.calls.map(([t]) => t.id)).toEqual(["reg"]);
	});
});

describe("runEvalSuite: pass rule and success rate", () => {
	it.each([
		{ trials: 3, passes: 3, verdict: "pass" },
		{ trials: 3, passes: 2, verdict: "pass" },
		{ trials: 3, passes: 1, verdict: "fail" },
		{ trials: 4, passes: 3, verdict: "pass" },
		{ trials: 4, passes: 2, verdict: "fail" },
		{ trials: 6, passes: 4, verdict: "pass" },
		{ trials: 6, passes: 3, verdict: "fail" },
	] as const)(
		"capability: $passes of $trials passing trials is $verdict (2/3 or more passes)",
		async ({ trials, passes, verdict }) => {
			const plan = { a: Array.from({ length: trials }, (_, i) => i < passes) };
			const report = await runEvalSuite(params({ trials, execute: scripted(plan) }));
			expect(report.tasks[0]).toMatchObject({ trials, passed: passes, verdict });
			expect(report.tasks[0]?.successRate).toBeCloseTo(passes / trials, 10);
		},
	);

	it("regression: the single trial decides the task", async () => {
		const report = await runEvalSuite(
			params({
				category: "regression",
				tasks: [task("ok", {}, "regression"), task("bad", {}, "regression")],
				execute: scripted({ bad: [false] }),
			}),
		);
		expect(report.tasks.map((t) => [t.taskId, t.verdict, t.successRate])).toEqual([
			["ok", "pass", 1],
			["bad", "fail", 0],
		]);
	});
});

describe("runEvalSuite: per-task figures", () => {
	it("sums duration and tokens, and averages the scores that exist", async () => {
		const judge = (score: number, verdict: "pass" | "unknown" = "pass"): Judge => ({
			judgeAxis: async () => ({ verdict, score, rationale: "" }),
		});
		const judged = (j: Judge): JudgeGrader<State> => ({
			kind: "judge",
			name: "q",
			axes: [{ id: "x", description: "x" }],
			judge: j,
			render: () => "m",
		});
		// Trial 0 is scored 4, trial 1 is scored 2, trial 2 has no score (its only axis is unknown).
		const graders = [judged(judge(4)), judged(judge(2)), judged(judge(9, "unknown"))];
		const execute = vi.fn(async (_t: EvalTask<null, State>, index: number) =>
			result(true, {
				durationMs: 100 + index,
				usage: { inputTokens: 10 * (index + 1), outputTokens: 1 },
			}),
		);
		const tasks = [0, 1, 2].map((i) =>
			task(`t${i}`, { graders: [graders[i] as JudgeGrader<State>] }),
		);
		const report = await runEvalSuite(params({ tasks, trials: 2, execute }));
		expect(report.tasks.map((t) => [t.score, t.durationMs, t.tokens, t.unknown])).toEqual([
			[4, 201, 32, 0],
			[2, 201, 32, 0],
			[undefined, 201, 32, 2],
		]);
	});

	it("averages scores over trials, skipping trials without one", async () => {
		const scores = [5, undefined, 2];
		const grader: CodeGrader<State> = {
			kind: "code",
			name: "scored",
			grade: () => ({ pass: true, reason: "", unknown: 0, axes: [] }),
		};
		let call = 0;
		const scoring: JudgeGrader<State> = {
			kind: "judge",
			name: "q",
			axes: [{ id: "x", description: "x" }],
			judge: {
				judgeAxis: async () => {
					const score = scores[call++];
					return score === undefined
						? { verdict: "unknown", score: 0, rationale: "" }
						: { verdict: "pass", score, rationale: "" };
				},
			},
			render: () => "m",
		};
		const report = await runEvalSuite(
			params({ tasks: [task("a", { graders: [grader, scoring] })], trials: 3 }),
		);
		expect(report.tasks[0]).toMatchObject({ score: 3.5, unknown: 1, passed: 2 });
	});

	it("marks over-triggering when any trial of a no-action task took a side effect", async () => {
		const acted: Transcript = {
			steps: [{ toolCalls: [{ name: "send_mail", input: {}, risk: "write" }], text: "" }],
		};
		const read: Transcript = {
			steps: [{ toolCalls: [{ name: "search", input: {}, risk: "read-only" }], text: "" }],
		};
		const report = await runEvalSuite(
			params({
				tasks: [task("quiet", { shouldAct: false }), task("loud", { shouldAct: false })],
				execute: scripted({
					quiet: [result(true, { transcript: read }), result(true, { transcript: read })],
					loud: [result(true, { transcript: read }), result(true, { transcript: acted })],
				}),
				trials: 2,
			}),
		);
		expect(report.tasks.map((t) => [t.taskId, t.overTrigger, t.passed])).toEqual([
			["quiet", false, 2],
			["loud", true, 1],
		]);
		expect(report.tasks[1]?.failures).toEqual([{ trial: 1, reason: "over-trigger" }]);
	});

	it("takes startedAt from the injected clock", async () => {
		const report = await runEvalSuite(params({ clock: createFakeClock(0) }));
		expect(report.startedAt).toBe("1970-01-01T00:00:00.000Z");
	});

	it("is deterministic: the same inputs and fakes give a deep-equal report", async () => {
		const make = () =>
			runEvalSuite(
				params({
					tasks: [task("a"), task("b", { shouldAct: false })],
					execute: scripted({ a: [true, false, new Error("x")], b: [result(false)] }),
				}),
			);
		const first = await make();
		expect(await make()).toEqual(first);
		expect(first.saturated).toBe(false);
	});
});

describe("runEvalSuite: failed trials", () => {
	it("counts a rejected execute as a failed trial and keeps going, without its message", async () => {
		const report = await runEvalSuite(
			params({
				tasks: [task("a"), task("b")],
				execute: scripted({ a: [new Error("provider said sk-live-123"), true, true] }),
			}),
		);
		expect(report.tasks[0]).toMatchObject({ trials: 3, passed: 2, verdict: "pass" });
		expect(report.tasks[0]?.failures).toEqual([{ trial: 0, reason: "execute-error" }]);
		expect(report.tasks[1]?.verdict).toBe("pass");
		expect(JSON.stringify(report)).not.toContain("sk-live");
	});

	it("counts an execute that throws synchronously as a failed trial", async () => {
		const execute = (() => {
			throw new TypeError("boom");
		}) as unknown as RunEvalSuiteParams<null, State>["execute"];
		const report = await runEvalSuite(params({ trials: 1, execute }));
		expect(report.tasks[0]).toMatchObject({ passed: 0, verdict: "fail" });
		expect(report.tasks[0]?.failures).toEqual([{ trial: 0, reason: "execute-error" }]);
	});

	it.each(["error", "aborted", "timeout"] as const)(
		"fails a trial whose run broke off with %s even if its state is right",
		async (stopReason) => {
			const report = await runEvalSuite(
				params({ trials: 1, execute: scripted({ a: [result(true, { stopReason })] }) }),
			);
			expect(report.tasks[0]).toMatchObject({ passed: 0, verdict: "fail" });
			expect(report.tasks[0]?.failures).toEqual([{ trial: 0, reason: `run-${stopReason}` }]);
		},
	);

	it("fails a trial whose grader fails or throws, naming no grader detail", async () => {
		const throwing: CodeGrader<State> = {
			kind: "code",
			name: "boom",
			grade: () => {
				throw new Error("state had sk-live-123");
			},
		};
		const report = await runEvalSuite(
			params({ tasks: [task("a", { graders: [throwing] })], trials: 1 }),
		);
		expect(report.tasks[0]?.failures).toEqual([{ trial: 0, reason: "grader-failed" }]);
		expect(JSON.stringify(report)).not.toContain("sk-live");
	});

	it("fails a trial whose grading itself throws", async () => {
		const hostile = {
			name: "hostile",
			get kind(): never {
				throw new Error("getter");
			},
		} as unknown as CodeGrader<State>;
		const report = await runEvalSuite(
			params({ tasks: [task("a", { graders: [hostile] })], trials: 1 }),
		);
		expect(report.tasks[0]).toMatchObject({ passed: 0, verdict: "fail" });
		expect(report.tasks[0]?.failures).toEqual([{ trial: 0, reason: "grading-error" }]);
	});

	it.each([
		["NaN input tokens", { usage: { inputTokens: Number.NaN, outputTokens: 1 } }],
		["negative output tokens", { usage: { inputTokens: 1, outputTokens: -1 } }],
		["fractional tokens", { usage: { inputTokens: 1.5, outputTokens: 1 } }],
		["infinite tokens", { usage: { inputTokens: Number.POSITIVE_INFINITY, outputTokens: 1 } }],
		["NaN duration", { durationMs: Number.NaN }],
		["negative duration", { durationMs: -1 }],
		["unknown stop reason", { stopReason: "finished" }],
		["missing transcript steps", { transcript: {} }],
	] as const)("fails a trial with %s and keeps the sums finite", async (_name, bad) => {
		const report = await runEvalSuite(
			params({
				execute: scripted({ a: [result(true, bad as Partial<TrialResult<State>>)] }),
			}),
		);
		const a = report.tasks[0];
		expect(a).toMatchObject({ trials: 3, passed: 2, verdict: "pass", tokens: 10 });
		expect(Number.isFinite(a?.durationMs)).toBe(true);
		expect(a?.failures).toEqual([{ trial: 0, reason: "invalid-trial" }]);
	});

	it("fails a trial whose execute resolves to something that is not a trial", async () => {
		const execute = vi.fn(async () => null) as unknown as RunEvalSuiteParams<
			null,
			State
		>["execute"];
		const report = await runEvalSuite(params({ trials: 1, execute }));
		expect(report.tasks[0]?.failures).toEqual([{ trial: 0, reason: "invalid-trial" }]);
	});
});

describe("runEvalSuite: token budget", () => {
	it("stops when cumulative tokens reach the budget and reports the rest as budget-exhausted", async () => {
		// Each trial spends 5 tokens; the budget of 12 is crossed by the third trial of task a.
		const execute = scripted();
		const report = await runEvalSuite(
			params({ tasks: [task("a"), task("b")], budgetTokens: 12, execute }),
		);
		expect(execute).toHaveBeenCalledTimes(3);
		expect(report.status).toBe("budget-exhausted");
		// The trial that crossed the budget was already running, so it still counts.
		expect(report.tasks[0]).toMatchObject({ trials: 3, passed: 3, tokens: 15, verdict: "pass" });
		expect(report.tasks[1]).toMatchObject({
			taskId: "b",
			trials: 0,
			passed: 0,
			successRate: 0,
			score: undefined,
			durationMs: 0,
			tokens: 0,
			verdict: "budget-exhausted",
			overTrigger: false,
			unknown: 0,
			failures: [],
		});
	});

	it("does not count a task cut off mid-way as passed, even when its trials so far passed", async () => {
		const report = await runEvalSuite(params({ budgetTokens: 10 }));
		expect(report.tasks[0]).toMatchObject({ trials: 2, passed: 2, verdict: "budget-exhausted" });
	});

	it("starts another trial while tokens stay below the budget", async () => {
		const execute = scripted();
		await runEvalSuite(params({ budgetTokens: 11, execute }));
		expect(execute).toHaveBeenCalledTimes(3);
	});

	it("counts the budget across both token kinds and across tasks", async () => {
		const execute = scripted({
			a: [result(true, { usage: { inputTokens: 4, outputTokens: 0 } })],
			b: [result(true, { usage: { inputTokens: 0, outputTokens: 4 } })],
		});
		const report = await runEvalSuite(
			params({ tasks: [task("a"), task("b"), task("c")], trials: 1, budgetTokens: 8, execute }),
		);
		expect(report.tasks.map((t) => t.verdict)).toEqual(["pass", "pass", "budget-exhausted"]);
	});

	it("runs without a limit when no budget is given", async () => {
		const huge = result(true, { usage: { inputTokens: 1_000_000_000, outputTokens: 1 } });
		const report = await runEvalSuite(
			params({ tasks: [task("a"), task("b")], execute: scripted({ a: [huge, huge, huge] }) }),
		);
		expect(report.status).toBe("completed");
		expect(report.tasks.map((t) => t.verdict)).toEqual(["pass", "pass"]);
	});

	it("reports completed when the budget is crossed by the very last trial", async () => {
		const report = await runEvalSuite(params({ trials: 1, budgetTokens: 1 }));
		expect(report.status).toBe("completed");
		expect(report.tasks[0]?.verdict).toBe("pass");
	});

	it("stops spending once a trial reports token usage it cannot account for", async () => {
		const execute = scripted({
			a: [result(true, { usage: { inputTokens: Number.NaN, outputTokens: 0 } })],
		});
		const report = await runEvalSuite(
			params({ tasks: [task("a"), task("b")], budgetTokens: 1_000, execute }),
		);
		expect(execute).toHaveBeenCalledTimes(1);
		expect(report.status).toBe("budget-exhausted");
		expect(report.tasks.map((t) => t.verdict)).toEqual(["budget-exhausted", "budget-exhausted"]);
	});
});

describe("runEvalSuite: abort", () => {
	it("returns an empty aborted report without calls when the signal is already aborted", async () => {
		const controller = new AbortController();
		controller.abort();
		const execute = scripted();
		const report = await runEvalSuite(params({ signal: controller.signal, execute }));
		expect(report).toMatchObject({ status: "aborted", tasks: [] });
		expect(execute).not.toHaveBeenCalled();
	});

	it("passes the signal to the running trial, starts no new trial, and keeps what was graded", async () => {
		const controller = new AbortController();
		const signals: AbortSignal[] = [];
		const execute = vi.fn(async (t: EvalTask<null, State>, index: number, signal: AbortSignal) => {
			signals.push(signal);
			if (t.id === "a" && index === 1) {
				controller.abort();
				return result(true, { stopReason: "aborted" });
			}
			return result(true);
		});
		const report = await runEvalSuite(
			params({ tasks: [task("a"), task("b")], signal: controller.signal, execute }),
		);
		expect(execute).toHaveBeenCalledTimes(2);
		expect(signals.every((s) => s === controller.signal)).toBe(true);
		expect(report.status).toBe("aborted");
		expect(report.tasks.map((t) => t.taskId)).toEqual(["a"]);
		expect(report.tasks[0]).toMatchObject({ trials: 2, passed: 1, verdict: "fail" });
		expect(report.tasks[0]?.failures).toEqual([{ trial: 1, reason: "aborted" }]);
	});

	it("does not pass a trial that finished cleanly after the abort", async () => {
		const controller = new AbortController();
		const execute = vi.fn(async () => {
			controller.abort();
			return result(true);
		});
		const report = await runEvalSuite(
			params({
				category: "regression",
				tasks: [task("r", {}, "regression")],
				signal: controller.signal,
				execute,
			}),
		);
		expect(report.tasks[0]).toMatchObject({ trials: 1, passed: 0, verdict: "fail" });
		expect(report.tasks[0]?.failures).toEqual([{ trial: 0, reason: "aborted" }]);
	});

	it("returns promptly when a running trial ignores the abort", async () => {
		const controller = new AbortController();
		const execute = vi.fn(() => {
			queueMicrotask(() => controller.abort());
			return new Promise<TrialResult<State>>(() => {});
		});
		const report = await runEvalSuite(params({ signal: controller.signal, execute }));
		expect(report.status).toBe("aborted");
		expect(report.tasks[0]).toMatchObject({ trials: 1, passed: 0, tokens: 0, verdict: "fail" });
	});

	it("records an abort raised while a judge grades the trial", async () => {
		const controller = new AbortController();
		const judged: JudgeGrader<State> = {
			kind: "judge",
			name: "q",
			axes: [{ id: "x", description: "x" }],
			judge: {
				judgeAxis: async ({ signal }) => {
					controller.abort();
					signal?.throwIfAborted();
					return { verdict: "pass", score: 1, rationale: "" };
				},
			},
			render: () => "m",
		};
		const report = await runEvalSuite(
			params({ tasks: [task("a", { graders: [judged] })], signal: controller.signal }),
		);
		expect(report.status).toBe("aborted");
		expect(report.tasks[0]?.failures).toEqual([{ trial: 0, reason: "aborted" }]);
	});
});
