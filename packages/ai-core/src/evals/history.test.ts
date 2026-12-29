import { describe, expect, it } from "vitest";
import { PlatformError } from "../errors";
import {
	appendHistory,
	detectSaturation,
	EMPTY_HISTORY,
	MAX_HISTORY_RUNS,
	parseHistory,
	proposeGraduation,
	serializeHistory,
} from "./history";
import type { CapabilityHistory, EvalReport, HistoryRun, TaskVerdict } from "./types";

type Entry = readonly [taskId: string, verdict: TaskVerdict];

/** A run `n` minutes after a fixed origin, so the number alone fixes the time order. */
function at(n: number): string {
	return new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString();
}

function run(n: number, ...entries: readonly Entry[]): HistoryRun {
	return { at: at(n), tasks: entries.map(([taskId, verdict]) => ({ taskId, verdict })) };
}

function history(...runs: readonly HistoryRun[]): CapabilityHistory {
	return { runs };
}

/** `count` consecutive runs (1..count) in which every given task passes. */
function allPass(count: number, ...ids: readonly string[]): readonly HistoryRun[] {
	return Array.from({ length: count }, (_, i) =>
		run(i + 1, ...ids.map((id): Entry => [id, "pass"])),
	);
}

function report(
	startedAt: string,
	tasks: readonly Entry[],
	category: EvalReport["category"] = "capability",
): EvalReport {
	return {
		category,
		startedAt,
		saturated: false,
		tasks: tasks.map(([taskId, verdict]) => ({
			taskId,
			verdict,
			trials: 3,
			passed: verdict === "pass" ? 3 : 1,
			successRate: verdict === "pass" ? 1 : 0.33,
			score: undefined,
			durationMs: 10,
			tokens: 100,
			overTrigger: false,
			unknown: 0,
		})),
	};
}

function deepFreeze<T>(value: T): T {
	if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const child of Object.values(value)) deepFreeze(child);
	}
	return value;
}

function expectInvalid(action: () => unknown): void {
	try {
		action();
	} catch (error) {
		expect(error).toBeInstanceOf(PlatformError);
		expect((error as PlatformError).code).toBe("invalid-request");
		return;
	}
	expect.unreachable("expected the call to throw");
}

