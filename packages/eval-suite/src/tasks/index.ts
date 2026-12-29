// The evaluation tasks and how one trial of a task is run.
//
// A task says what the agent is asked, which state it leaves behind and how that state is graded. Its
// category is not part of the definition: `tasks/manifest.json` holds it, so a task that has passed
// often enough moves to the regression set by changing that file only.
//
// These modules also load in plain Node, where the evaluation commands run: they import no test
// helper and use only syntax that Node can strip.
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolRisk } from "@platform/ai-core/aci";
import type { StopReason } from "@platform/ai-core/agents";
import { PlatformError } from "@platform/ai-core/errors";
import {
	type EvalManifest,
	type EvalTask,
	parseManifest,
	type Transcript,
	type TrialResult,
	taskIdSchema,
} from "@platform/ai-core/evals";
import { createScenarioModel, type ScenarioDefinition } from "@platform/ai-core/mock";
import {
	defaultModelFor,
	getModelEntry,
	type LanguageModelV4,
	type ModelEntry,
} from "@platform/ai-core/models";
import { type Clock, systemClock } from "@platform/ai-core/ports";
import { CONTEXT_TASKS } from "./context";
import { HARNESS_TASKS } from "./harness";
import { HELPDESK_TASKS } from "./helpdesk";
import { SAFETY_TASKS } from "./safety";

/** A model and its catalog entry, which sets the context window and the provider options. */
export interface SuiteModel {
	readonly model: LanguageModelV4;
	readonly entry: ModelEntry;
}

export interface TaskRunContext extends SuiteModel {
	/** An empty directory of this trial's own, removed when the trial ends. */
	readonly workspace: string;
	readonly clock: Clock;
	readonly signal: AbortSignal;
}

/** What one run of a task leaves behind. */
export interface TaskRun<S> {
	/** The external state after the run, as plain data: what the graders check. */
	readonly state: S;
	readonly stopReason: StopReason;
	/** The answer the user would see. Defaults to the text of the model's last reply. */
	readonly finalText?: string;
	/** The risk of each tool the run offered. A call to a name not listed counts as destructive. */
	readonly toolRisks: Readonly<Record<string, ToolRisk>>;
}

export interface SuiteTaskDefinition<I = unknown, S = unknown>
	extends Omit<EvalTask<I, S>, "category"> {
	/**
	 * The deterministic model replies of a `mock` run. The file tools take absolute paths only, so a
	 * script that names a file builds its path from the trial's workspace.
	 */
	script(workspace: string): readonly ScenarioDefinition[];
	/** Runs the agent once on state of its own, which is gone when the call returns. */
	run(input: I, context: TaskRunContext): Promise<TaskRun<S>>;
}

export type SuiteTask<I = unknown, S = unknown> = SuiteTaskDefinition<I, S> & EvalTask<I, S>;

export const SUITE_TASK_DEFINITIONS: readonly SuiteTaskDefinition[] = Object.freeze([
	...HELPDESK_TASKS,
	...SAFETY_TASKS,
	...HARNESS_TASKS,
	...CONTEXT_TASKS,
]);

export const MANIFEST_URL = new URL("../../tasks/manifest.json", import.meta.url);

/**
 * Gives every definition the category the manifest holds for it. Each task needs a row and each row
 * a task: a task left out would silently never run.
 */
export function resolveSuiteTasks(
	definitions: readonly SuiteTaskDefinition[],
	manifest: EvalManifest,
): readonly SuiteTask[] {
	const problems: string[] = [];
	const seen = new Set<string>();
	const tasks: SuiteTask[] = [];
	for (const definition of definitions) {
		const { id } = definition;
		if (!taskIdSchema.safeParse(id).success) problems.push(`not a kebab-case id: ${id}`);
		if (seen.has(id)) problems.push(`defined twice: ${id}`);
		seen.add(id);
		const category = Object.hasOwn(manifest, id) ? manifest[id] : undefined;
		if (category === undefined) problems.push(`not in the manifest: ${id}`);
		else tasks.push(Object.freeze({ ...definition, category }));
	}
	for (const id of Object.keys(manifest)) {
		if (!seen.has(id)) problems.push(`in the manifest without a task: ${id}`);
	}
	if (problems.length > 0) {
		throw new PlatformError(
			"invalid-request",
			`The tasks and the manifest do not match (${problems.join("; ")}).`,
		);
	}
	return Object.freeze(tasks);
}

/** All tasks, with the categories of the manifest file as it is now. */
export function loadSuiteTasks(
	manifestText: string = readFileSync(MANIFEST_URL, "utf8"),
): readonly SuiteTask[] {
	return resolveSuiteTasks(SUITE_TASK_DEFINITIONS, parseManifest(manifestText));
}

/** The scripted model of a task. It never reaches a network. */
export function mockSuiteModel(task: Pick<SuiteTask, "script">, workspace: string): SuiteModel {
	return {
		model: createScenarioModel({ purpose: "chat", scenarios: task.script(workspace) }),
		entry: getModelEntry(defaultModelFor("mock", "mock", "chat")),
	};
}

