import { describe, expect, it } from "vitest";
import { PlatformError } from "../errors";
import { CanonicalFeatureList, type FeatureListDifference, parseFeatureList } from "./feature-list";

const CANARY = "canary-marker-9f3a";

function entry(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id,
		description: `Feature ${id}`,
		verify: `tests/${id}.test.mjs`,
		passes: false,
		...overrides,
	};
}

function listText(...features: Record<string, unknown>[]): string {
	return JSON.stringify({ features });
}

function canonicalOf(...ids: string[]): CanonicalFeatureList {
	return new CanonicalFeatureList(parseFeatureList(listText(...ids.map((id) => entry(id)))));
}

function failureOf(run: () => unknown): PlatformError {
	try {
		run();
	} catch (error) {
		expect(error).toBeInstanceOf(PlatformError);
		return error as PlatformError;
	}
	throw new Error("expected the call to throw");
}

function kinds(differences: readonly FeatureListDifference[]): string[] {
	return differences.map((d) => ("id" in d ? `${d.kind}:${d.id}` : d.kind));
}

describe("parseFeatureList", () => {
	it("returns the features in order with their fields", () => {
		const list = parseFeatureList(listText(entry("login"), entry("logout")));
		expect(list.features).toEqual([entry("login"), entry("logout")]);
	});

	it("forces passes to false, whatever the Initializer wrote", () => {
		const list = parseFeatureList(
			listText(
				entry("a", { passes: true }),
				entry("b", { passes: false }),
				entry("c", { passes: true }),
			),
		);
		expect(list.features.map((f) => f.passes)).toEqual([false, false, false]);
	});

	it("accepts an id of 1 and of 40 characters from the allowed alphabet", () => {
		const longest = `a-${"0".repeat(38)}`;
		expect(longest).toHaveLength(40);
		const list = parseFeatureList(listText(entry("x"), entry(longest), entry("-")));
		expect(list.features.map((f) => f.id)).toEqual(["x", longest, "-"]);
	});

	it.each([
		["41 characters", "a".repeat(41)],
		["empty", ""],
		["upper case", "Login"],
		["an underscore", "log_in"],
		["a slash", "a/b"],
		["a dot", "a.b"],
		["a space", "a b"],
		["a newline at the end", "login\n"],
		["a non-ASCII letter", "ログイン"],
	])("rejects an id with %s", (_name, id) => {
		expect(() => parseFeatureList(listText(entry(id)))).toThrow(PlatformError);
	});

	it("rejects two features with the same id, even when the rest differs", () => {
		const error = failureOf(() =>
			parseFeatureList(listText(entry("dup"), entry("other"), entry("dup", { description: "x" }))),
		);
		expect(error.code).toBe("output-invalid");
	});

	it.each([
		["a different file name", "tests/other.test.mjs"],
		["another directory", "spec/a.test.mjs"],
		["a parent path", "tests/../a.test.mjs"],
		["another extension", "tests/a.test.js"],
		["an absolute path", "/work/tests/a.test.mjs"],
		["a suffix", "tests/a.test.mjs "],
	])("rejects a verify path with %s", (_name, verify) => {
		expect(() => parseFeatureList(listText(entry("a", { verify })))).toThrow(PlatformError);
	});

	it("accepts only the verify path tests/<id>.test.mjs of the same feature", () => {
		const text = listText(entry("a"), entry("b", { verify: "tests/a.test.mjs" }));
		expect(() => parseFeatureList(text)).toThrow(PlatformError);
	});

	it.each([
		["not JSON", "{not json"],
		["empty text", ""],
		["JSON null", "null"],
		["an array", "[]"],
		["an object without features", "{}"],
		["an empty feature list", listText()],
		["features that is not an array", '{"features":{}}'],
		["a feature that is not an object", '{"features":["a"]}'],
		[
			"an unknown key at the top",
			'{"features":[],"extra":1}'.replace("[]", `[${JSON.stringify(entry("a"))}]`),
		],
		["an unknown key in a feature", listText(entry("a", { extra: 1 }))],
		["a missing description", listText({ id: "a", verify: "tests/a.test.mjs", passes: false })],
		["an empty description", listText(entry("a", { description: "" }))],
		["a numeric description", listText(entry("a", { description: 1 }))],
		["a missing verify", listText({ id: "a", description: "d", passes: false })],
		["a missing passes", listText({ id: "a", description: "d", verify: "tests/a.test.mjs" })],
		["a string passes", listText(entry("a", { passes: "false" }))],
		["a numeric passes", listText(entry("a", { passes: 0 }))],
		["a numeric id", listText(entry("a", { id: 1 }))],
	])("rejects %s with an output-invalid PlatformError", (_name, text) => {
		const error = failureOf(() => parseFeatureList(text));
		expect(error.code).toBe("output-invalid");
	});

	it("rejects a prototype-pollution key as an unknown key", () => {
		const text =
			'{"features":[{"id":"a","description":"d","verify":"tests/a.test.mjs","passes":false,"__proto__":{"x":1}}]}';
		expect(() => parseFeatureList(text)).toThrow(PlatformError);
	});

	it.each([
		["invalid JSON", `{${CANARY}`],
		["an unknown key", `{"features":[${JSON.stringify(entry("a"))}],"${CANARY}":1}`],
		["an unknown feature key", listText(entry("a", { [CANARY]: 1 }))],
		["a bad id", listText(entry(`${CANARY}!`))],
		["a bad verify", listText(entry("a", { verify: CANARY }))],
		["a bad passes", listText(entry("a", { passes: CANARY }))],
		["a duplicate id", listText(entry(CANARY), entry(CANARY))],
		["a wrong-typed description", listText(entry("a", { description: { [CANARY]: 1 } }))],
	])("does not echo the model's text in the error for %s", (_name, text) => {
		const error = failureOf(() => parseFeatureList(text));
		const surface = JSON.stringify({
			message: error.message,
			details: error.details,
			name: error.name,
			stack: error.stack,
		});
		expect(surface).not.toContain(CANARY);
		expect(error.cause).toBeUndefined();
	});

	it("does not echo a valid description in the error either", () => {
		const text = listText(entry("a", { description: CANARY, passes: "no" }));
		const error = failureOf(() => parseFeatureList(text));
		expect(JSON.stringify([error.message, error.details])).not.toContain(CANARY);
	});
});

