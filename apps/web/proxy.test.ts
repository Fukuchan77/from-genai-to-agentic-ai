import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROXY_REJECTION_MESSAGES, parseStreamErrorText } from "@/lib/server/errors";
import { config, proxy } from "./proxy";

function call(method: string, headers: Record<string, string>) {
	return proxy(new NextRequest("http://localhost:3000/api/rag/query", { method, headers }));
}

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("proxy", () => {
	it("only matches /api/*", () => {
		expect(config.matcher).toBe("/api/:path*");
	});

	it("passes a same-origin request on", async () => {
		const response = call("POST", {
			host: "localhost:3000",
			origin: "http://localhost:3000",
			"sec-fetch-site": "same-origin",
		});
		expect(response.status).toBe(200);
		expect(response.headers.get("x-middleware-next")).toBe("1");
	});

	it("answers 421 with a fixed JSON error for a foreign Host", async () => {
		const response = call("GET", { host: "rebind.example:3000" });
		expect(response.status).toBe(421);
		expect(await response.json()).toEqual({
			error: {
				code: "host-not-allowed",
				message: PROXY_REJECTION_MESSAGES["host-not-allowed"],
			},
		});
	});

	it("answers 403 for a cross-site POST", async () => {
		const response = call("POST", {
			host: "localhost:3000",
			origin: "https://evil.example",
			"sec-fetch-site": "cross-site",
		});
		expect(response.status).toBe(403);
		expect((await response.json()).error.code).toBe("cross-site-request");
	});

	it.each([
		["GET", { host: "rebind.example:3000" }, "host-not-allowed"],
		["POST", { host: "localhost:3000", "sec-fetch-site": "cross-site" }, "cross-site-request"],
	] as const)("returns a code the UI keeps: %s -> %s", async (method, headers, code) => {
		const { error } = await call(method, { ...headers }).json();

		expect(parseStreamErrorText(JSON.stringify(error))).toEqual({
			code,
			message: PROXY_REJECTION_MESSAGES[code],
		});
	});

	it("honours ALLOWED_HOSTS", () => {
		vi.stubEnv("ALLOWED_HOSTS", "lab.local");
		expect(call("GET", { host: "lab.local:3000" }).status).toBe(200);
		expect(call("GET", { host: "other.local:3000" }).status).toBe(421);
	});
});