describe("detectSaturation", () => {
	it("is false for an empty history rather than vacuously true", () => {
		expect(detectSaturation(EMPTY_HISTORY)).toBe(false);
	});

	it("is false while fewer runs than required exist, even when all of them pass", () => {
		expect(detectSaturation(history(...allPass(2, "a", "b")))).toBe(false);
		expect(detectSaturation(history(...allPass(2, "a", "b")), 3)).toBe(false);
	});

	it("is true when every task passes in each of the last 3 runs", () => {
		expect(detectSaturation(history(...allPass(3, "a", "b")))).toBe(true);
	});

	it("honours a configured number of runs", () => {
		expect(detectSaturation(history(...allPass(2, "a")), 2)).toBe(true);
		expect(detectSaturation(history(...allPass(4, "a")), 5)).toBe(false);
		expect(detectSaturation(history(...allPass(1, "a")), 1)).toBe(true);
	});

	it("ignores runs older than the window: an old failure does not block saturation", () => {
		const h = history(
			run(1, ["a", "fail"]),
			...allPass(3, "a").map((r, i) => ({ ...r, at: at(i + 2) })),
		);
		expect(detectSaturation(h)).toBe(true);
	});

	it("is false when one task fails in the newest run", () => {
		const h = history(
			run(1, ["a", "pass"], ["b", "pass"]),
			run(2, ["a", "pass"], ["b", "pass"]),
			run(3, ["a", "pass"], ["b", "fail"]),
		);
		expect(detectSaturation(h)).toBe(false);
	});

	it("is false when one task fails in the middle of the window", () => {
		const h = history(
			run(1, ["a", "pass"], ["b", "pass"]),
			run(2, ["a", "pass"], ["b", "fail"]),
			run(3, ["a", "pass"], ["b", "pass"]),
		);
		expect(detectSaturation(h)).toBe(false);
	});

	it("counts the oldest run of the window too", () => {
		const h = history(
			run(1, ["a", "fail"]),
			run(2, ["a", "pass"]),
			run(3, ["a", "pass"]),
			run(4, ["a", "pass"]),
		);
		expect(detectSaturation(h, 3)).toBe(true);
		expect(detectSaturation(h, 4)).toBe(false);
	});

	it("treats a budget-exhausted run as a break in the streak", () => {
		const h = history(
			run(1, ["a", "pass"]),
			run(2, ["a", "budget-exhausted"]),
			run(3, ["a", "pass"]),
		);
		expect(detectSaturation(h)).toBe(false);
	});

	it("treats a task missing from an earlier run of the window as a break", () => {
		const h = history(
			run(1, ["a", "pass"]),
			run(2, ["a", "pass"], ["b", "pass"]),
			run(3, ["a", "pass"], ["b", "pass"]),
		);
		expect(detectSaturation(h)).toBe(false);
	});

	it("is blocked by a task that appears only in the newest run", () => {
		const h = history(
			run(1, ["a", "pass"]),
			run(2, ["a", "pass"]),
			run(3, ["a", "pass"], ["new", "pass"]),
		);
		expect(detectSaturation(h)).toBe(false);
	});

	it("judges the tasks of the newest run: a task that left the set no longer blocks", () => {
		const h = history(
			run(1, ["a", "pass"], ["b", "pass"]),
			run(2, ["a", "pass"], ["b", "pass"]),
			run(3, ["a", "pass"]),
		);
		expect(detectSaturation(h)).toBe(true);
		const withNewcomer = history(...h.runs, run(4, ["a", "pass"], ["b", "pass"]));
		expect(detectSaturation(withNewcomer)).toBe(false);
	});

	it("ignores a failure of a task that has since left the set", () => {
		const h = history(
			run(1, ["a", "pass"], ["gone", "fail"]),
			run(2, ["a", "pass"]),
			run(3, ["a", "pass"]),
		);
		expect(detectSaturation(h)).toBe(true);
	});

	it("is false when the newest run holds no tasks", () => {
		const h = history(...allPass(3, "a"), run(4));
		expect(detectSaturation(h)).toBe(false);
		expect(detectSaturation(history(run(1), run(2), run(3)))).toBe(false);
	});

	it("is false when a run lists the same task twice and one entry fails", () => {
		const h = history(
			run(1, ["a", "pass"]),
			run(2, ["a", "pass"]),
			run(3, ["a", "pass"], ["a", "fail"]),
		);
		expect(detectSaturation(h)).toBe(false);
	});

	it("orders runs by time, not by array position", () => {
		const newestFailureFirst = history(
			run(4, ["a", "fail"]),
			run(1, ["a", "pass"]),
			run(2, ["a", "pass"]),
			run(3, ["a", "pass"]),
		);
		expect(detectSaturation(newestFailureFirst)).toBe(false);
		const oldFailureLast = history(
			run(2, ["a", "pass"]),
			run(3, ["a", "pass"]),
			run(4, ["a", "pass"]),
			run(1, ["a", "fail"]),
		);
		expect(detectSaturation(oldFailureLast)).toBe(true);
	});

	it("keeps array order between runs with the same timestamp", () => {
		const tied = (...verdicts: readonly TaskVerdict[]): readonly HistoryRun[] =>
			verdicts.map((v) => ({ at: at(1), tasks: [{ taskId: "a", verdict: v }] }));
		const h = history(...tied("fail", "pass"), run(2, ["a", "pass"]), run(3, ["a", "pass"]));
		expect(detectSaturation(h)).toBe(true);
		const reversed = history(...tied("pass", "fail"), run(2, ["a", "pass"]), run(3, ["a", "pass"]));
		expect(detectSaturation(reversed)).toBe(false);
	});

	it("does not mutate or reorder its input", () => {
		const h = deepFreeze(
			history(run(3, ["a", "pass"]), run(1, ["a", "pass"]), run(2, ["a", "pass"])),
		);
		const before = JSON.stringify(h);
		expect(detectSaturation(h)).toBe(true);
		expect(JSON.stringify(h)).toBe(before);
	});

	it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, MAX_HISTORY_RUNS + 1])(
		"rejects %s as the number of runs, even for an empty history",
		(runs) => {
			expectInvalid(() => detectSaturation(EMPTY_HISTORY, runs));
			expectInvalid(() => detectSaturation(history(...allPass(3, "a")), runs));
		},
	);
});

