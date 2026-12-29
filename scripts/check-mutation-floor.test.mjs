import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONTROL_LOGIC, FLOOR, findUnderFloor, main } from "./check-mutation-floor.mjs";
import { memoryIo } from "./lib/memory-io.mjs";

const mutants = (counts) =>
	Object.entries(counts).flatMap(([status, count]) =>
		Array.from({ length: count }, () => ({ status })),
	);

/** A report in which every guarded file scores 100, except for the given ones. */
function reportWith(overrides = {}) {
	const files = Object.fromEntries(
		CONTROL_LOGIC.map((path) => [path, { mutants: mutants({ Killed: 10 }) }]),
	);
	for (const [path, counts] of Object.entries(overrides)) {
		if (counts === undefined) delete files[path];
		else files[path] = { mutants: mutants(counts) };
	}
	return { files };
}

const [first, second] = CONTROL_LOGIC;

describe("findUnderFloor", () => {
	it("accepts a report in which every guarded file reaches the floor", () => {
		expect(findUnderFloor(reportWith())).toEqual([]);
		expect(
			findUnderFloor(reportWith({ [first]: { Killed: FLOOR, Survived: 100 - FLOOR } })),
		).toEqual([]);
	});

	it("names each file below the floor, whatever the others score", () => {
		const problems = findUnderFloor(
			reportWith({ [first]: { Killed: 59, Survived: 41 }, [second]: { Survived: 3 } }),
		);
		expect(problems).toEqual([`${first}: 59.0`, `${second}: 0.0`]);
	});

	it("counts a timeout as detected and an uncovered mutant as missed, as Stryker does", () => {
		expect(findUnderFloor(reportWith({ [first]: { Timeout: 6, NoCoverage: 4 } }))).toEqual([]);
		expect(findUnderFloor(reportWith({ [first]: { Killed: 5, NoCoverage: 5 } }))).toEqual([
			`${first}: 50.0`,
		]);
	});

	it("leaves mutants that could not be judged out of the score", () => {
		expect(
			findUnderFloor(reportWith({ [first]: { Killed: 6, Survived: 4, RuntimeError: 90 } })),
		).toEqual([]);
	});

	it("reports a guarded file that is missing or has no judged mutant", () => {
		expect(
			findUnderFloor(reportWith({ [first]: undefined, [second]: { RuntimeError: 2 } })),
		).toEqual([`${first}: no mutant was tested`, `${second}: no mutant was tested`]);
		expect(findUnderFloor({})).toHaveLength(CONTROL_LOGIC.length);
	});
});

describe("check-mutation-floor", () => {
	let directory;
	beforeEach(() => {
		directory = mkdtempSync(join(tmpdir(), "mutation-floor-"));
	});
	afterEach(() => {
		rmSync(directory, { recursive: true, force: true });
	});

	function run(content, argv = ["mutation.json"]) {
		if (content !== undefined) writeFileSync(join(directory, "mutation.json"), content);
		const io = memoryIo({ argv, cwd: directory });
		return { code: main(io), io };
	}

	it("returns 0 for a good report and says how many files it checked", () => {
		const { code, io } = run(JSON.stringify(reportWith()));
		expect(code).toBe(0);
		expect(io.stdoutText()).toBe("Mutation floor: 10 files score at least 60\n");
	});

	it("returns 1 and names the file that is below the floor", () => {
		const { code, io } = run(JSON.stringify(reportWith({ [first]: { Survived: 1 } })));
		expect(code).toBe(1);
		expect(io.stderrText()).toContain(`${first}: 0.0`);
		expect(io.stdoutText()).toBe("");
	});

	it.each([
		["missing", undefined],
		["not JSON", "{"],
		["empty", "null"],
	])("returns 1 when the report is %s", (_label, content) => {
		const { code, io } = run(content);
		expect(code).toBe(1);
		expect(io.stderrText()).toMatch(/^check-mutation-floor: ./u);
	});

	it("returns 1 when no report is named", () => {
		expect(run(undefined, []).code).toBe(1);
	});
});
