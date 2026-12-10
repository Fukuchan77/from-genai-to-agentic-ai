import { describe, expect, it } from "vitest";
import { checkRequestOrigin, hostnameOf, isAllowedHost, parseAllowedHosts } from "./request-origin";

function req(method: string, headers: Record<string, string>) {
	return { method, headers: new Headers(headers) };
}

describe("hostnameOf", () => {
	it.each([
		["localhost:3000", "localhost"],
		["LOCALHOST", "localhost"],
		["127.0.0.1:3100", "127.0.0.1"],
		["[::1]:3000", "[::1]"],
		["[::1]", "[::1]"],
		["[::1]evil.example", undefined],
		["localhost:not-a-port", undefined],
		["localhost:", undefined],
		["127.0.0.1:3000:extra", undefined],
		["", undefined],
	])("%s -> %s", (input, expected) => {
		expect(hostnameOf(input)).toBe(expected);
	});
});

describe("isAllowedHost", () => {
	it.each(["localhost:3000", "127.0.0.1:3100", "[::1]:3000", "localhost"])(
		"allows loopback %s",
		(host) => {
			expect(isAllowedHost(host, [])).toBe(true);
		},
	);

	it.each([
		null,
		"",
		"evil.example",
		"evil.example:3000",
		"localhost.evil.example:3000",
		"127.0.0.1.evil.example",
		"192.168.1.20:3000",
		"0.0.0.0:3000",
		"[::1]evil.example",
		"localhost:not-a-port",
		"localhost:",
		"127.0.0.1:3000:extra",
		"localhost:3000/path",
		"user@localhost:3000",
	])("rejects %s", (host) => {
		expect(isAllowedHost(host, [])).toBe(false);
	});

	it("allows an ALLOWED_HOSTS entry, with or without a port, and nothing near it", () => {
		const extra = parseAllowedHosts(" Lab.local , 192.168.1.20:3000 ,");
		expect(extra).toEqual(["lab.local", "192.168.1.20:3000"]);
		expect(isAllowedHost("lab.local:3000", extra)).toBe(true);
		expect(isAllowedHost("192.168.1.20:3000", extra)).toBe(true);
		expect(isAllowedHost("192.168.1.20:4000", extra)).toBe(false);
		expect(isAllowedHost("evil.lab.local", extra)).toBe(false);
	});

	it("drops a malformed ALLOWED_HOSTS entry instead of widening the list", () => {
		expect(parseAllowedHosts("lab.local:, *.example, a:b:c, ok.local:8080, [::1]x")).toEqual([
			"ok.local:8080",
		]);
	});
});

describe("checkRequestOrigin", () => {
	const host = "localhost:3000";

	it("answers 421 for a rebinding Host, even for GET", () => {
		expect(checkRequestOrigin(req("GET", { host: "evil.example:3000" }))).toEqual({
			ok: false,
			reason: "host-not-allowed",
		});
		expect(checkRequestOrigin(req("POST", {}))).toMatchObject({
			ok: false,
			reason: "host-not-allowed",
		});
	});

	it("lets a same-origin browser POST through", () => {
		expect(
			checkRequestOrigin(
				req("POST", { host, origin: "http://localhost:3000", "sec-fetch-site": "same-origin" }),
			).ok,
		).toBe(true);
	});

	it("lets a non-browser POST (no Origin, no Sec-Fetch-Site) through", () => {
		expect(checkRequestOrigin(req("POST", { host })).ok).toBe(true);
	});

	it("lets a typed-in-URL navigation context (Sec-Fetch-Site: none) through", () => {
		expect(checkRequestOrigin(req("POST", { host, "sec-fetch-site": "none" })).ok).toBe(true);
	});

	it.each(["cross-site", "same-site"])("rejects a POST with Sec-Fetch-Site: %s", (site) => {
		expect(checkRequestOrigin(req("POST", { host, "sec-fetch-site": site }))).toEqual({
			ok: false,
			reason: "cross-site-request",
		});
	});

	it.each(["https://evil.example", "http://localhost:4000", "null", "not a url"])(
		"rejects a POST whose Origin is %s",
		(origin) => {
			expect(checkRequestOrigin(req("POST", { host, origin }))).toMatchObject({
				ok: false,
				reason: "cross-site-request",
			});
		},
	);

	it.each(["PUT", "PATCH", "DELETE"])("applies the cross-site rule to %s", (method) => {
		expect(checkRequestOrigin(req(method, { host, "sec-fetch-site": "cross-site" })).ok).toBe(
			false,
		);
	});

	it("does not apply the cross-site rule to GET / HEAD (reads are protected by Host + CORS)", () => {
		for (const method of ["GET", "HEAD"]) {
			expect(checkRequestOrigin(req(method, { host, "sec-fetch-site": "cross-site" })).ok).toBe(
				true,
			);
		}
	});

	it("accepts an Origin that matches an ALLOWED_HOSTS Host", () => {
		const extra = ["lab.local:3000"];
		expect(
			checkRequestOrigin(
				req("POST", { host: "lab.local:3000", origin: "http://lab.local:3000" }),
				extra,
			).ok,
		).toBe(true);
	});
});
