// Stage 8: the cross-site request check for `/api/chat`. It runs before the rate limit, so a request
// from another site neither reaches the model nor uses up the shared rate-limit bucket.
// Only erasable syntax, `import type` for types, and `.ts` extensions in relative imports, as in basics.ts.
// No environment variables, network calls, or filesystem access belong here.
import "server-only";

export type SameOriginCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: 403; readonly error: "cross-origin" }
  | { readonly ok: false; readonly status: 415; readonly error: "unsupported-media-type" };

/** `Sec-Fetch-Site` values that a page on this server, or the user typing the URL, sends. */
const ALLOWED_FETCH_SITES = new Set(["same-origin", "none"]);

/**
 * Accepts a request only when it is a same-origin JSON POST, judged from what a browser sends:
 * 1. `Sec-Fetch-Site`, when present, is `same-origin` or `none` (ADR 8-7);
 * 2. `Origin`, when present, equals the origin of the request URL (`"null"` never does);
 * 3. `Content-Type` is `application/json`. A plain HTML form cannot send it, and a page on another
 *    site cannot send it without a CORS preflight, which this server never answers.
 *
 * A client that is not a browser, such as curl or a test, sends neither of the first two headers and is
 * judged by the third alone. Header values are compared, never echoed or logged.
 */
export function checkSameOriginJson(request: Request): SameOriginCheck {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null && !ALLOWED_FETCH_SITES.has(fetchSite)) {
    return { ok: false, status: 403, error: "cross-origin" };
  }
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== new URL(request.url).origin) {
    return { ok: false, status: 403, error: "cross-origin" };
  }
  const mediaType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") {
    return { ok: false, status: 415, error: "unsupported-media-type" };
  }
  return { ok: true };
}
