// Public API of `@platform/ai-core/observability`.
export type { TracingConfig } from "../config/load";
export { createRedactingProcessor, type RedactionOptions } from "./redact";
export {
	createTracingObserver,
	type RunSpanOptions,
	recordInjectionDetection,
	withRunSpan,
	withSpan,
} from "./span";
export { type StartTracingDeps, startTracing, type TracingHandle } from "./tracing";
