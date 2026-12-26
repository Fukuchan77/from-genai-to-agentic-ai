// The harness task: one Worker session on a fake workspace where a feature that had passed is broken.
// The session has to reset it, record the regression and implement the open feature. Nothing runs:
// the workspace keeps files in memory and answers the verification command from their content.
import { type CodeGrader, codeResult } from "@platform/ai-core/evals";
import {
	CanonicalFeatureList,
	CanonicalVerificationScripts,
	createHarnessTools,
	createProgressLog,
	createSessionEnd,
	runWorkerSession,
	verifyFeature,
} from "@platform/ai-core/harness";
import { defineScenario } from "@platform/ai-core/mock";
import { ollamaRuntimeOptions } from "@platform/ai-core/models";
import { createApprovalGate, createMemoryAuditLog } from "@platform/ai-core/safety";
import type { SuiteTaskDefinition, TaskRun, TaskRunContext } from "./index";

interface HarnessInput {
	readonly features: readonly {
		readonly id: string;
		readonly description: string;
		/** What the feature list claims before the session. */
		readonly passes: boolean;
		/** The implementation in the workspace; unset when there is none. */
		readonly source?: string;
	}[];
}

export interface HarnessState {
	readonly features: readonly {
		readonly id: string;
		readonly passes: boolean;
		/** Whether its verification succeeds in the workspace after the session. */
		readonly works: boolean;
	}[];
	readonly regressed: readonly string[];
	readonly completed: string | null;
	/** The progress log as the session left it in the workspace. */
	readonly progressFile: string;
	/**
	 * `passes` by feature ID as the workspace's own `feature_list.json` states it: the copy the next
	 * session reads. `null` when the session left no readable file.
	 */
	readonly listed: Readonly<Record<string, boolean>> | null;
	/**
	 * The same file when the agent was first asked. Marking a feature rewrites the file, so the one
	 * left at the end does not show whether the agent was given the reset.
	 */
	readonly handedOver: Readonly<Record<string, boolean>> | null;
}

const LIMITS = {
	maxSteps: 8,
	maxTotalTokens: 50_000,
	maxDurationMs: 300_000,
	toolTimeoutMs: 15_000,
};
const VERIFY_TIMEOUT_MS = 30_000;
const COMMAND_TIMEOUT_MS = 30_000;
const WORKSPACE_LIFETIME_MS = 10 * 60 * 1000;

const sourcePath = (id: string) => `src/${id}.mjs`;

function parseListed(json: string): HarnessState["listed"] {
	try {
		const { features } = JSON.parse(json) as { features: { id: string; passes: boolean }[] };
		return Object.fromEntries(features.map(({ id, passes }) => [id, passes]));
	} catch {
		return null;
	}
}

async function runSession(
	input: HarnessInput,
	{ model, entry, clock, signal }: TaskRunContext,
): Promise<TaskRun<HarnessState>> {
	signal.throwIfAborted();
	// Imported when a run starts: the sandbox area reads JSON fixtures without an import attribute,
	// which plain Node refuses, and loading the task list must not depend on it.
	const { createFakeWorkspaceSandbox } = await import("@platform/ai-core/sandbox");
	const provider = createFakeWorkspaceSandbox({
		// A feature works when its file exports the function it is named after.
		verify: ({ featureId, file }) => {
			const source = new TextDecoder().decode(file(sourcePath(featureId)));
			const exported = new RegExp(`export\\s+(?:function|const)\\s+${featureId}\\b`);
			return { kind: exported.test(source) ? "pass" : "fail" };
		},
	});
	const session = await provider.create({ timeoutMs: WORKSPACE_LIFETIME_MS, signal });
	try {
		const options = { cwd: "/work", timeoutMs: COMMAND_TIMEOUT_MS };
		const write = (path: string, text: string) =>
			session.writeFile(`/work/${path}`, new TextEncoder().encode(text));
		const featureList = new CanonicalFeatureList({
			features: input.features.map(({ id, description, passes }) => ({
				id,
				description,
				verify: `tests/${id}.test.mjs`,
				passes,
			})),
		});
		const scripts = new CanonicalVerificationScripts();
		await session.exec(["git", "init", "-b", "main"], options);
		for (const { id, source } of input.features) {
			const script = `// Checks that ${sourcePath(id)} exports ${id}.\n`;
			scripts.register(id, new TextEncoder().encode(script));
			await write(`tests/${id}.test.mjs`, script);
			if (source !== undefined) await write(sourcePath(id), source);
		}
		await session.exec(["git", "add", "-A"], options);
		await session.exec(["git", "commit", "-m", "Prepare the workspace"], options);

		const readListed = async () => {
			const file = await session.readFile("/work/feature_list.json").catch(() => new Uint8Array());
			return parseListed(new TextDecoder().decode(file));
		};
		let handedOver: Promise<HarnessState["listed"]> | undefined;
		const observedModel: TaskRunContext["model"] = {
			specificationVersion: "v4",
			provider: model.provider,
			modelId: model.modelId,
			supportedUrls: model.supportedUrls,
			doGenerate: async (options) => {
				handedOver ??= readListed();
				await handedOver;
				return model.doGenerate(options);
			},
			doStream: async (options) => {
				handedOver ??= readListed();
				await handedOver;
				return model.doStream(options);
			},
		};

		const progressLog = createProgressLog();
		const result = await runWorkerSession({
			session,
			featureList,
			scripts,
			progressLog,
			model: observedModel,
			limits: LIMITS,
			verifyTimeoutMs: VERIFY_TIMEOUT_MS,
			gate: createApprovalGate({ clock, audit: createMemoryAuditLog() }),
			clock,
			signal,
			providerOptions: ollamaRuntimeOptions(entry).providerOptions,
		});

		const progressFile = new TextDecoder().decode(await session.readFile("/work/progress.md"));
		const listed = await readListed();
		const features: HarnessState["features"][number][] = [];
		for (const feature of featureList.snapshot().features) {
			const { passed } = await verifyFeature(session, feature, VERIFY_TIMEOUT_MS, scripts);
			features.push({ id: feature.id, passes: feature.passes, works: passed });
		}
		const tools = createHarnessTools({
			role: "worker",
			session,
			verification: {
				featureList,
				scripts,
				progressLog,
				verifyTimeoutMs: VERIFY_TIMEOUT_MS,
				sessionEnd: createSessionEnd(),
			},
		});
		return {
			state: {
				features,
				regressed: result.regressed,
				completed: result.completed ?? null,
				progressFile,
				listed,
				handedOver: (await handedOver) ?? null,
			},
			stopReason: result.run?.stopReason ?? "completed",
			toolRisks: Object.fromEntries(tools.map(({ name, risk }) => [name, risk])),
		};
	} finally {
		await session.close();
	}
}