describe("proposeGraduation", () => {
	it("proposes the tasks that passed in each of the last 3 runs, sorted", () => {
		const h = history(
			run(1, ["b", "pass"], ["a", "pass"], ["c", "fail"]),
			run(2, ["b", "pass"], ["a", "pass"], ["c", "pass"]),
			run(3, ["b", "pass"], ["a", "pass"], ["c", "pass"]),
		);
		expect(proposeGraduation(h)).toEqual(["a", "b"]);
	});

	it("sorts by code unit so the order does not depend on the locale", () => {
		const h = history(...allPass(3, "b", "a", "B", "_x", "10", "9"));
		expect(proposeGraduation(h)).toEqual(["10", "9", "B", "_x", "a", "b"]);
	});

	it("proposes nothing while fewer runs than required exist", () => {
		expect(proposeGraduation(history(...allPass(2, "a")))).toEqual([]);
		expect(proposeGraduation(EMPTY_HISTORY)).toEqual([]);
	});

	it("requires a consecutive streak: one failure inside the window disqualifies", () => {
		const h = history(
			run(1, ["a", "pass"]),
			run(2, ["a", "pass"]),
			run(3, ["a", "fail"]),
			run(4, ["a", "pass"]),
			run(5, ["a", "pass"]),
		);
		expect(proposeGraduation(h)).toEqual([]);
		expect(proposeGraduation(h, 2)).toEqual(["a"]);
	});

	it("does not count passes outside the streak: four passes in five runs is not three in a row", () => {
		const h = history(
			run(1, ["a", "pass"]),
			run(2, ["a", "pass"]),
			run(3, ["a", "fail"]),
			run(4, ["a", "pass"]),
			run(5, ["a", "pass"]),
		);
		expect(proposeGraduation(h, 3)).toEqual([]);
	});

	it("does not propose a task that failed in the newest run, however often it passed before", () => {
		const h = history(...allPass(5, "a"), run(6, ["a", "fail"]));
		expect(proposeGraduation(h)).toEqual([]);
	});

	it("takes budget-exhausted as a break", () => {
		const h = history(
			run(1, ["a", "pass"]),
			run(2, ["a", "budget-exhausted"]),
			run(3, ["a", "pass"]),
			run(4, ["a", "pass"]),
		);
		expect(proposeGraduation(h)).toEqual([]);
		expect(proposeGraduation(h, 2)).toEqual(["a"]);
	});

	it("does not propose a task missing from the newest run", () => {
		const h = history(
			run(1, ["a", "pass"], ["old", "pass"]),
			run(2, ["a", "pass"], ["old", "pass"]),
			run(3, ["a", "pass"]),
		);
		expect(proposeGraduation(h)).toEqual(["a"]);
	});

	it("does not propose a task that is missing from an earlier run of the window", () => {
		const h = history(
			run(1, ["a", "pass"]),
			run(2, ["a", "pass"], ["new", "pass"]),
			run(3, ["a", "pass"], ["new", "pass"]),
		);
		expect(proposeGraduation(h)).toEqual(["a"]);
		expect(proposeGraduation(h, 2)).toEqual(["a", "new"]);
	});

	it("lists a task once even when a run repeats it", () => {
		const h = history(...allPass(3, "a"), run(4, ["a", "pass"], ["a", "pass"]));
		expect(proposeGraduation(h)).toEqual(["a"]);
	});

	it("does not propose a task whose duplicate entries disagree", () => {
		const h = history(
			run(1, ["a", "pass"]),
			run(2, ["a", "pass"]),
			run(3, ["a", "pass"], ["a", "fail"]),
		);
		expect(proposeGraduation(h)).toEqual([]);
	});

	it("orders runs by time and does not mutate its input", () => {
		const h = deepFreeze(
			history(
				run(4, ["a", "fail"]),
				run(1, ["a", "pass"]),
				run(2, ["a", "pass"]),
				run(3, ["a", "pass"]),
			),
		);
		expect(proposeGraduation(h)).toEqual([]);
		expect(
			proposeGraduation(
				history(
					run(3, ["a", "pass"]),
					run(1, ["a", "fail"]),
					run(2, ["a", "pass"]),
					run(4, ["a", "pass"]),
				),
			),
		).toEqual(["a"]);
	});

	it("returns a fresh array each time", () => {
		const h = history(...allPass(3, "a"));
		expect(proposeGraduation(h)).not.toBe(proposeGraduation(h));
	});

	it.each([0, -3, 2.5, Number.NaN, Number.NEGATIVE_INFINITY, MAX_HISTORY_RUNS + 1])(
		"rejects %s as the number of runs",
		(runs) => {
			expectInvalid(() => proposeGraduation(EMPTY_HISTORY, runs));
		},
	);
});

