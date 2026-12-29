import { describe, expect, it } from "vitest";
import { countJsonKeys } from "./json-keys";

describe("countJsonKeys", () => {
	it.each([
		["no object", '["a", "b"]', 0],
		["an empty object", "{}", 0],
		["keys and string values", '{"a":"x","b":"y"}', 2],
		["a repeated key, once per occurrence", '{"a":1,"a":2}', 2],
		["nested objects", '{"a":[{"b":{"c":null}}]}', 3],
		["every kind of JSON whitespace before the colon", '{"a" \t\r\n:1}', 1],
		["an escaped quote inside a key", '{"a\\":b":1}', 1],
		["an escaped backslash at the end of a string", '{"a\\\\":"\\\\","b":1}', 2],
		["a value that looks like an entry", '{"a":"\\"b\\":1"}', 1],
		["a value with an escaped quote before a colon", '{"a":"\\":"}', 1],
		["a key that repeats through a unicode escape", '{"a":1,"\\u0061":2}', 2],
	])("counts %s", (_name, text, expected) => {
		expect(() => JSON.parse(text)).not.toThrow();
		expect(countJsonKeys(text)).toBe(expected);
	});

	it("stops at the end of text whose last string is not closed", () => {
		expect(countJsonKeys('{"a":1,"b')).toBe(1);
		expect(countJsonKeys('{"a":1,"b\\')).toBe(1);
	});

	it("takes time in proportion to the length, even for a string that never ends", () => {
		/** CPU time in ms, the better of two runs. */
		const cpuMs = (repeats: number) => {
			const text = `"${'\\"\\a'.repeat(repeats)}`;
			const runs = [0, 1].map(() => {
				const started = process.cpuUsage();
				countJsonKeys(text);
				const { user, system } = process.cpuUsage(started);
				return (user + system) / 1000;
			});
			return Math.min(...runs);
		};
		const base = cpuMs(10_000);
		// Four times the input: about 4 times the work in one pass, 16 times when it is quadratic.
		// The floor keeps timer noise on a few milliseconds from deciding.
		expect(cpuMs(40_000)).toBeLessThan(Math.max(base * 9, 100));
	});
});
