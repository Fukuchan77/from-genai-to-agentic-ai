// Stage 6: Next.js calls `register` once when a Web server instance starts, and the server takes no request
// before it ends (ADR 6-4). The check of the model settings runs here, so that a wrong
// AI_PROVIDER, AI_MODEL or API key ends the process at the start and not at the first chat message.
//
// Only the Node.js runtime runs the check, and the module that holds `process.exit` is imported inside that
// branch: a `process.exit` written in this file makes Turbopack warn about the Edge Runtime on every start.
// This file reads `NEXT_RUNTIME` and no other environment variable: the five settings are read
// by `selectModelFromEnv`, which `checkModelEnvAtStartup` calls.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { checkModelEnvAtStartup } = await import("./lib/ai/model-startup");
    checkModelEnvAtStartup();
  }
}
