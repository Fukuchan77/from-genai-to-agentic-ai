export default {
	testRunner: "vitest",
	plugins: ["@stryker-mutator/vitest-runner"],
	coverageAnalysis: "perTest",
	checkers: [],
	// Some mutants turn a loop into one that never ends and keeps allocating (`offset -=` in
	// safety/external-content.ts grew one test runner to 7 GB). Without a cap that starves the CI
	// runner before Stryker's timeout; with it, only the test runner process dies.
	testRunnerNodeArgs: ["--max-old-space-size=2048"],
	// The defaults, plus the JSON report that the floor for single files is checked on.
	reporters: ["clear-text", "progress", "html", "json"],
	// Stryker rewrites `tsconfigFile` with the TypeScript JS API (`ts.parseConfigFileTextToJson`),
	// which TypeScript 7 (the native compiler) no longer ships. Point it at a file that does not
	// exist so the rewrite is skipped. Nothing needs rewriting: the root tsconfig only extends
	// ./tsconfig.base.json, which is copied into the sandbox, and no checker reads tsconfig.
	tsconfigFile: "stryker-no-tsconfig-rewrite.json",
	mutate: [
		"packages/ai-core/src/agents/stop-conditions.ts",
		"packages/ai-core/src/agents/stop-reason.ts",
		"packages/ai-core/src/aci/define-tool.ts",
		"packages/ai-core/src/aci/description-check.ts",
		"packages/ai-core/src/files/path.ts",
		"packages/ai-core/src/mcp/risk.ts",
		"packages/ai-core/src/helpdesk/plan-schema.ts",
		"packages/ai-core/src/helpdesk/scheduler.ts",
		"packages/ai-core/src/analysis/upload-check.ts",
		"packages/ai-core/src/analysis/output-parser.ts",
		"packages/ai-core/src/research/citations.ts",
		"packages/ai-core/src/research/budget.ts",
		"packages/ai-core/src/marketing/moderator.ts",
		"packages/ai-core/src/marketing/recommend.ts",
		"packages/ai-core/src/config/run-mode.ts",
		"packages/ai-core/src/mock/resolve.ts",
		"packages/ai-core/src/summarize/plan.ts",
		"packages/ai-core/src/summarize/retry.ts",
		"packages/ai-core/src/rag/ingest/markdown.ts",
		"packages/ai-core/src/rag/ingest/chunk.ts",
		"packages/ai-core/src/rag/ingest/search-text.ts",
		"packages/ai-core/src/rag/retrieve/rrf.ts",
		"packages/ai-core/src/rag/answer/citations.ts",
		"packages/ai-core/src/rag/eval/recall.ts",
		"packages/ai-core/src/workflows/parallelization.ts",
		"packages/ai-core/src/workflows/evaluator-optimizer.ts",
		"packages/ai-core/src/safety/approval-policy.ts",
		"packages/ai-core/src/safety/approval-ledger.ts",
		"packages/ai-core/src/safety/external-content.ts",
		"packages/ai-core/src/context/compaction.ts",
		"packages/ai-core/src/context/disclosure.ts",
		"packages/ai-core/src/harness/feature-list.ts",
		"packages/ai-core/src/harness/tools.ts",
		"packages/ai-core/src/evals/graders.ts",
		"packages/ai-core/src/evals/history.ts",
	],
	vitest: {
		configFile: "packages/ai-core/vitest.config.ts",
		related: true,
	},
	thresholds: {
		break: 70,
	},
};
