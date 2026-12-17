import { z } from "zod";
import {
	DEFAULT_AGENT_LIMITS,
	DEFAULT_APPROVAL,
	DEFAULT_CHAT_RATE_LIMIT,
	DEFAULT_CONTEXT,
	DEFAULT_EVALS,
	DEFAULT_HARNESS,
	DEFAULT_TRACING,
} from "./defaults";

const emptyToUndefined = (value: unknown): unknown => (value === "" ? undefined : value);

const optionalString = z.preprocess(emptyToUndefined, z.string().min(1).optional());
const optionalModelId = z.preprocess(emptyToUndefined, z.string().min(1).optional());
const positiveInteger = (defaultValue: number) =>
	z.preprocess(emptyToUndefined, z.coerce.number().int().positive().default(defaultValue));

const defaultedString = (defaultValue: string) =>
	z.preprocess(emptyToUndefined, z.string().min(1).default(defaultValue));
const booleanFlag = (defaultValue: boolean) =>
	z.preprocess(
		emptyToUndefined,
		z
			.enum(["true", "false"])
			.transform((value) => value === "true")
			.optional()
			.default(defaultValue),
	);

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/u;

/**
 * Parses `k=v,k=v` into a header record. Whitespace around names and values is dropped and the
 * value keeps any further `=`. The error message never contains the input, which may hold a token.
 */
const headerList = z.preprocess(
	emptyToUndefined,
	z
		.string()
		.transform((value, ctx): Readonly<Record<string, string>> => {
			const entries: [string, string][] = [];
			for (const part of value.split(",")) {
				const separator = part.indexOf("=");
				const name = separator < 0 ? "" : part.slice(0, separator).trim();
				const headerValue = separator < 0 ? "" : part.slice(separator + 1).trim();
				if (!HEADER_NAME.test(name) || headerValue === "") {
					ctx.addIssue({ code: "custom", message: "expected comma-separated name=value pairs" });
					return z.NEVER;
				}
				entries.push([name, headerValue]);
			}
			return Object.fromEntries(entries);
		})
		.optional(),
);

export const envSchema = z.object({
	AI_RUN_MODE: z.preprocess(emptyToUndefined, z.enum(["mock", "local", "live"]).default("local")),
	AI_TEST_RUN_MODE: z.preprocess(emptyToUndefined, z.enum(["mock", "local", "live"]).optional()),
	AI_LIVE_PROVIDER: z.preprocess(
		emptyToUndefined,
		z.enum(["anthropic", "openai", "azure", "google"]).default("anthropic"),
	),
	AI_MODEL_CHAT: optionalModelId,
	AI_MODEL_STRUCTURED: optionalModelId,
	AI_MODEL_EMBEDDING: optionalModelId,
	AI_MODEL_JUDGE: optionalModelId,
	AI_RECORD: z.preprocess(
		emptyToUndefined,
		z
			.enum(["1"])
			.transform(() => true)
			.optional()
			.default(false),
	),
	OLLAMA_BASE_URL: z.preprocess(
		emptyToUndefined,
		z.string().url().default("http://127.0.0.1:11434"),
	),
	ANTHROPIC_API_KEY: optionalString,
	OPENAI_API_KEY: optionalString,
	AZURE_API_KEY: optionalString,
	AZURE_RESOURCE_NAME: optionalString,
	GOOGLE_GENERATIVE_AI_API_KEY: optionalString,
	TAVILY_API_KEY: optionalString,
	COHERE_API_KEY: optionalString,
	E2B_API_KEY: optionalString,
	GITHUB_TOKEN: optionalString,
	MCP_FS_ROOT: optionalString,
	ALLOWED_HOSTS: optionalString,
	DOCKER_HOST: optionalString,
	DOCKER_SANDBOX_IMAGE: optionalString,
	AGENT_MAX_STEPS: positiveInteger(DEFAULT_AGENT_LIMITS.maxSteps),
	AGENT_MAX_TOTAL_TOKENS: positiveInteger(DEFAULT_AGENT_LIMITS.maxTotalTokens),
	AGENT_MAX_DURATION_MS: positiveInteger(DEFAULT_AGENT_LIMITS.maxDurationMs),
	AGENT_TOOL_TIMEOUT_MS: positiveInteger(DEFAULT_AGENT_LIMITS.toolTimeoutMs),
	CHAT_RATE_LIMIT_MAX: positiveInteger(DEFAULT_CHAT_RATE_LIMIT.maxRequests),
	CHAT_RATE_LIMIT_WINDOW_SECONDS: positiveInteger(DEFAULT_CHAT_RATE_LIMIT.windowSeconds),
	CONTEXT_COMPACTION_RATIO: z.preprocess(
		emptyToUndefined,
		z.coerce.number().gt(0).lt(1).default(DEFAULT_CONTEXT.compactionRatio),
	),
	TOOL_OUTPUT_MAX_TOKENS: positiveInteger(DEFAULT_CONTEXT.toolOutputMaxTokens),
	TRACE_ENABLED: booleanFlag(DEFAULT_TRACING.enabled),
	TRACE_EXPORTER_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
	TRACE_EXPORTER_HEADERS: headerList,
	TRACE_RECORD_CONTENT: booleanFlag(DEFAULT_TRACING.recordContent),
	HARNESS_IMAGE: defaultedString(DEFAULT_HARNESS.image),
	HARNESS_MAX_SESSIONS: positiveInteger(DEFAULT_HARNESS.maxSessions),
	HARNESS_VERIFY_TIMEOUT_MS: positiveInteger(DEFAULT_HARNESS.verifyTimeoutMs),
	EVAL_TRIALS: positiveInteger(DEFAULT_EVALS.trials),
	EVAL_BUDGET_TOKENS: positiveInteger(DEFAULT_EVALS.budgetTokens),
	EVAL_SATURATION_RUNS: positiveInteger(DEFAULT_EVALS.saturationRuns),
	APPROVAL_IDLE_TIMEOUT_MS: positiveInteger(DEFAULT_APPROVAL.idleTimeoutMs),
	APPROVAL_AUDIT_PATH: defaultedString(DEFAULT_APPROVAL.auditPath),
	POSTGRES_USER: optionalString,
	POSTGRES_PASSWORD: optionalString,
	POSTGRES_DB: optionalString,
	POSTGRES_PORT: optionalString,
	LANGFUSE_BASE_URL: optionalString,
	LANGFUSE_PUBLIC_KEY: optionalString,
	LANGFUSE_SECRET_KEY: optionalString,
	LANGFUSE_PORT: optionalString,
	LANGFUSE_NEXTAUTH_SECRET: optionalString,
	LANGFUSE_SALT: optionalString,
	LANGFUSE_ENCRYPTION_KEY: optionalString,
	LANGFUSE_DB_NAME: optionalString,
	LANGFUSE_CLICKHOUSE_USER: optionalString,
	LANGFUSE_CLICKHOUSE_PASSWORD: optionalString,
	LANGFUSE_REDIS_AUTH: optionalString,
	LANGFUSE_MINIO_ROOT_USER: optionalString,
	LANGFUSE_MINIO_ROOT_PASSWORD: optionalString,
});

export const ENV_KEYS = Object.freeze(
	Object.keys(envSchema.shape),
) as readonly (keyof typeof envSchema.shape)[];

export type EnvSource = Readonly<Record<string, string | undefined>>;
export type ParsedEnv = z.output<typeof envSchema>;