describe("appendHistory", () => {
	it("records the start time and the per-task verdicts, and keeps the earlier runs", () => {
		const before = history(run(1, ["a", "pass"]), run(2, ["a", "fail"]));
		const next = appendHistory(
			before,
			report(at(3), [
				["a", "pass"],
				["b", "budget-exhausted"],
			]),
		);
		expect(next.runs).toEqual([
			run(1, ["a", "pass"]),
			run(2, ["a", "fail"]),
			run(3, ["a", "pass"], ["b", "budget-exhausted"]),
		]);
	});

	it("returns a new history and leaves a frozen input untouched", () => {
		const before = deepFreeze(history(run(1, ["a", "pass"])));
		const input = deepFreeze(report(at(2), [["a", "pass"]]));
		const next = appendHistory(before, input);
		expect(next).not.toBe(before);
		expect(next.runs).not.toBe(before.runs);
		expect(before.runs).toHaveLength(1);
		expect(Object.isFrozen(next)).toBe(true);
		expect(Object.isFrozen(next.runs)).toBe(true);
	});

	it("does not share structure with the report it records", () => {
		const input = report(at(2), [["a", "pass"]]);
		const next = appendHistory(EMPTY_HISTORY, input);
		const recorded = next.runs[0]?.tasks[0];
		expect(recorded).toEqual({ taskId: "a", verdict: "pass" });
		expect(recorded).not.toBe(input.tasks[0]);
	});

	it("keeps only the time and the verdicts, none of the other report fields", () => {
		const next = appendHistory(EMPTY_HISTORY, report(at(1), [["a", "pass"]]));
		expect(Object.keys(next.runs[0] ?? {}).sort()).toEqual(["at", "tasks"]);
		expect(Object.keys(next.runs[0]?.tasks[0] ?? {}).sort()).toEqual(["taskId", "verdict"]);
	});

	it("writes the tasks of a run in id order so the file diff stays small", () => {
		const next = appendHistory(
			EMPTY_HISTORY,
			report(at(1), [
				["b", "pass"],
				["a", "fail"],
				["B", "pass"],
			]),
		);
		expect(next.runs[0]?.tasks.map((t) => t.taskId)).toEqual(["B", "a", "b"]);
	});

	it("places a run that is older than the newest in time order", () => {
		const before = history(run(1, ["a", "pass"]), run(3, ["a", "pass"]));
		const next = appendHistory(before, report(at(2), [["a", "fail"]]));
		expect(next.runs.map((r) => r.at)).toEqual([at(1), at(2), at(3)]);
	});

	it("refuses a report of the regression category", () => {
		expectInvalid(() => appendHistory(EMPTY_HISTORY, report(at(1), [["a", "pass"]], "regression")));
	});

	it("refuses a duplicate start time", () => {
		const before = history(run(1, ["a", "pass"]));
		expectInvalid(() => appendHistory(before, report(at(1), [["a", "fail"]])));
	});

	it("refuses duplicate task ids in one report", () => {
		expectInvalid(() =>
			appendHistory(
				EMPTY_HISTORY,
				report(at(1), [
					["a", "pass"],
					["a", "fail"],
				]),
			),
		);
	});

	it("refuses a verdict outside pass, fail and budget-exhausted", () => {
		const good = report(at(1), [["a", "pass"]]);
		const bad = {
			...good,
			tasks: good.tasks.map((t) => ({ ...t, verdict: "skipped" })),
		} as unknown as EvalReport;
		expectInvalid(() => appendHistory(EMPTY_HISTORY, bad));
		expectInvalid(() =>
			appendHistory(EMPTY_HISTORY, report(at(1), [["a", "__proto__" as TaskVerdict]])),
		);
	});

	it.each([
		"",
		"yesterday",
		"2026-12-01",
		"2026-12-01T00:00:00Z",
		"2026-12-01T00:00:00.000+09:00",
		"2026-02-30T00:00:00.000Z",
		"2026-12-01T24:00:00.000Z",
		"2026-12-01T00:00:00.000Z\n",
	])("refuses the start time %j", (startedAt) => {
		expectInvalid(() => appendHistory(EMPTY_HISTORY, report(startedAt, [["a", "pass"]])));
	});

	it("refuses a report without tasks, which proves nothing about saturation", () => {
		expectInvalid(() => appendHistory(EMPTY_HISTORY, report(at(1), [])));
	});

	it.each(["", "x".repeat(101)])("refuses the task id %j", (taskId) => {
		expectInvalid(() => appendHistory(EMPTY_HISTORY, report(at(1), [[taskId, "pass"]])));
	});

	it("does not echo the offending value in its error", () => {
		try {
			appendHistory(EMPTY_HISTORY, report("SECRET-TOKEN-123", [["a", "pass"]]));
			expect.unreachable("expected the call to throw");
		} catch (error) {
			expect(String((error as Error).message)).not.toContain("SECRET-TOKEN-123");
			expect(JSON.stringify((error as PlatformError).details)).not.toContain("SECRET-TOKEN-123");
		}
	});

	it("refuses to build on a history that is itself invalid", () => {
		const broken = history(run(1, ["a", "pass"]), run(1, ["a", "pass"]));
		expectInvalid(() => appendHistory(broken, report(at(2), [["a", "pass"]])));
	});

	it("caps the history by dropping the oldest runs, and the streak logic still works", () => {
		let h: CapabilityHistory = EMPTY_HISTORY;
		for (let i = 0; i < MAX_HISTORY_RUNS + 5; i++) {
			h = appendHistory(h, report(at(i), [["a", "pass"]]));
		}
		expect(h.runs).toHaveLength(MAX_HISTORY_RUNS);
		expect(h.runs[0]?.at).toBe(at(5));
		expect(h.runs.at(-1)?.at).toBe(at(MAX_HISTORY_RUNS + 4));
		expect(detectSaturation(h, MAX_HISTORY_RUNS)).toBe(true);
		expect(proposeGraduation(h, MAX_HISTORY_RUNS)).toEqual(["a"]);
		const failed = appendHistory(h, report(at(MAX_HISTORY_RUNS + 5), [["a", "fail"]]));
		expect(failed.runs).toHaveLength(MAX_HISTORY_RUNS);
		expect(detectSaturation(failed)).toBe(false);
	});

	it("feeds detectSaturation: three appended passing runs saturate, a failing fourth ends it", () => {
		let h: CapabilityHistory = EMPTY_HISTORY;
		for (const n of [1, 2, 3])
			h = appendHistory(
				h,
				report(at(n), [
					["a", "pass"],
					["b", "pass"],
				]),
			);
		expect(detectSaturation(h)).toBe(true);
		h = appendHistory(
			h,
			report(at(4), [
				["a", "pass"],
				["b", "fail"],
			]),
		);
		expect(detectSaturation(h)).toBe(false);
	});
});

