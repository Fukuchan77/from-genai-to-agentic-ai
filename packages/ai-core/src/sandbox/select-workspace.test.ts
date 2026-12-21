import { describe, expect, it } from "vitest";
import { selectWorkspaceSandbox } from "./select-workspace";

describe("selectWorkspaceSandbox", () => {
	it("enables the container when Docker answers and the image exists", () => {
		expect(selectWorkspaceSandbox({ reachable: true, imagePresent: true })).toEqual({
			kind: "docker",
		});
	});

	it("asks for the image build when Docker answers but the image is missing", () => {
		const result = selectWorkspaceSandbox({ reachable: true, imagePresent: false });
		expect(result.kind).toBe("disabled");
		if (result.kind !== "disabled") return;
		expect(result.reason).not.toBe("");
		expect(result.guidance).toContain("mise run harness:build");
	});

	it("asks to start Docker when the Engine cannot be reached", () => {
		const result = selectWorkspaceSandbox({ reachable: false, imagePresent: false });
		expect(result.kind).toBe("disabled");
		if (result.kind !== "disabled") return;
		expect(result.reason).not.toBe("");
		expect(result.guidance).toContain("Docker を起動");
		expect(result.guidance).not.toContain("harness:build");
	});

	it("stays disabled when an image is reported but the Engine is not reachable", () => {
		const result = selectWorkspaceSandbox({ reachable: false, imagePresent: true });
		expect(result.kind).toBe("disabled");
		if (result.kind !== "disabled") return;
		expect(result.guidance).toContain("Docker を起動");
	});

	it("says that an E2B key cannot stand in for the container", () => {
		for (const probe of [
			{ reachable: false, imagePresent: false },
			{ reachable: true, imagePresent: false },
		]) {
			const result = selectWorkspaceSandbox(probe);
			if (result.kind !== "disabled") throw new Error("expected disabled");
			expect(result.reason).toContain("E2B");
		}
	});

	it("is a pure function of the probe", () => {
		const probe = { reachable: true, imagePresent: false };
		expect(selectWorkspaceSandbox(probe)).toEqual(selectWorkspaceSandbox(probe));
		expect(probe).toEqual({ reachable: true, imagePresent: false });
	});
});