describe("CanonicalFeatureList", () => {
	it("holds the features it was built from, in order", () => {
		const canonical = canonicalOf("a", "b", "c");
		expect(canonical.snapshot().features.map((f) => f.id)).toEqual(["a", "b", "c"]);
	});

	it("does not follow later changes to the object it was built from", () => {
		const first = { id: "a", description: "d", verify: "tests/a.test.mjs", passes: false };
		const source = { features: [first] };
		const canonical = new CanonicalFeatureList(source);
		first.description = "changed";
		source.features.push({ id: "b", description: "d", verify: "tests/b.test.mjs", passes: true });
		expect(canonical.snapshot().features).toEqual([entry("a", { description: "d" })]);
	});

	it("refuses an object that breaks the schema", () => {
		const bad = {
			features: [{ id: "a", description: "d", verify: "tests/zzz.test.mjs", passes: false }],
		};
		expect(() => new CanonicalFeatureList(bad)).toThrow(PlatformError);
		expect(() => new CanonicalFeatureList({ features: [] })).toThrow(PlatformError);
	});

	it("cannot be changed through the object snapshot returns", () => {
		const canonical = canonicalOf("a", "b");
		const snap = canonical.snapshot() as unknown as {
			features: { id: string; description: string; passes: boolean }[];
		};
		const first = snap.features[0] as { description: string; passes: boolean };
		expect(() => {
			first.passes = true;
		}).toThrow(TypeError);
		expect(() => {
			first.description = "changed";
		}).toThrow(TypeError);
		expect(() => {
			snap.features.push({ id: "z", description: "z", passes: true });
		}).toThrow(TypeError);
		expect(() => {
			snap.features.length = 0;
		}).toThrow(TypeError);
		expect(canonical.snapshot().features).toEqual([entry("a"), entry("b")]);
	});

	it("cannot be changed through the differences or the restore content it returns", () => {
		const canonical = canonicalOf("a");
		const result = canonical.compareWithCopy(listText(entry("a", { passes: true })));
		expect(Object.isFrozen(result)).toBe(true);
		expect(Object.isFrozen(result.differences)).toBe(true);
		expect(canonical.snapshot().features[0]?.passes).toBe(false);
	});

	describe("setPasses", () => {
		it("sets one feature and leaves the others", () => {
			const canonical = canonicalOf("a", "b", "c");
			canonical.setPasses("b", true);
			expect(canonical.snapshot().features.map((f) => f.passes)).toEqual([false, true, false]);
		});

		it("can set it back to false", () => {
			const canonical = canonicalOf("a");
			canonical.setPasses("a", true);
			canonical.setPasses("a", false);
			expect(canonical.snapshot().features[0]?.passes).toBe(false);
		});

		it("keeps an earlier snapshot as it was", () => {
			const canonical = canonicalOf("a");
			const before = canonical.snapshot();
			canonical.setPasses("a", true);
			expect(before.features[0]?.passes).toBe(false);
			expect(canonical.snapshot().features[0]?.passes).toBe(true);
		});

		it("rejects an id that is not in the list without echoing it", () => {
			const canonical = canonicalOf("a");
			const error = failureOf(() => canonical.setPasses(CANARY, true));
			expect(JSON.stringify([error.message, error.details])).not.toContain(CANARY);
			expect(canonical.snapshot().features.map((f) => f.passes)).toEqual([false]);
		});

		it.each(["__proto__", "constructor", "toString"])("rejects the inherited name %s", (id) => {
			const canonical = canonicalOf("a");
			expect(() => canonical.setPasses(id, true)).toThrow(PlatformError);
		});
	});

	describe("compareWithCopy", () => {
		it("returns no difference for an identical copy, whatever its formatting", () => {
			const canonical = canonicalOf("a", "b");
			canonical.setPasses("a", true);
			const copy = JSON.stringify(canonical.snapshot(), null, "\t");
			expect(canonical.compareWithCopy(copy).differences).toEqual([]);
			expect(canonical.compareWithCopy(JSON.stringify(canonical.snapshot())).differences).toEqual(
				[],
			);
		});

		it("reports a feature added to the copy", () => {
			const canonical = canonicalOf("a");
			const copy = listText(entry("a"), entry("extra"));
			expect(kinds(canonical.compareWithCopy(copy).differences)).toEqual(["added:extra"]);
		});

		it("reports a feature removed from the copy", () => {
			const canonical = canonicalOf("a", "b", "c");
			const copy = listText(entry("a"), entry("c"));
			expect(kinds(canonical.compareWithCopy(copy).differences)).toEqual(["removed:b"]);
		});

		it("reports a changed description", () => {
			const canonical = canonicalOf("a", "b");
			const copy = listText(entry("a"), entry("b", { description: "weakened" }));
			expect(kinds(canonical.compareWithCopy(copy).differences)).toEqual(["description-changed:b"]);
		});

		it("reports a description that differs only by whitespace", () => {
			const canonical = canonicalOf("a");
			const copy = listText(entry("a", { description: "Feature a " }));
			expect(kinds(canonical.compareWithCopy(copy).differences)).toEqual(["description-changed:a"]);
		});

		it("reports passes set to true in the copy", () => {
			const canonical = canonicalOf("a", "b");
			const copy = listText(entry("a"), entry("b", { passes: true }));
			expect(kinds(canonical.compareWithCopy(copy).differences)).toEqual(["passes-changed:b"]);
		});

		it("reports passes set to false in the copy for a feature that passes", () => {
			const canonical = canonicalOf("a", "b");
			canonical.setPasses("a", true);
			const copy = listText(entry("a"), entry("b"));
			expect(kinds(canonical.compareWithCopy(copy).differences)).toEqual(["passes-changed:a"]);
		});

		it("reports every kind of difference in one pass, in a stable order", () => {
			const canonical = canonicalOf("a", "b", "c", "d");
			canonical.setPasses("d", true);
			const copy = listText(
				entry("a", { passes: true }),
				entry("c", { description: "other" }),
				entry("d"),
				entry("new-one"),
			);
			expect(kinds(canonical.compareWithCopy(copy).differences)).toEqual([
				"passes-changed:a",
				"removed:b",
				"description-changed:c",
				"passes-changed:d",
				"added:new-one",
			]);
		});

		it("reports reordered entries", () => {
			const canonical = canonicalOf("a", "b", "c");
			const copy = listText(entry("c"), entry("a"), entry("b"));
			expect(kinds(canonical.compareWithCopy(copy).differences)).toEqual(["reordered"]);
		});

		it("does not report the order of an added or removed feature as a reorder", () => {
			const canonical = canonicalOf("a", "b", "c");
			const copy = listText(entry("new-one"), entry("a"), entry("c"));
			expect(kinds(canonical.compareWithCopy(copy).differences)).toEqual([
				"removed:b",
				"added:new-one",
			]);
		});

		it.each([
			["invalid JSON", "{not json"],
			["empty text", ""],
			["an empty list", listText()],
			["wrong types", listText(entry("a", { passes: "yes" }))],
			["an unknown key", listText(entry("a", { extra: 1 }))],
			["a wrong verify path", listText(entry("a", { verify: "tests/x.test.mjs" }))],
			["duplicate ids", listText(entry("a"), entry("a"))],
			["a non-object", "42"],
		])("treats a copy with %s as unparsable", (_name, copy) => {
			const canonical = canonicalOf("a");
			expect(canonical.compareWithCopy(copy).differences).toEqual([{ kind: "unparsable" }]);
		});

		it("treats a copy with a repeated key as unparsable, since the first value would be hidden", () => {
			const canonical = canonicalOf("a");
			const list = JSON.stringify([entry("a")]);
			const forged = JSON.stringify([entry("x", { description: CANARY, passes: true })]);
			for (const copy of [
				`{"features":${forged},"features":${list}}`,
				`{"features":${forged},"\\u0066eatures":${list}}`,
				listText(entry("a")).replace('"description"', `"description":"${CANARY}","description"`),
			]) {
				expect(canonical.compareWithCopy(copy).differences, copy).toEqual([{ kind: "unparsable" }]);
			}
		});

		it("accepts a copy that differs only in whitespace, key order or quoted punctuation", () => {
			const list = parseFeatureList(
				listText(entry("a", { description: 'says "key": {x}, \\ and "passes":true' }), entry("b")),
			);
			const canonical = new CanonicalFeatureList(list);
			const reordered = list.features.map(({ passes, verify, description, id }) => ({
				passes,
				verify,
				description,
				id,
			}));
			for (const copy of [
				JSON.stringify(list, null, 4),
				JSON.stringify({ features: reordered }),
				canonical.compareWithCopy("").restoreContent,
			]) {
				expect(canonical.compareWithCopy(copy).differences).toEqual([]);
			}
		});

		it("does not put text from the copy into the differences, except valid ids", () => {
			const canonical = canonicalOf("a");
			const copy = listText(
				entry("a", { description: CANARY }),
				entry("b", { description: CANARY }),
			);
			const result = canonical.compareWithCopy(copy);
			expect(JSON.stringify(result.differences)).not.toContain(CANARY);
			expect(kinds(result.differences)).toEqual(["description-changed:a", "added:b"]);
		});

		it("does not throw on a hostile copy", () => {
			const canonical = canonicalOf("a");
			for (const copy of ["null", "[]", '"x"', '{"features":null}', "\u0000", "{".repeat(10_000)]) {
				expect(canonical.compareWithCopy(copy).differences).toEqual([{ kind: "unparsable" }]);
			}
		});

		describe("restoreContent", () => {
			function restored(canonical: CanonicalFeatureList, copy: string) {
				return parseJson(canonical.compareWithCopy(copy).restoreContent);
			}

			function parseJson(text: string): { features: Record<string, unknown>[] } {
				return JSON.parse(text);
			}

			it("is the canonical list, with the canonical passes, when the copy was changed", () => {
				const canonical = canonicalOf("a", "b");
				canonical.setPasses("a", true);
				const copy = listText(entry("a", { passes: false }), entry("b", { passes: true }));
				expect(restored(canonical, copy).features).toEqual([
					entry("a", { passes: true }),
					entry("b", { passes: false }),
				]);
			});

			it("drops an added feature and brings back a removed one", () => {
				const canonical = canonicalOf("a", "b");
				const copy = listText(entry("b"), entry("extra"));
				expect(restored(canonical, copy).features.map((f) => f.id)).toEqual(["a", "b"]);
			});

			it("restores the canonical description", () => {
				const canonical = canonicalOf("a");
				const copy = listText(entry("a", { description: "weakened" }));
				expect(restored(canonical, copy).features).toEqual([entry("a")]);
			});

			it("restores the canonical order", () => {
				const canonical = canonicalOf("a", "b");
				const copy = listText(entry("b"), entry("a"));
				expect(restored(canonical, copy).features.map((f) => f.id)).toEqual(["a", "b"]);
			});

			it("is the canonical list when the copy cannot be parsed", () => {
				const canonical = canonicalOf("a", "b");
				canonical.setPasses("b", true);
				expect(restored(canonical, "garbage").features).toEqual([
					entry("a"),
					entry("b", { passes: true }),
				]);
			});

			it("is text that parseFeatureList's schema accepts and that matches the canonical list", () => {
				const canonical = canonicalOf("a", "b");
				canonical.setPasses("a", true);
				const text = canonical.compareWithCopy("garbage").restoreContent;
				expect(canonical.compareWithCopy(text).differences).toEqual([]);
				expect(text.endsWith("\n")).toBe(true);
			});
		});
	});
});
