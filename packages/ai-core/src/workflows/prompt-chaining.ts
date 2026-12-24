import { withSpan } from "../observability/span";

/** One stage of a prompt chain. `validate` returns the problems; an empty list is valid. */
export interface ChainStep {
	readonly name: string;
	run(input: unknown, signal: AbortSignal | undefined): Promise<unknown>;
	validate?(output: unknown): readonly string[];
}

export interface ChainStepRecord {
	readonly name: string;
	readonly output: unknown;
	readonly errors: readonly string[];
}

export type PromptChainResult =
	| {
			readonly status: "completed";
			readonly output: unknown;
			readonly steps: readonly ChainStepRecord[];
	  }
	| {
			readonly status: "failed";
			readonly failedStep: string;
			readonly errors: readonly string[];
			readonly steps: readonly ChainStepRecord[];
	  };

export interface PromptChainParams {
	readonly input: unknown;
	readonly steps: readonly ChainStep[];
	readonly signal?: AbortSignal | undefined;
}

/**
 * Runs the steps in order, feeding each output to the next step. The gate between steps
 * is code: when a step's `validate` reports problems, no later step runs and the result names the
 * failed step. A failed validation is a result, not an exception; an error thrown by a
 * step, including an abort, propagates unchanged.
 */
export async function runPromptChain(params: PromptChainParams): Promise<PromptChainResult> {
	return withSpan("workflow.prompt_chaining", { "workflow.steps": params.steps.length }, () =>
		runSteps(params),
	);
}

async function runSteps(params: PromptChainParams): Promise<PromptChainResult> {
	const { signal } = params;
	const records: ChainStepRecord[] = [];
	let current = params.input;
	for (const [position, step] of params.steps.entries()) {
		signal?.throwIfAborted();
		// The index, not `step.name`: a name is the caller's text, and attributes are always exported.
		const output = await withSpan(
			"workflow.prompt_chaining.step",
			{ "workflow.step.index": position + 1 },
			() => step.run(current, signal),
		);
		const errors = step.validate?.(output) ?? [];
		records.push({ name: step.name, output, errors });
		if (errors.length > 0) {
			return { status: "failed", failedStep: step.name, errors, steps: records };
		}
		current = output;
	}
	return { status: "completed", output: current, steps: records };
}
