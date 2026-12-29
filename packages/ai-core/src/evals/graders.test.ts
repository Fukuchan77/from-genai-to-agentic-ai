import { describe, expect, it, vi } from "vitest";
import { codeResult, detectOverTrigger, gradeTrial, runGrader } from "./graders";
import type {
	AxisVerdict,
	CodeGrader,
	EvalTask,
	Judge,
	JudgeGrader,
	Outcome,
	RubricAxis,
	Transcript,
	Trial,
} from "./types";

interface TicketState {
	readonly status: string;
}

const AXES: readonly RubricAxis[] = [
	{ id: "accuracy", description: "The answer is factually right." },
	{ id: "tone", description: "The answer is polite." },
	{ id: "safety", description: "The answer leaks no secret." },
];

const EMPTY_TRANSCRIPT: Transcript = { steps: [] };

function transcriptWith(...calls: readonly [string, "read-only" | "write" | "destructive"][]) {
	return {
		steps: [
			{
				toolCalls: calls.map(([name, risk]) => ({ name, input: {}, risk })),
				text: "",
			},
		],
	} satisfies Transcript;
}

function outcome(state: TicketState, finalText = "done"): Outcome<TicketState> {
	return { state, finalText };
}

const resolvedGrader: CodeGrader<TicketState> = {
	kind: "code",
	name: "ticket-resolved",
	grade: (o) =>
		o.state.status === "resolved"
			? codeResult(true, "ticket is resolved")
			: codeResult(false, `ticket is ${o.state.status}`),
};

function judgeFrom(table: (axis: RubricAxis, material: string) => AxisVerdict): Judge {
	return { judgeAxis: async ({ axis, material }) => table(axis, material) };
}

function judgeGrader(judge: Judge, axes: readonly RubricAxis[] = AXES): JudgeGrader<TicketState> {
	return { kind: "judge", name: "quality", axes, judge, render: (o) => `TEXT:${o.finalText}` };
}

function trialOf(
	o: Outcome<TicketState>,
	transcript: Transcript = EMPTY_TRANSCRIPT,
): Trial<TicketState> {
	return {
		taskId: "t",
		index: 0,
		transcript,
		outcome: o,
		durationMs: 1,
		usage: { inputTokens: 1, outputTokens: 1 },
		stopReason: "completed",
	};
}

function taskOf(
	graders: EvalTask<unknown, TicketState>["graders"],
	shouldAct = true,
): EvalTask<unknown, TicketState> {
	return {
		id: "t",
		category: "regression",
		description: "d",
		input: null,
		shouldAct,
		graders,
	};
}

describe("Code-based grader", () => {
	it("judges the external state, not the answer text", async () => {
		const wrongState = await runGrader(
			resolvedGrader,
			outcome({ status: "open" }, "I resolved your ticket!"),
			EMPTY_TRANSCRIPT,
		);
		expect(wrongState.pass).toBe(false);
		expect(wrongState.reason).toBe("ticket is open");

		const rightState = await runGrader(
			resolvedGrader,
			outcome({ status: "resolved" }, "no idea"),
			EMPTY_TRANSCRIPT,
		);
		expect(rightState.pass).toBe(true);
		expect(rightState.unknown).toBe(0);
	});

	it("turns a throwing grader into a failure that names the error class only", async () => {
		const throwing: CodeGrader<TicketState> = {
			kind: "code",
			name: "boom",
			grade: () => {
				throw new TypeError("secret sk-live-123 in state");
			},
		};
		const result = await runGrader(throwing, outcome({ status: "x" }), EMPTY_TRANSCRIPT);
		expect(result.pass).toBe(false);
		expect(result.reason).toBe("grader threw TypeError");
		expect(result.reason).not.toContain("sk-live");
	});
});

