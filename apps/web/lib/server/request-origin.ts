// Request-origin checks for `/api/*` (security review 2026-12-10, findings #1 / #2 / #4). The app has
// no authentication, so the only thing that keeps a hostile web page or a DNS-rebinding name from
// driving it is where the request says it comes from. Pure functions, so they are unit-testable;
// `apps/web/proxy.ts` is the thin Next.js adapter. No `server-only` import: the proxy runs them.

/** Host names the dev / production server is reached by on the learner's own machine. */
const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type OriginRejection = "host-not-allowed" | "cross-site-request";

export type OriginVerdict =
	| { readonly ok: true }
	| { readonly ok: false; readonly reason: OriginRejection };

// `host` or `host:port`: a DNS-style name, an IPv4 literal or a bracketed IPv6 literal, then an
// optional numeric port. Anything else (a second colon, text after `]`, a non-numeric port) is not
// an authority and is never allowed.
const AUTHORITY = /^(\[[0-9a-f:.]+\]|[a-z0-9]+(?:[a-z0-9.-]*[a-z0-9])?)(?::(\d{1,5}))?$/u;

interface Authority {
	readonly hostname: string;
	readonly port: string | undefined;
}

function parseAuthority(value: string): Authority | undefined {
	const match = AUTHORITY.exec(value.trim().toLowerCase());
	if (!match) return undefined;
	const [, hostname, port] = match;
	return { hostname: hostname as string, port };
}

/** `host:port` -> lower-cased host name without the port, or undefined for a malformed authority. */
export function hostnameOf(hostHeader: string): string | undefined {
	return parseAuthority(hostHeader)?.hostname;
}

/**
 * Parses `ALLOWED_HOSTS` (comma-separated `host` or `host:port`) into lower-cased entries. A
 * malformed entry is dropped, so a typo can only narrow the allow-list, never widen it.
 */
export function parseAllowedHosts(value: string | undefined): readonly string[] {
	if (!value) return [];
	return value
		.split(",")
		.map((entry) => entry.trim().toLowerCase())
		.filter((entry) => parseAuthority(entry) !== undefined);
}

/** Loopback names on any port, plus the operator's explicit `ALLOWED_HOSTS` opt-ins. */
export function isAllowedHost(hostHeader: string | null, extraHosts: readonly string[]): boolean {
	if (!hostHeader) return false;
	const authority = parseAuthority(hostHeader);
	if (!authority) return false;
	if (LOOPBACK_HOSTNAMES.has(authority.hostname)) return true;
	const host = hostHeader.trim().toLowerCase();
	return extraHosts.some(
		(entry) =>
			entry === host || (parseAuthority(entry)?.port === undefined && entry === authority.hostname),
	);
}

const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Decides whether a request to `/api/*` may proceed.
 *
 * 1. `Host` must be a well-formed loopback name or an `ALLOWED_HOSTS` entry, else 421 (stops DNS rebinding:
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
		return { ok: false, reason: "host-not-allowed" };
	}
	if (SAFE_METHODS.has(request.method.toUpperCase())) return { ok: true };

	const site = request.headers.get("sec-fetch-site");
	if (site !== null && site !== "same-origin" && site !== "none") {
		return { ok: false, reason: "cross-site-request" };
	}
	const origin = request.headers.get("origin");
	if (origin !== null) {
		let originHost: string;
		try {
			originHost = new URL(origin).host.toLowerCase();
		} catch {
			return { ok: false, reason: "cross-site-request" };
		}
		if (originHost !== (host as string).trim().toLowerCase()) {
			return { ok: false, reason: "cross-site-request" };
		}
	}
	return { ok: true };
}
