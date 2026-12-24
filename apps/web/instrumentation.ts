import { ConfigError, type FeatureId, loadPlatformConfig } from "@platform/ai-core/config";

// Startup validation and tracing. Next.js calls `register` once when the server starts.
// The platform itself is assembled lazily by `lib/server/platform.ts`; this file only makes a bad
// configuration fail at startup, with every missing variable named, instead of at the first request,
// and starts trace export before the first request can produce a span.

/**
 * Features whose variables must be set at startup, besides the live provider's own (added by
 * `loadPlatformConfig` in `live` mode). Web search is optional: without a Tavily key the tool is
 * listed as disabled.
 */
const REQUIRED_FEATURES: readonly FeatureId[] = [];

// Kept on `globalThis` so that a second copy of this module (a dev-server reload) shares the start:
// starting again would replace the provider without shutting the first one down.
const TRACING_START_KEY = Symbol.for("from-genai-to-agentic-ai.tracing-start");

type TracingStartHolder = { [TRACING_START_KEY]?: Promise<void> };

/** One line per missing variable, naming the feature that needs it. Never prints values. */
export function formatConfigError(error: ConfigError): string {
	const lines = [`[設定エラー] ${error.message}`];
	for (const { variable, feature } of error.missing) {
		lines.push(`  - ${variable}（機能: ${feature}）`);
	}
	if (error.missing.length > 0) {
		lines.push("  .env.example を参照して環境変数を設定してから、もう一度起動してください。");
	}
	return lines.join("\n");
}

function loadStartupConfig() {
	try {
		return loadPlatformConfig(process.env, { features: REQUIRED_FEATURES });
	} catch (error) {
		if (error instanceof ConfigError) console.error(formatConfigError(error));
		throw error;
	}
}

/**
 * The exporter's own errors can quote the endpoint URL and its credentials, so only the kind of the
 * failure is passed on: no message and no `cause`.
 */
function tracingStartError(error: unknown): Error {
	const kind = error instanceof Error ? error.constructor.name : typeof error;
	return new Error(`[トレース] 開始できませんでした（trace-start-failed: ${kind}）`);
}

export async function register(): Promise<void> {
	// Next.js also builds this file for the edge runtime. With the import written inside this branch,
	// that build drops it, so the OpenTelemetry Node packages are never loaded there.
	if (process.env.NEXT_RUNTIME === "nodejs") {
		const { tracing } = loadStartupConfig();
		const holder = globalThis as TracingStartHolder;
		// Stored before anything is awaited, so that concurrent calls share one start. A failed start
		// stays stored: a retry could register a second provider beside a half-started one.
		holder[TRACING_START_KEY] ??= import("@platform/ai-core/observability")
			.then(({ startTracing }) => {
				startTracing(tracing);
			})
			.catch((error: unknown) => {
				throw tracingStartError(error);
			});
		await holder[TRACING_START_KEY];
	}
}

/** Test seam: forgets the earlier start, so that the next `register` starts tracing again. */
export function resetTracingStartForTesting(): void {
	delete (globalThis as TracingStartHolder)[TRACING_START_KEY];
}
