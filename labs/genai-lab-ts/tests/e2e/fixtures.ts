import { test as base, expect } from "@playwright/test";

/**
 * E2E tests import `test` and `expect` from this file, never from @playwright/test directly
 * (enforced by Biome's noRestrictedImports, ADR 1-5).
 *
 * The auto fixture `networkGuard` routes every request of the browser context. A request to any
 * origin other than `baseURL` is aborted and recorded, and the test fails in teardown. A test that
 * mocks a request with `page.route` is served before this context-level route, so mocked traffic
 * never reaches the guard. Without a `baseURL` there is no allowed origin and everything is blocked.
 * `data:` and `blob:` URLs are not network requests and are left alone.
 *
 * The app's own `/api/chat` is guarded the same way (ADR 3-11): a request
 * to the allowed origin whose path starts with `/api/chat` and that reaches this route was not
 * answered by a `page.route` mock, so it would hit the real chat route and a real model. It is
 * aborted and recorded like an external request, and the test fails in teardown. Other paths of the
 * allowed origin pass.
 *
 * `Page` is re-exported because helper files under tests/e2e/ may not import `@playwright/test`.
 */

export type { Page } from "@playwright/test";

/** The chat route of the app. A same-origin request to this path or below must always be mocked. */
const CHAT_PATH_PREFIX = "/api/chat";

export interface ExternalRequestViolation {
  readonly method: string;
  readonly url: string;
}

interface GuardFixtures {
  /** The recorded violations. The guard owns the array; tests only read it. */
  blockedRequests: readonly ExternalRequestViolation[];
  networkGuard: ExternalRequestViolation[];
}

interface GuardOptions {
  /** `false` only for the self-check that asserts on `blockedRequests` itself. */
  failOnBlockedRequest: boolean;
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

function isChatPath(url: string): boolean {
  try {
    return new URL(url).pathname.startsWith(CHAT_PATH_PREFIX);
  } catch {
    return false;
  }
}

export const test = base.extend<GuardFixtures & GuardOptions>({
  failOnBlockedRequest: [true, { option: true }],

  networkGuard: [
    async ({ context, baseURL, failOnBlockedRequest }, provide) => {
      const violations: ExternalRequestViolation[] = [];
      const allowedOrigin = baseURL === undefined ? undefined : originOf(baseURL);

      await context.route("**/*", async (route) => {
        const request = route.request();
        const url = request.url();
        if (url.startsWith("data:") || url.startsWith("blob:")) {
          await route.fallback();
          return;
        }
        if (allowedOrigin !== undefined && originOf(url) === allowedOrigin && !isChatPath(url)) {
          await route.fallback();
          return;
        }
        violations.push({ method: request.method(), url });
        await route.abort("blockedbyclient");
      });

      await provide(violations);

      if (failOnBlockedRequest && violations.length > 0) {
        // A violation on the allowed origin can only be an unmocked chat request (see above).
        const isAppOrigin = (v: ExternalRequestViolation) =>
          allowedOrigin !== undefined && originOf(v.url) === allowedOrigin;
        const chat = violations.filter(isAppOrigin);
        const external = violations.filter((v) => !isAppOrigin(v));
        // Origins and the fixed chat path only: a URL's path and query can carry tokens or personal
        // data, and a request body can carry a prompt.
        const problems: string[] = [];
        if (external.length > 0) {
          const origins = [...new Set(external.map((v) => originOf(v.url) ?? "unparseable-url"))];
          problems.push(
            `the test requested ${external.length} external origin(s) without a mock: ${origins.join(", ")}.`,
          );
        }
        if (chat.length > 0) {
          problems.push(
            `the test requested ${CHAT_PATH_PREFIX} ${chat.length} time(s) on the app origin without a mock.`,
          );
        }
        throw new Error(`${problems.join(" ")} Mock the request with page.route instead.`);
      }
    },
    { auto: true },
  ],

  blockedRequests: async ({ networkGuard }, provide) => {
    await provide(networkGuard);
  },
});

export { expect };