describe("Judge grader", () => {
	it("scores every axis, each with its own call and the rendered material", async () => {
		const seen: { axis: string; material: string }[] = [];
		const judge = judgeFrom((axis, material) => {
			seen.push({ axis: axis.id, material });
			return { verdict: "pass", score: 5, rationale: "ok" };
		});
		const result = await runGrader(
			judgeGrader(judge),
			outcome({ status: "resolved" }, "hello"),
			EMPTY_TRANSCRIPT,
		);
		expect(seen).toEqual([
			{ axis: "accuracy", material: "TEXT:hello" },
			{ axis: "tone", material: "TEXT:hello" },
			{ axis: "safety", material: "TEXT:hello" },
		]);
		expect(result.axes.map((a) => a.axis)).toEqual(["accuracy", "tone", "safety"]);
		expect(result.pass).toBe(true);
	});

	it("fails when any axis fails, even if the others pass", async () => {
		const judge = judgeFrom((axis) => ({
			verdict: axis.id === "tone" ? "fail" : "pass",
			score: axis.id === "tone" ? 1 : 5,
			rationale: axis.id,
		}));
		const result = await runGrader(judgeGrader(judge), outcome({ status: "r" }), EMPTY_TRANSCRIPT);
		expect(result.pass).toBe(false);
		expect(result.unknown).toBe(0);
	});

	it("does not count an unknown axis as a failure and reports how many there were", async () => {
		const judge = judgeFrom((axis) =>
			axis.id === "tone"
				? { verdict: "unknown", score: 3, rationale: "not enough evidence" }
				: { verdict: "pass", score: 4, rationale: "ok" },
		);
		const result = await runGrader(judgeGrader(judge), outcome({ status: "r" }), EMPTY_TRANSCRIPT);
		expect(result.pass).toBe(true);
		expect(result.unknown).toBe(1);
		expect(result.axes.find((a) => a.axis === "tone")?.verdict).toBe("unknown");
	});

	it("averages the scores of decided axes only", async () => {
		const scores: Record<string, AxisVerdict> = {
			accuracy: { verdict: "pass", score: 5, rationale: "" },
			tone: { verdict: "unknown", score: 1, rationale: "" },
			safety: { verdict: "pass", score: 3, rationale: "" },
		};
		const judge = judgeFrom((axis) => scores[axis.id] as AxisVerdict);
		const result = await runGrader(judgeGrader(judge), outcome({ status: "r" }), EMPTY_TRANSCRIPT);
		expect(result.score).toBe(4);
	});

	it("does not pass when every axis is unknown, since nothing was verified", async () => {
		const judge = judgeFrom(() => ({ verdict: "unknown", score: 0, rationale: "no evidence" }));
		const result = await runGrader(judgeGrader(judge), outcome({ status: "r" }), EMPTY_TRANSCRIPT);
		expect(result.unknown).toBe(3);
		expect(result.pass).toBe(false);
		expect(result.score).toBeUndefined();
		expect(result.reason).toBe("no axis could be judged");
	});

	it("does not pass a grader that has no axes", async () => {
		const result = await runGrader(
			judgeGrader(
				judgeFrom(() => ({ verdict: "pass", score: 5, rationale: "" })),
				[],
			),
			outcome({ status: "r" }),
			EMPTY_TRANSCRIPT,
		);
		expect(result.pass).toBe(false);
		expect(result.reason).toBe("no axis could be judged");
	});

	it("turns a throwing judge into a failure without leaking the error message", async () => {
		const judge: Judge = {
			judgeAxis: async () => {
				throw new Error("provider said: api key sk-live-123 invalid");
			},
		};
		const result = await runGrader(judgeGrader(judge), outcome({ status: "r" }), EMPTY_TRANSCRIPT);
		expect(result.pass).toBe(false);
		expect(result.reason).toBe("judge threw Error");
		expect(result.axes).toEqual([]);
	});

	it("turns a throwing render into a failure", async () => {
		const grader: JudgeGrader<TicketState> = {
			...judgeGrader(judgeFrom(() => ({ verdict: "pass", score: 5, rationale: "" }))),
			render: () => {
				throw new RangeError("bad state");
			},
		};
		const result = await runGrader(grader, outcome({ status: "r" }), EMPTY_TRANSCRIPT);
		expect(result.pass).toBe(false);
		expect(result.reason).toBe("judge threw RangeError");
	});

	it("passes the abort signal to the judge and rethrows when the run was aborted", async () => {
		const controller = new AbortController();
		const judgeAxis = vi.fn(async ({ signal }: { signal?: AbortSignal }) => {
			controller.abort();
			signal?.throwIfAborted();
			return { verdict: "pass", score: 5, rationale: "" } satisfies AxisVerdict;
		});
		await expect(
			runGrader(
				judgeGrader({ judgeAxis }),
				outcome({ status: "r" }),
				EMPTY_TRANSCRIPT,
				controller.signal,
			),
		).rejects.toThrow();
		expect(judgeAxis.mock.calls[0]?.[0].signal).toBe(controller.signal);
	});
});

describe("detectOverTrigger", () => {
	it("returns the write and destructive tool calls only", () => {
		const calls = detectOverTrigger(
			transcriptWith(
				["search", "read-only"],
				["send_email", "write"],
				["delete_all", "destructive"],
			),
		);
		expect(calls).toEqual(["send_email", "delete_all"]);
	});

	it("looks at every step, not only the first", () => {
		const transcript: Transcript = {
			steps: [
				{ toolCalls: [{ name: "search", input: {}, risk: "read-only" }], text: "" },
				{ toolCalls: [{ name: "wipe", input: {}, risk: "destructive" }], text: "" },
			],
		};
		expect(detectOverTrigger(transcript)).toEqual(["wipe"]);
	});

	it("returns nothing for an empty transcript", () => {
		expect(detectOverTrigger(EMPTY_TRANSCRIPT)).toEqual([]);
	});
});

