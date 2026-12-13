// Stage 6: the check that runs once when the Web server starts (ADR 6-4). A configuration error
// becomes one fixed sentence on standard error and exit code 1; any other error is thrown again. The check
// reads no environment variable itself: `selectModelFromEnv` does, and the tests hand in fake dependencies.
// Only erasable syntax and `.ts` in relative imports, so that a child Node process can load this file.
import "server-only";
import { ModelConfigError, selectModelFromEnv } from "./model.ts";

/** What the check depends on, so that a test can replace it. */
export interface StartupDeps {
  readonly select: () => unknown;
  readonly err: (text: string) => void;
  readonly exit: (code: number) => void;
}

/**
 * ModelConfigError → err(error.message), exit(1). Any other error is thrown again. Success prints nothing.
 * The message holds the names of the invalid variables and the accepted values, never a value that was set.
 */
export function checkModelEnvAtStartup(deps: Partial<StartupDeps> = {}): void {
  const select = deps.select ?? selectModelFromEnv;
  const err = deps.err ?? console.error;
  const exit = deps.exit ?? process.exit;
  try {
    select();
  } catch (error) {
    if (!(error instanceof ModelConfigError)) throw error;
    err(error.message);
    exit(1);
  }
}
