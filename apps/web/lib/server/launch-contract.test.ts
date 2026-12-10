import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Spec 001 Req 3.12(d): the app has no authentication, so every way of starting it listens on
// 127.0.0.1 except the explicit `dev:lan` opt-in. Removing `-H 127.0.0.1` from a script or from the
// E2E server command fails here instead of silently exposing the API to the LAN (security review
// 2026-12-10 #3; the Playwright server was the one the first fix missed).

const WEB_ROOT = join(import.meta.dirname, "..", "..");
const scripts = (
	JSON.parse(readFileSync(join(WEB_ROOT, "package.json"), "utf8")) as {
		scripts: Record<string, string>;
	}
).scripts;
const playwrightConfig = readFileSync(join(WEB_ROOT, "playwright.config.ts"), "utf8");

describe("launch contract (Req 3.12(d))", () => {
	it.each(["dev", "start"])("pins `%s` to 127.0.0.1", (name) => {
		expect(scripts[name]).toMatch(/(?:^|\s)-H 127\.0\.0\.1(?:\s|$)/u);
	});

	it("exposes all interfaces only through dev:lan", () => {
		expect(scripts["dev:lan"]).toMatch(/(?:^|\s)-H 0\.0\.0\.0(?:\s|$)/u);
		for (const [name, command] of Object.entries(scripts)) {
			if (name === "dev:lan") continue;
			expect(command, name).not.toMatch(/0\.0\.0\.0|-H\s+::/u);
		}
	});

	it("starts the E2E server on 127.0.0.1", () => {
		const start = /command:\s*`[^`]*next start[^`]*`/u.exec(playwrightConfig)?.[0] ?? "";

		expect(start).toMatch(/(?:^|\s)-H 127\.0\.0\.1(?:\s|$)/u);
	});

	it("drives the E2E server by the same loopback address", () => {
		expect(playwrightConfig).not.toMatch(/localhost/u);
	});
});