type StreamPart =
	Awaited<ReturnType<LanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer Part>
		? Part
		: never;
type Usage = Awaited<ReturnType<LanguageModelV4["doGenerate"]>>["usage"];

interface RecordedStep {
	readonly toolCalls: { readonly name: string; readonly input: unknown }[];
	text: string;
}

/** A tool input arrives as the JSON text the model sent; broken text is kept as it is. */
function parseInput(input: string): unknown {
	try {
		return JSON.parse(input);
	} catch {
		return input;
	}
}

/**
 * Records every reply of the model. Recording at the model covers what the agents do not report:
 * the planning, answering and summarizing calls and their tokens, and the runs that take no observer.
 */
function recordModel(model: LanguageModelV4) {
	const steps: RecordedStep[] = [];
	let inputTokens = 0;
	let outputTokens = 0;
	const count = (usage: Usage) => {
		inputTokens += usage.inputTokens.total ?? 0;
		outputTokens += usage.outputTokens.total ?? 0;
	};
	const newStep = (): RecordedStep => {
		const step = { toolCalls: [], text: "" };
		steps.push(step);
		return step;
	};

	const recorded: LanguageModelV4 = {
		specificationVersion: "v4",
		provider: model.provider,
		modelId: model.modelId,
		supportedUrls: model.supportedUrls,
		async doGenerate(options) {
			const result = await model.doGenerate(options);
			const step = newStep();
			for (const part of result.content) {
				if (part.type === "text") step.text += part.text;
				if (part.type === "tool-call") {
					step.toolCalls.push({ name: part.toolName, input: parseInput(part.input) });
				}
			}
			count(result.usage);
			return result;
		},
		async doStream(options) {
			const result = await model.doStream(options);
			const step = newStep();
			const stream = result.stream.pipeThrough(
				new TransformStream<StreamPart, StreamPart>({
					transform(part, controller) {
						if (part.type === "text-delta") step.text += part.delta;
						if (part.type === "tool-call") {
							step.toolCalls.push({ name: part.toolName, input: parseInput(part.input) });
						}
						if (part.type === "finish") count(part.usage);
						controller.enqueue(part);
					},
				}),
			);
			return { ...result, stream };
		},
	};

	return {
		model: recorded,
		answered: () => steps.length > 0,
		usage: () => ({ inputTokens, outputTokens }),
		lastText: () => steps.findLast((step) => step.text !== "")?.text ?? "",
		transcript: (risks: Readonly<Record<string, ToolRisk>>): Transcript => ({
			steps: steps.map(({ toolCalls, text }) => ({
				toolCalls: toolCalls.map(({ name, input }) => ({
					name,
					input,
					risk: (Object.hasOwn(risks, name) ? risks[name] : undefined) ?? "destructive",
				})),
				text,
			})),
		}),
	};
}

export interface TaskExecutorOptions {
	/** The model of one trial. Unset: the task's own `mock` script. */
	readonly modelFor?: ((task: SuiteTask, workspace: string) => SuiteModel) | undefined;
	/** Times the trials and drives the time limits of the runs. */
	readonly clock?: Clock | undefined;
}

function isSuiteTask(task: EvalTask<unknown, unknown>): task is SuiteTask {
	return typeof (task as Partial<SuiteTask>).run === "function";
}

/** The `execute` of `runEvalSuite` for the tasks of this package. */
export function createTaskExecutor(options: TaskExecutorOptions = {}) {
	const clock = options.clock ?? systemClock;
	const modelFor = options.modelFor ?? mockSuiteModel;
	return async (
		task: EvalTask<unknown, unknown>,
		_trialIndex: number,
		signal: AbortSignal,
	): Promise<TrialResult<unknown>> => {
		if (!isSuiteTask(task)) {
			throw new PlatformError("invalid-request", `The task ${task.id} has no runner.`);
		}
		signal.throwIfAborted();
		const workspace = await mkdtemp(join(tmpdir(), "eval-trial-"));
		try {
			const chosen = modelFor(task, workspace);
			const recorder = recordModel(chosen.model);
			const startedAt = clock.now();
			let run: TaskRun<unknown>;
			try {
				run = await task.run(task.input, {
					model: recorder.model,
					entry: chosen.entry,
					workspace,
					clock,
					signal,
				});
			} catch (error) {
				// Tokens already spent have to reach the budget of the suite. Without a reply nothing was
				// spent, and the fault may be the set-up's: that is not reported as the agent's run.
				if (signal.aborted || !recorder.answered()) throw error;
				run = { state: null, stopReason: "error", toolRisks: {} };
			}
			return {
				transcript: recorder.transcript(run.toolRisks),
				outcome: { state: run.state, finalText: run.finalText ?? recorder.lastText() },
				durationMs: Math.max(0, clock.now() - startedAt),
				usage: recorder.usage(),
				stopReason: run.stopReason,
			};
		} finally {
			await rm(workspace, { recursive: true, force: true });
		}
	};
}
