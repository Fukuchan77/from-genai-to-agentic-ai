import { describe, expect, it } from "vitest";
import * as sandbox from "./index";

describe("sandbox public API", () => {
	it("exposes the long-lived workspace provider, its fake and the availability check", () => {
		expect(typeof sandbox.createDockerWorkspaceProvider).toBe("function");
		expect(typeof sandbox.createFakeWorkspaceSandbox).toBe("function");
		expect(typeof sandbox.selectWorkspaceSandbox).toBe("function");
	});

	it("still exposes the analysis sandbox API", () => {
		expect(typeof sandbox.selectSandboxProvider).toBe("function");
		expect(typeof sandbox.createDockerProvider).toBe("function");
		expect(typeof sandbox.createSandboxRegistry).toBe("function");
	});

	it("exposes the fake workspace root and the container workspace root as the same path", () => {
		expect(sandbox.FAKE_WORKSPACE_ROOT).toBe("/work");
		expect(sandbox.WORKSPACE_ROOT).toBe(sandbox.FAKE_WORKSPACE_ROOT);
	});
});