describe("serializeHistory", () => {
	it("writes tab-indented JSON with a fixed key order and a trailing newline", () => {
		const h = history({ at: at(1), tasks: [{ verdict: "pass", taskId: "a" }] });
		expect(serializeHistory(h)).toBe(
			[
				"{",
				'\t"runs": [',
				"\t\t{",
				`\t\t\t"at": "${at(1)}",`,
				'\t\t\t"tasks": [',
				"\t\t\t\t{",
				'\t\t\t\t\t"taskId": "a",',
				'\t\t\t\t\t"verdict": "pass"',
				"\t\t\t\t}",
				"\t\t\t]",
				"\t\t}",
				"\t]",
				"}",
				"",
			].join("\n"),
		);
	});

	it("writes an empty history as an empty runs array", () => {
		expect(serializeHistory(EMPTY_HISTORY)).toBe('{\n\t"runs": []\n}\n');
	});

	it("leaves out fields that are not part of the format", () => {
		const sneaky = {
			runs: [{ at: at(1), extra: 1, tasks: [{ taskId: "a", verdict: "pass", note: "x" }] }],
		};
		expect(serializeHistory(sneaky as unknown as CapabilityHistory)).not.toMatch(/extra|note/);
	});
});

describe("parseHistory", () => {
	it("round-trips a valid file byte for byte", () => {
		const h = history(
			run(1, ["a", "pass"], ["b", "fail"]),
			run(2, ["a", "pass"], ["b", "budget-exhausted"]),
		);
		const text = serializeHistory(h);
		const parsed = parseHistory(text);
		expect(parsed.warning).toBeUndefined();
		expect("warning" in parsed).toBe(false);
		expect(parsed.history).toEqual(h);
		expect(serializeHistory(parsed.history)).toBe(text);
	});

	it("reads an empty history without a warning", () => {
		const parsed = parseHistory(serializeHistory(EMPTY_HISTORY));
		expect(parsed).toEqual({ history: EMPTY_HISTORY });
	});

	it("returns a frozen history", () => {
		const parsed = parseHistory(serializeHistory(history(run(1, ["a", "pass"]))));
		expect(Object.isFrozen(parsed.history)).toBe(true);
		expect(Object.isFrozen(parsed.history.runs)).toBe(true);
		expect(Object.isFrozen(parsed.history.runs[0]?.tasks)).toBe(true);
	});

	it("orders runs found out of order by time", () => {
		const text = JSON.stringify({ runs: [run(2, ["a", "pass"]), run(1, ["a", "fail"])] });
		const parsed = parseHistory(text);
		expect(parsed.warning).toBeUndefined();
		expect(parsed.history.runs.map((r) => r.at)).toEqual([at(1), at(2)]);
	});

	const SECRET = "SECRET-TOKEN-123";
	const valid = (): { runs: { at: string; tasks: { taskId: string; verdict: string }[] }[] } => ({
		runs: [{ at: at(1), tasks: [{ taskId: "a", verdict: "pass" }] }],
	});
	const withRun = (mutate: (r: { at: unknown; tasks: unknown }) => void): string => {
		const base = valid();
		mutate(base.runs[0] as never);
		return JSON.stringify(base);
	};

	const broken: readonly (readonly [name: string, text: string])[] = [
		["empty text", ""],
		["whitespace", "  \n"],
		["not JSON", `{ runs: [ ${SECRET}`],
		["truncated", serializeHistory(history(run(1, ["a", "pass"]))).slice(0, 40)],
		["null", "null"],
		["array", "[]"],
		["number", "3"],
		["string", JSON.stringify(SECRET)],
		["missing runs", "{}"],
		["runs not an array", JSON.stringify({ runs: { [SECRET]: 1 } })],
		["runs a string", JSON.stringify({ runs: SECRET })],
		["extra top-level field", JSON.stringify({ runs: [], [SECRET]: 1 })],
		["__proto__ at the top", `{"__proto__":{"polluted":true},"runs":[]}`],
		["__proto__ in a run", `{"runs":[{"at":"${at(1)}","tasks":[],"__proto__":{"x":1}}]}`],
		[
			"__proto__ in a task",
			`{"runs":[{"at":"${at(1)}","tasks":[{"taskId":"a","verdict":"pass","__proto__":{}}]}]}`,
		],
		["constructor field", JSON.stringify({ runs: [], constructor: { prototype: {} } })],
		["run is null", JSON.stringify({ runs: [null] })],
		["run is an array", JSON.stringify({ runs: [[]] })],
		["extra run field", withRun((r) => Object.assign(r, { [SECRET]: 1 }))],
		["missing at", withRun((r) => delete (r as { at?: unknown }).at)],
		["tasks not an array", withRun((r) => (r.tasks = SECRET))],
		["task is a string", withRun((r) => (r.tasks = [SECRET]))],
		["task is null", withRun((r) => (r.tasks = [null]))],
		[
			"extra task field",
			withRun((r) => (r.tasks = [{ taskId: "a", verdict: "pass", [SECRET]: 1 }])),
		],
		["missing verdict", withRun((r) => (r.tasks = [{ taskId: "a" }]))],
		["missing taskId", withRun((r) => (r.tasks = [{ verdict: "pass" }]))],
		["bad verdict", withRun((r) => (r.tasks = [{ taskId: "a", verdict: SECRET }]))],
		["verdict unknown", withRun((r) => (r.tasks = [{ taskId: "a", verdict: "unknown" }]))],
		["verdict a number", withRun((r) => (r.tasks = [{ taskId: "a", verdict: 1 }]))],
		["verdict inherited name", withRun((r) => (r.tasks = [{ taskId: "a", verdict: "toString" }]))],
		["taskId a number", withRun((r) => (r.tasks = [{ taskId: 7, verdict: "pass" }]))],
		["taskId empty", withRun((r) => (r.tasks = [{ taskId: "", verdict: "pass" }]))],
		[
			"taskId too long",
			withRun((r) => (r.tasks = [{ taskId: SECRET.padEnd(101, "x"), verdict: "pass" }])),
		],
		[
			"duplicate taskId in a run",
			withRun(
				(r) =>
					(r.tasks = [
						{ taskId: "a", verdict: "pass" },
						{ taskId: "a", verdict: "fail" },
					]),
			),
		],
		["at a number", withRun((r) => (r.at = 1_800_000_000_000))],
		["at free text", withRun((r) => (r.at = SECRET))],
		["at date only", withRun((r) => (r.at = "2026-12-01"))],
		["at without millis", withRun((r) => (r.at = "2026-12-01T00:00:00Z"))],
		["at with an offset", withRun((r) => (r.at = "2026-12-01T00:00:00.000+09:00"))],
		["at an impossible day", withRun((r) => (r.at = "2026-02-30T00:00:00.000Z"))],
		["at with a trailing newline", withRun((r) => (r.at = `${at(1)}\n`))],
		["duplicate at", JSON.stringify({ runs: [run(1, ["a", "pass"]), run(1, ["a", "fail"])] })],
		[
			"too many runs",
			JSON.stringify({
				runs: Array.from({ length: MAX_HISTORY_RUNS + 1 }, (_, i) => run(i, ["a", "pass"])),
			}),
		],
		[
			"too many tasks in a run",
			JSON.stringify({
				runs: [run(1, ...Array.from({ length: 101 }, (_, i): Entry => [`t${i}`, "pass"]))],
			}),
		],
		["huge input", ` ${"x".repeat(5_000_000)}`],
		["deeply nested", "[".repeat(1_000_000)],
	];

	it.each(broken)(
		"gives an empty history and a short warning, not an exception, for %s",
		(_name, text) => {
			const parsed = parseHistory(text);
			expect(parsed.history).toEqual(EMPTY_HISTORY);
			expect(parsed.history.runs).toHaveLength(0);
			expect(typeof parsed.warning).toBe("string");
			expect((parsed.warning ?? "").length).toBeGreaterThan(0);
			expect((parsed.warning ?? "").length).toBeLessThan(200);
			expect(parsed.warning).not.toContain(SECRET);
			expect(parsed.warning).not.toContain("polluted");
		},
	);

	it("does not throw on a non-string argument", () => {
		for (const value of [undefined, null, 3, {}, []]) {
			const parsed = parseHistory(value as never);
			expect(parsed.history).toEqual(EMPTY_HISTORY);
			expect(parsed.warning).toBeTruthy();
		}
	});

	it("leaves Object.prototype alone when the text carries a __proto__ key", () => {
		parseHistory(`{"__proto__":{"polluted":true},"runs":[]}`);
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});

	it("reports that saturation is not judged, so the caller does not guess", () => {
		expect(parseHistory("{").warning).toMatch(/not judged/i);
	});

	it("accepts a file at the size limits", () => {
		const ids = Array.from({ length: 100 }, (_, i) => `task-${String(i).padStart(3, "0")}`);
		const full = history(
			...Array.from({ length: MAX_HISTORY_RUNS }, (_, i) =>
				run(i, ...ids.map((id): Entry => [id, "pass"])),
			),
		);
		const parsed = parseHistory(serializeHistory(full));
		expect(parsed.warning).toBeUndefined();
		expect(parsed.history.runs).toHaveLength(MAX_HISTORY_RUNS);
	});
});
