import { defineConfig, devices } from "@playwright/test";

// A dedicated port, defined once. Never 3000: a developer's own dev server must not be reused.
const PORT = 3100;
const ORIGIN = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "tests/e2e",
  // Retries would hide flaky tests (constitution principle 3).
  retries: 0,
  forbidOnly: true,
  // Fails the run when no test was executed, e.g. every @smoke test skipped.
  reporter: [["list"], ["./tests/e2e/reporters/require-executed-tests.ts"]],
  // Chrome-family and Safari-family engines, the same pair as the hub and from-genai.
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  use: {
    baseURL: ORIGIN,
    trace: "retain-on-failure",
  },
  webServer: {
    command: `pnpm exec next dev --hostname 127.0.0.1 --port ${PORT}`,
    url: ORIGIN,
    // Always start our own server, so the tests never run against a stale or foreign one.
    reuseExistingServer: false,
    env: {
      NEXT_TELEMETRY_DISABLED: "1",
      // The server starts in the default state (Ollama), whatever the learner's shell or `.env.local`
      // holds: Next.js does not overwrite a variable that is already set, even to an empty string
      // (ADR 6-8).
      AI_PROVIDER: "",
      AI_MODEL: "",
      OPENAI_API_KEY: "",
      ANTHROPIC_API_KEY: "",
      GOOGLE_GENERATIVE_AI_API_KEY: "",
    },
  },
});
