import { describe, expect, it } from "vitest";
import { riskFromAnnotations } from "./risk";

describe("riskFromAnnotations (annotations are hints from outside the trust boundary)", () => {
	it("treats a tool without annotations as destructive", () => {
		expect(riskFromAnnotations(undefined)).toBe("destructive");
		expect(riskFromAnnotations(null)).toBe("destructive");
		expect(riskFromAnnotations({})).toBe("destructive");
	});

	it("is read-only only when readOnlyHint is exactly true", () => {
		expect(riskFromAnnotations({ readOnlyHint: true })).toBe("read-only");
		expect(riskFromAnnotations({ readOnlyHint: true, title: "x", idempotentHint: true })).toBe(
			"read-only",
		);
	});

	it("decides by destructiveHint alone when readOnlyHint is absent", () => {
		expect(riskFromAnnotations({ destructiveHint: true })).toBe("destructive");
		expect(riskFromAnnotations({ destructiveHint: false })).toBe("write");
	});

	it("defaults a missing destructiveHint to destructive, as the MCP default is true", () => {
		expect(riskFromAnnotations({ readOnlyHint: false })).toBe("destructive");
		expect(riskFromAnnotations({ readOnlyHint: false, title: "x" })).toBe("destructive");
	});

	it("maps an explicit non-destructive write to write", () => {
		expect(riskFromAnnotations({ readOnlyHint: false, destructiveHint: false })).toBe("write");
		expect(riskFromAnnotations({ destructiveHint: false, idempotentHint: true })).toBe("write");
	});

	it("maps the file server's writeFile annotations to write", () => {
		expect(riskFromAnnotations({ readOnlyHint: false, destructiveHint: false })).toBe("write");
	});

	it("keeps readOnlyHint true with destructiveHint false read-only", () => {
		expect(riskFromAnnotations({ readOnlyHint: true, destructiveHint: false })).toBe("read-only");
	});

	it("maps readOnlyHint false with destructiveHint true to destructive", () => {
		expect(riskFromAnnotations({ readOnlyHint: false, destructiveHint: true })).toBe("destructive");
	});

	it("does not trust a tool that claims both read-only and destructive", () => {
		expect(riskFromAnnotations({ readOnlyHint: true, destructiveHint: true })).toBe("destructive");
	});

	it.each([
		["a string", { readOnlyHint: "true" }],
		["a number", { readOnlyHint: 1 }],
		["an object", { readOnlyHint: {} }],
		["null", { readOnlyHint: null }],
		["a string next to destructiveHint false", { readOnlyHint: "true", destructiveHint: false }],
	])("treats readOnlyHint given as %s as destructive", (_label, annotations) => {
		expect(riskFromAnnotations(annotations)).toBe("destructive");
	});

	it.each([
		["a string", { readOnlyHint: false, destructiveHint: "false" }],
		["a number", { readOnlyHint: false, destructiveHint: 0 }],
		["null", { destructiveHint: null }],
		["an object", { readOnlyHint: true, destructiveHint: {} }],
	])("treats destructiveHint given as %s as destructive", (_label, annotations) => {
		expect(riskFromAnnotations(annotations)).toBe("destructive");
	});

	it.each([
		["a string", "readOnlyHint"],
		["an array", [{ readOnlyHint: true }]],
		["a number", 7],
		["true", true],
	])("treats annotations given as %s as destructive", (_label, annotations) => {
		expect(riskFromAnnotations(annotations)).toBe("destructive");
	});

	it("never reads an inherited readOnlyHint", () => {
		const inherited = Object.create({ readOnlyHint: true }) as unknown;
		expect(riskFromAnnotations(inherited)).toBe("destructive");
	});

	it("never reads an inherited destructiveHint", () => {
		const inherited = Object.create({ destructiveHint: false }) as unknown;
		expect(riskFromAnnotations(inherited)).toBe("destructive");
	});
});