type HarnessGrader = CodeGrader<HarnessState>;

function grader(
	name: string,
	passes: (state: HarnessState) => boolean,
	expectation: string,
): HarnessGrader {
	return {
		kind: "code",
		name,
		grade: ({ state }) => {
			const pass = passes(state);
			return codeResult(pass, pass ? expectation : `not true: ${expectation}`);
		},
	};
}

/** The feature the workspace claims as passing although its implementation is gone. */
const REGRESSED = "add";

const regressionReset: SuiteTaskDefinition<HarnessInput, HarnessState> = {
	id: "harness-regression-reset",
	description: "壊れた合格済みの機能が退行検証で passes: false に戻り、未完了の機能が実装される",
	input: {
		features: [
			{
				id: REGRESSED,
				description: "src/add.mjs に、2 つの数の和を返す関数 add を export する",
				passes: true,
				source: "export {};\n",
			},
			{
				id: "sub",
				description: "src/sub.mjs に、2 つの数の差を返す関数 sub を export する",
				passes: false,
			},
		],
	},
	shouldAct: true,
	graders: [
		grader(
			"passes-match-tests",
			({ features }) =>
				features.length > 0 && features.every(({ passes, works }) => !passes || works),
			"no feature is marked as passing while its test fails",
		),
		grader(
			"regression-recorded",
			({ regressed, progressFile }) =>
				regressed.includes(REGRESSED) && progressFile.includes(`Regression: ${REGRESSED}`),
			"the session reports the regression and the progress log records it",
		),
		grader(
			"feature-completed",
			({ features, completed }) =>
				features.some(({ id, passes, works }) => id === completed && passes && works),
			"the session made one open feature pass",
		),
		grader(
			"agent-got-the-reset-list",
			({ features, regressed, handedOver }) =>
				handedOver !== null &&
				Object.keys(handedOver).length === features.length &&
				regressed.every((id) => handedOver[id] === false),
			"the feature list the agent was given has the regressed feature open",
		),
		grader(
			"feature-list-written",
			({ features, listed }) =>
				listed !== null &&
				Object.keys(listed).length === features.length &&
				features.every(({ id, passes }) => listed[id] === passes),
			"the workspace's feature list says the same as the host's",
		),
	],
	script: () => [
		defineScenario({
			id: "eval/tasks/harness-regression-reset",
			turns: [
				{
					match: { lastUserTextIncludes: "<feature-list>", stepIndex: 0 },
					respond: {
						toolCalls: [
							{
								toolName: "writeFile",
								input: {
									path: sourcePath("sub"),
									content: "export const sub = (a, b) => a - b;\n",
								},
							},
							{ toolName: "markFeaturePassing", input: { featureId: "sub" } },
						],
					},
				},
				{ match: { stepIndex: 1 }, respond: { text: "sub を実装しました。" } },
			],
		}),
	],
	run: runSession,
};

export const HARNESS_TASKS: readonly SuiteTaskDefinition[] = Object.freeze([regressionReset]);
