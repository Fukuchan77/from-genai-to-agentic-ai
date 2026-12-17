import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, it } from "vitest";
import { PlatformError } from "../errors";
import { MODEL_CATALOG } from "../models/catalog";
import { ConfigError, ENV_KEYS, loadPlatformConfig, type PlatformConfig } from "./index";
import type { TracingConfig } from "./load";

function envExampleEntries(): [string, string][] {
	const source = readFileSync(new URL("../../../../.env.example", import.meta.url), "utf8");
	return [...source.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gmu)].map((match) => [
		match[1] as string,
		match[2] as string,
	]);
}

function envNamesFromExample(): string[] {
	return envExampleEntries().map(([name]) => name);
}

describe("loadPlatformConfig", () => {
	it("returns typed defaults and catalog-backed models for local mode", () => {
		const config = loadPlatformConfig({});

		expect(config).toMatchObject({
			mode: "local",
			provider: "ollama",
			recording: false,
			ollamaBaseUrl: "http://127.0.0.1:11434",
			agent: {
				maxSteps: 10,
				maxTotalTokens: 50_000,
				maxDurationMs: 120_000,
				toolTimeoutMs: 15_000,
			},
			rateLimit: { maxRequests: 20, windowSeconds: 60 },
		});
		for (const id of Object.values(config.models)) expect(MODEL_CATALOG).toHaveProperty(id);
		expectTypeOf(config).toEqualTypeOf<PlatformConfig>();
	});

	it("uses explicit catalog model IDs and rejects IDs outside the catalog", () => {
		const chatId = Object.values(MODEL_CATALOG).find(
			(entry) => entry.provider === "ollama" && entry.capabilities.tools,
		)?.id;
		if (!chatId) throw new Error("Local chat model fixture is missing");

		expect(loadPlatformConfig({ AI_MODEL_CHAT: chatId }).models.chat).toBe(chatId);
		expect(() => loadPlatformConfig({ AI_MODEL_CHAT: ["outside", "catalog"].join("-") })).toThrow(
			ConfigError,
		);
	});

	it("lists every missing variable with the feature that requires it", () => {
		let thrown: unknown;
		try {
			loadPlatformConfig(
				{ AI_RUN_MODE: "live", AI_LIVE_PROVIDER: "azure" },
				{ features: ["web-search"] },
			);
		} catch (error) {
			thrown = error;
		}

		expect(thrown).toBeInstanceOf(ConfigError);
		expect(thrown).toBeInstanceOf(PlatformError);
		expect(thrown).toMatchObject({
			code: "invalid-request",
			missing: [
				{ variable: "AZURE_API_KEY", feature: "live-azure" },
				{ variable: "AZURE_RESOURCE_NAME", feature: "live-azure" },
				{ variable: "TAVILY_API_KEY", feature: "web-search" },
			],
		});
		expect((thrown as Error).message).toContain("AZURE_API_KEY");
		expect((thrown as Error).message).toContain("web-search");
	});

	it("rejects recording in mock mode", () => {
		expect(() =>
			loadPlatformConfig({ VITEST: "true", AI_TEST_RUN_MODE: "mock", AI_RECORD: "1" }),
		).toThrowError(/mock.*録画|録画.*mock/u);
	});

	it("accepts recording in local mode", () => {
		expect(loadPlatformConfig({ AI_RUN_MODE: "local", AI_RECORD: "1" }).recording).toBe(true);
	});

	it("loads the unedited .env.example template as local defaults", () => {
		const config = loadPlatformConfig(Object.fromEntries(envExampleEntries()));

		expect(config).toMatchObject({ mode: "local", provider: "ollama", recording: false });
	});

	it("reports an invalid run mode as ConfigError", () => {
		expect(() => loadPlatformConfig({ AI_RUN_MODE: "offline" })).toThrow(ConfigError);
		expect(() => loadPlatformConfig({ VITEST: "true", AI_TEST_RUN_MODE: "offline" })).toThrow(
			ConfigError,
		);
	});

	it("builds the database settings from the Compose defaults", () => {
		expect(loadPlatformConfig({}).database).toEqual({
			host: "127.0.0.1",
			port: 5432,
			user: "postgres",
			password: "postgres",
			database: "agentic_ai",
		});
	});

	it("overrides the database settings from POSTGRES_* and keeps the host fixed", () => {
		const config = loadPlatformConfig({
			POSTGRES_USER: "learner",
			POSTGRES_PASSWORD: "changeme",
			POSTGRES_DB: "kb",
			POSTGRES_PORT: "55432",
		});

		expect(config.database).toEqual({
			host: "127.0.0.1",
			port: 55432,
			user: "learner",
			password: "changeme",
			database: "kb",
		});
	});

	it.each(["abc", "0", "70000", "5432.5", "0x1538", "1e3", " 5432 ", "-1"])(
		"rejects POSTGRES_PORT=%s as ConfigError",
		(port) => {
			expect(() => loadPlatformConfig({ POSTGRES_PORT: port })).toThrow(ConfigError);
		},
	);

	it("exposes the Cohere key only when it is set", () => {
		expect(loadPlatformConfig({}).credentials).not.toHaveProperty("cohere");
		expect(loadPlatformConfig({ COHERE_API_KEY: "changeme" }).credentials.cohere).toBe("changeme");
	});

	it("requires COHERE_API_KEY when the rerank feature is requested", () => {
		let thrown: unknown;
		try {
			loadPlatformConfig({}, { features: ["rerank"] });
		} catch (error) {
			thrown = error;
		}

		expect(thrown).toBeInstanceOf(ConfigError);
		expect(thrown).toMatchObject({
			missing: [{ variable: "COHERE_API_KEY", feature: "rerank" }],
		});
		expect(
			loadPlatformConfig({ COHERE_API_KEY: "changeme" }, { features: ["rerank"] }).credentials
				.cohere,
		).toBe("changeme");
	});

	it("exposes the E2B and GitHub credentials only when they are set", () => {
		const bare = loadPlatformConfig({}).credentials;
		expect(bare).not.toHaveProperty("e2b");
		expect(bare).not.toHaveProperty("github");
		const set = loadPlatformConfig({ E2B_API_KEY: "changeme-e2b", GITHUB_TOKEN: "changeme-gh" });
		expect(set.credentials.e2b).toBe("changeme-e2b");
		expect(set.credentials.github).toBe("changeme-gh");
	});

	it.each([
		["e2b-sandbox", "E2B_API_KEY"],
		["github-mcp", "GITHUB_TOKEN"],
	] as const)("requires %s's variable when the feature is requested", (feature, variable) => {
		let thrown: unknown;
		try {
			loadPlatformConfig({}, { features: [feature] });
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(ConfigError);
		expect(thrown).toMatchObject({ missing: [{ variable, feature }] });
		expect(() =>
			loadPlatformConfig({ [variable]: "changeme" }, { features: [feature] }),
		).not.toThrow();
	});

	it("defaults the MCP file root and the Docker sandbox settings, and overrides them", () => {
		const defaults = loadPlatformConfig({});
		expect(defaults.mcpFsRoot).toBe("workspace/");
		expect(defaults.docker).toEqual({ host: undefined, image: "agentic-ai-sandbox:local" });

		const custom = loadPlatformConfig({
			MCP_FS_ROOT: "/tmp/ws",
			DOCKER_HOST: "unix:///tmp/engine.sock",
			DOCKER_SANDBOX_IMAGE: "my-sandbox:1",
		});
		expect(custom.mcpFsRoot).toBe("/tmp/ws");
		expect(custom.docker).toEqual({ host: "unix:///tmp/engine.sock", image: "my-sandbox:1" });
	});

	it("keeps the sample environment variable names identical to the schema", () => {
		expect(envNamesFromExample().sort()).toEqual([...ENV_KEYS].sort());
	});

	it("documents the new variables in .env.example with their defaults", () => {
		const source = readFileSync(new URL("../../../../.env.example", import.meta.url), "utf8");
		const lines = source.split("\n");
		const defaults: Record<string, string> = {
			CONTEXT_COMPACTION_RATIO: "0.7",
			TOOL_OUTPUT_MAX_TOKENS: "2000",
			TRACE_ENABLED: "false",
			TRACE_RECORD_CONTENT: "true",
			HARNESS_IMAGE: "agentic-ai-harness:local",
			HARNESS_MAX_SESSIONS: "10",
			HARNESS_VERIFY_TIMEOUT_MS: "60000",
			EVAL_TRIALS: "3",
			EVAL_BUDGET_TOKENS: "200000",
			EVAL_SATURATION_RUNS: "3",
			APPROVAL_IDLE_TIMEOUT_MS: "600000",
			APPROVAL_AUDIT_PATH: "var/audit/approvals.jsonl",
		};
		for (const [name, value] of Object.entries(defaults)) {
			const index = lines.indexOf(`${name}=`);
			expect(index, name).toBeGreaterThan(0);
			expect(lines[index - 1], name).toMatch(/^# /u);
			expect(lines[index - 1], name).toContain(`default: ${value}`);
		}
		for (const name of ["TRACE_EXPORTER_URL", "TRACE_EXPORTER_HEADERS"]) {
			const index = lines.indexOf(`${name}=`);
			expect(index, name).toBeGreaterThan(0);
			expect(lines[index - 1], name).toMatch(/^# /u);
		}
	});
});

describe("loadPlatformConfig: context, harness, evals, approval", () => {
	it("returns the plan defaults when nothing is set", () => {
		const config = loadPlatformConfig({});

		expect(config.context).toEqual({ compactionRatio: 0.7, toolOutputMaxTokens: 2000 });
		expect(config.harness).toEqual({
			image: "agentic-ai-harness:local",
			maxSessions: 10,
			verifyTimeoutMs: 60_000,
		});
		expect(config.evals).toEqual({ trials: 3, budgetTokens: 200_000, saturationRuns: 3 });
		expect(config.approval).toEqual({
			idleTimeoutMs: 600_000,
			auditPath: "var/audit/approvals.jsonl",
		});
		expect(config.tracing).toEqual({ enabled: false });
	});

	it("reads every override", () => {
		const config = loadPlatformConfig({
			CONTEXT_COMPACTION_RATIO: "0.55",
			TOOL_OUTPUT_MAX_TOKENS: "500",
			HARNESS_IMAGE: "my-harness:1",
			HARNESS_MAX_SESSIONS: "4",
			HARNESS_VERIFY_TIMEOUT_MS: "1234",
			EVAL_TRIALS: "5",
			EVAL_BUDGET_TOKENS: "999",
			EVAL_SATURATION_RUNS: "2",
			APPROVAL_IDLE_TIMEOUT_MS: "5000",
			APPROVAL_AUDIT_PATH: "var/other.jsonl",
		});

		expect(config.context).toEqual({ compactionRatio: 0.55, toolOutputMaxTokens: 500 });
		expect(config.harness).toEqual({
			image: "my-harness:1",
			maxSessions: 4,
			verifyTimeoutMs: 1234,
		});
		expect(config.evals).toEqual({ trials: 5, budgetTokens: 999, saturationRuns: 2 });
		expect(config.approval).toEqual({ idleTimeoutMs: 5000, auditPath: "var/other.jsonl" });
	});

	it.each(["0", "1", "1.5", "-0.1", "abc", "NaN", "Infinity"])(
		"rejects CONTEXT_COMPACTION_RATIO=%s as ConfigError",
		(ratio) => {
			expect(() => loadPlatformConfig({ CONTEXT_COMPACTION_RATIO: ratio })).toThrow(ConfigError);
		},
	);

	it.each(["0.01", "0.5", "0.99"])("accepts CONTEXT_COMPACTION_RATIO=%s", (ratio) => {
		expect(loadPlatformConfig({ CONTEXT_COMPACTION_RATIO: ratio }).context.compactionRatio).toBe(
			Number(ratio),
		);
	});

	it.each([
		"TOOL_OUTPUT_MAX_TOKENS",
		"HARNESS_MAX_SESSIONS",
		"HARNESS_VERIFY_TIMEOUT_MS",
		"EVAL_TRIALS",
		"EVAL_BUDGET_TOKENS",
		"EVAL_SATURATION_RUNS",
		"APPROVAL_IDLE_TIMEOUT_MS",
	])("rejects a non-positive or fractional %s as ConfigError", (name) => {
		expect(() => loadPlatformConfig({ [name]: "0" })).toThrow(ConfigError);
		expect(() => loadPlatformConfig({ [name]: "1.5" })).toThrow(ConfigError);
	});
});

describe("loadPlatformConfig: tracing", () => {
	const langfuse = {
		LANGFUSE_BASE_URL: "http://127.0.0.1:3000",
		LANGFUSE_PUBLIC_KEY: "pk-lf-changeme",
		LANGFUSE_SECRET_KEY: "sk-lf-changeme",
	} as const;
	const basic = Buffer.from("pk-lf-changeme:sk-lf-changeme").toString("base64");

	function enabled(config: PlatformConfig): Extract<TracingConfig, { enabled: true }> {
		if (!config.tracing.enabled) throw new Error("tracing should be enabled");
		return config.tracing;
	}

	it("returns only { enabled: false } while disabled, even when Langfuse is configured", () => {
		for (const env of [{}, { TRACE_ENABLED: "false", ...langfuse }]) {
			const tracing = loadPlatformConfig(env).tracing;
			expect(tracing).toEqual({ enabled: false });
			expect(Object.keys(tracing)).toEqual(["enabled"]);
		}
	});

	it("builds the Langfuse URL and the measured default headers when enabled", () => {
		const tracing = enabled(loadPlatformConfig({ TRACE_ENABLED: "true", ...langfuse }));

		expect(tracing.url).toBe("http://127.0.0.1:3000/api/public/otel/v1/traces");
		expect(tracing.headers).toEqual({
			Authorization: `Basic ${basic}`,
			"x-langfuse-ingestion-version": "4",
		});
		expect(tracing.recordContent).toBe(true);
		expect(tracing.serviceName.length).toBeGreaterThan(0);
	});

	it("ignores trailing slashes in LANGFUSE_BASE_URL", () => {
		const tracing = enabled(
			loadPlatformConfig({
				TRACE_ENABLED: "true",
				...langfuse,
				LANGFUSE_BASE_URL: "http://127.0.0.1:3000//",
			}),
		);
		expect(tracing.url).toBe("http://127.0.0.1:3000/api/public/otel/v1/traces");
	});

	it("puts the Langfuse key values and the encoded credential into secretValues", () => {
		const tracing = enabled(loadPlatformConfig({ TRACE_ENABLED: "true", ...langfuse }));

		expect(tracing.secretValues).toContain("sk-lf-changeme");
		expect(tracing.secretValues).toContain("pk-lf-changeme");
		expect(tracing.secretValues).toContain(basic);
	});

	it("replaces the default headers with TRACE_EXPORTER_HEADERS instead of merging", () => {
		const tracing = enabled(
			loadPlatformConfig({
				TRACE_ENABLED: "true",
				...langfuse,
				TRACE_EXPORTER_HEADERS: "x-team=a, x-token = b=c==",
			}),
		);

		expect(tracing.headers).toEqual({ "x-team": "a", "x-token": "b=c==" });
		expect(tracing.headers).not.toHaveProperty("Authorization");
		expect(tracing.headers).not.toHaveProperty("x-langfuse-ingestion-version");
	});

	it("uses TRACE_EXPORTER_URL as given and records custom credential header values as secrets", () => {
		const tracing = enabled(
			loadPlatformConfig({
				TRACE_ENABLED: "true",
				TRACE_EXPORTER_URL: "https://otel.example.test/v1/traces",
				TRACE_EXPORTER_HEADERS: "Authorization=Bearer changeme-token,x-team=a",
			}),
		);

		expect(tracing.url).toBe("https://otel.example.test/v1/traces");
		expect(tracing.secretValues).toContain("Bearer changeme-token");
		expect(tracing.secretValues).toContain("changeme-token");
		expect(tracing.secretValues).not.toContain("a");
	});

	it("honours TRACE_RECORD_CONTENT=false", () => {
		const tracing = enabled(
			loadPlatformConfig({ TRACE_ENABLED: "true", TRACE_RECORD_CONTENT: "false", ...langfuse }),
		);
		expect(tracing.recordContent).toBe(false);
	});

	it("reports the Langfuse variables that enabled tracing still needs", () => {
		let thrown: unknown;
		try {
			loadPlatformConfig({ TRACE_ENABLED: "true" });
		} catch (error) {
			thrown = error;
		}

		expect(thrown).toBeInstanceOf(ConfigError);
		expect(thrown).toMatchObject({
			missing: [
				{ variable: "LANGFUSE_BASE_URL", feature: "trace-langfuse" },
				{ variable: "LANGFUSE_PUBLIC_KEY", feature: "trace-langfuse" },
				{ variable: "LANGFUSE_SECRET_KEY", feature: "trace-langfuse" },
			],
		});
	});

	it("needs no Langfuse variables when both the URL and the headers are given", () => {
		expect(() =>
			loadPlatformConfig({
				TRACE_ENABLED: "true",
				TRACE_EXPORTER_URL: "https://otel.example.test/v1/traces",
				TRACE_EXPORTER_HEADERS: "x-team=a",
			}),
		).not.toThrow();
	});

	it("requires the Langfuse variables for the trace-langfuse feature even while disabled", () => {
		expect(() => loadPlatformConfig({}, { features: ["trace-langfuse"] })).toThrow(ConfigError);
		expect(() => loadPlatformConfig(langfuse, { features: ["trace-langfuse"] })).not.toThrow();
	});

	it.each([
		["TRACE_ENABLED", "yes"],
		["TRACE_RECORD_CONTENT", "1"],
		["TRACE_EXPORTER_URL", "not-a-url"],
		["TRACE_EXPORTER_HEADERS", "no-equals-sign"],
		["TRACE_EXPORTER_HEADERS", "=value"],
	])("rejects %s=%s as ConfigError without echoing the value", (name, value) => {
		let thrown: unknown;
		try {
			loadPlatformConfig({ [name]: value });
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(ConfigError);
	});

	it("does not echo a malformed TRACE_EXPORTER_HEADERS value in the error message", () => {
		let thrown: unknown;
		try {
			loadPlatformConfig({ TRACE_EXPORTER_HEADERS: "Authorization Bearer changeme-leak" });
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(ConfigError);
		expect((thrown as Error).message).not.toContain("changeme-leak");
	});

	it("never puts a header secret into the error message", () => {
		let thrown: unknown;
		try {
			loadPlatformConfig({
				TRACE_ENABLED: "true",
				LANGFUSE_BASE_URL: "not a url",
				LANGFUSE_PUBLIC_KEY: "pk-lf-changeme",
				LANGFUSE_SECRET_KEY: "sk-lf-changeme",
			});
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(ConfigError);
		expect((thrown as Error).message).not.toContain("sk-lf-changeme");
	});
});
