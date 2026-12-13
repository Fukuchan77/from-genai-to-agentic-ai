// Public API of `@platform/ai-core/structured`.
export { StructuredOutputError, type StructuredUsage } from "./errors";
export {
	DEFAULT_MAX_REGENERATIONS,
	type GenerateValidatedParams,
	type GenerateValidatedResult,
	generateValidated,
} from "./generate-validated";