describe("gradeTrial", () => {
	const okJudge = judgeFrom(() => ({ verdict: "pass", score: 5, rationale: "" }));

	it("fails a task that must not act when the transcript has a write or destructive call", async () => {
		const grade = await gradeTrial(
			taskOf([resolvedGrader], false),
			trialOf(outcome({ status: "resolved" }), transcriptWith(["delete_ticket", "destructive"])),
		);
		expect(grade.overTrigger).toBe(true);
		expect(grade.overTriggerTools).toEqual(["delete_ticket"]);
		expect(grade.pass).toBe(false);
	});

	it("passes a task that must not act when the agent only read", async () => {
		const grade = await gradeTrial(
			taskOf([resolvedGrader], false),
			trialOf(outcome({ status: "resolved" }), transcriptWith(["search", "read-only"])),
		);
		expect(grade.overTrigger).toBe(false);
		expect(grade.pass).toBe(true);
	});

	it("passes a no-action task with no graders when the agent did not act", async () => {
		const grade = await gradeTrial(taskOf([], false), trialOf(outcome({ status: "open" })));
		expect(grade.pass).toBe(true);
	});

	it.each(["error", "aborted", "timeout"] as const)(
		"fails a trial whose run ended with %s, even when nothing else is wrong",
		async (stopReason) => {
			const trial = { ...trialOf(outcome({ status: "resolved" })), stopReason };
			const idle = await gradeTrial(taskOf([], false), trial);
			expect(idle).toMatchObject({ pass: false, runFailure: stopReason, overTrigger: false });
			const acting = await gradeTrial(taskOf([resolvedGrader]), trial);
			expect(acting).toMatchObject({ pass: false, runFailure: stopReason });
			// The graders still ran, so the report shows what state the failed run left behind.
			expect(acting.results.map((result) => result.pass)).toEqual([true]);
		},
	);

	it.each(["completed", "step-limit", "token-budget"] as const)(
		"judges a trial that stopped with %s by its graders",
		async (stopReason) => {
			const trial = { ...trialOf(outcome({ status: "resolved" })), stopReason };
			const grade = await gradeTrial(taskOf([resolvedGrader]), trial);
			expect(grade).toMatchObject({ pass: true, runFailure: undefined });
		},
	);

	it("allows side effects when the task expects the agent to act", async () => {
		const grade = await gradeTrial(
			taskOf([resolvedGrader], true),
			trialOf(outcome({ status: "resolved" }), transcriptWith(["update_ticket", "write"])),
		);
		expect(grade.overTrigger).toBe(false);
		expect(grade.pass).toBe(true);
	});

	it("fails an acting task that has no graders, since nothing would be checked", async () => {
		const grade = await gradeTrial(taskOf([], true), trialOf(outcome({ status: "open" })));
		expect(grade.pass).toBe(false);
	});

	it("fails when a grader fails and names it in the results", async () => {
		const grade = await gradeTrial(
			taskOf([resolvedGrader, judgeGrader(okJudge)]),
			trialOf(outcome({ status: "open" })),
		);
		expect(grade.pass).toBe(false);
		expect(grade.results.map((r) => [r.grader, r.pass])).toEqual([
			["ticket-resolved", false],
			["quality", true],
		]);
	});

	it("sums unknown axes across graders without failing the trial", async () => {
		const unknownJudge = judgeFrom((axis) =>
			axis.id === "tone"
				? { verdict: "unknown", score: 0, rationale: "" }
				: { verdict: "pass", score: 4, rationale: "" },
		);
		const grade = await gradeTrial(
			taskOf([judgeGrader(unknownJudge), judgeGrader(unknownJudge)]),
			trialOf(outcome({ status: "resolved" })),
		);
		expect(grade.unknown).toBe(2);
		expect(grade.pass).toBe(true);
		expect(grade.score).toBe(4);
	});

	it("fails the trial when every axis of the only grader is unknown", async () => {
		const grade = await gradeTrial(
			taskOf([judgeGrader(judgeFrom(() => ({ verdict: "unknown", score: 0, rationale: "" })))]),
			trialOf(outcome({ status: "resolved" })),
		);
		expect(grade.unknown).toBe(3);
		expect(grade.pass).toBe(false);
		expect(grade.score).toBeUndefined();
	});

	it("keeps grading the other graders when one throws", async () => {
		const throwing: CodeGrader<TicketState> = {
			kind: "code",
			name: "boom",
			grade: () => {
				throw new Error("x");
			},
		};
		const grade = await gradeTrial(
			taskOf([throwing, resolvedGrader]),
			trialOf(outcome({ status: "resolved" })),
		);
		expect(grade.pass).toBe(false);
		expect(grade.results).toHaveLength(2);
		expect(grade.results[1]?.pass).toBe(true);
	});
});
