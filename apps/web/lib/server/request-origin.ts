// Request-origin checks for `/api/*` (security review 2026-12-10, findings #1 / #2 / #4). The app has
// no authentication, so the only thing that keeps a hostile web page or a DNS-rebinding name from
// driving it is where the request says it comes from. Pure functions, so they are unit-testable;
// `apps/web/proxy.ts` is the thin Next.js adapter. No `server-only` import: the proxy runs them.

/** Host names the dev / production server is reached by on the learner's own machine. */
const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type OriginVerdict =
	| { readonly ok: true }
	| { readonly ok: false; readonly status: 403 | 421; readonly reason: string };

/** `host:port` -> lower-cased host name without the port; IPv6 literals keep their brackets. */
export function hostnameOf(hostHeader: string): string {
	const host = hostHeader.trim().toLowerCase();
	if (host.startsWith("[")) {
		const end = host.indexOf("]");
		return end === -1 ? host : host.slice(0, end + 1);
	}
	const colon = host.indexOf(":");
	return colon === -1 ? host : host.slice(0, colon);
}

/** Parses `ALLOWED_HOSTS` (comma-separated `host` or `host:port`) into lower-cased entries. */
export function parseAllowedHosts(value: string | undefined): readonly string[] {
	if (!value) return [];
	return value
		.split(",")
		.map((entry) => entry.trim().toLowerCase())
		.filter((entry) => entry !== "");
}

/** Loopback names on any port, plus the operator's explicit `ALLOWED_HOSTS` opt-ins. */
export function isAllowedHost(hostHeader: string | null, extraHosts: readonly string[]): boolean {
	if (!hostHeader) return false;
	const host = hostHeader.trim().toLowerCase();
	if (LOOPBACK_HOSTNAMES.has(hostnameOf(host))) return true;
	return extraHosts.some(
		(entry) => entry === host || (!entry.includes(":") && entry === hostnameOf(host)),
	);
}

const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Decides whether a request to `/api/*` may proceed.
 *
 * 1. `Host` must be a loopback name or an `ALLOWED_HOSTS` entry, else 421 (stops DNS rebinding:
 *    the attacker's name arrives as `Host: evil.example`, however it resolves).
 * 2. A state-changing method (anything but GET / HEAD / OPTIONS) must not be cross-site: if the
 *    browser sent `Sec-Fetch-Site`, it must be `same-origin` or `none`; if it sent `Origin`, its host
 *    must equal `Host`. Both are forbidden headers a page cannot forge. A request with neither
 *    (curl, the Playwright API client, server-to-server) is not a browser acting for a hostile page
 *    and passes; `guardRequest` still requires a JSON content type.
 */
export function checkRequestOrigin(
	request: Pick<Request, "method" | "headers">,
	extraHosts: readonly string[] = [],
): OriginVerdict {
	const host = request.headers.get("host");
	if (!isAllowedHost(host, extraHosts)) {
		return { ok: false, status: 421, reason: "host-not-allowed" };
	}
	if (SAFE_METHODS.has(request.method.toUpperCase())) return { ok: true };

	const site = request.headers.get("sec-fetch-site");
	if (site !== null && site !== "same-origin" && site !== "none") {
		return { ok: false, status: 403, reason: "cross-site-request" };
	}
	const origin = request.headers.get("origin");
	if (origin !== null) {
		let originHost: string;
		try {
			originHost = new URL(origin).host.toLowerCase();
		} catch {
			return { ok: false, status: 403, reason: "origin-mismatch" };
		}
		if (originHost !== (host as string).trim().toLowerCase()) {
			return { ok: false, status: 403, reason: "origin-mismatch" };
		}
	}
	return { ok: true };
}
