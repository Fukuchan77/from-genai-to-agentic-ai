import type { RunObserver } from "../agents/guarded-agent";
import type { StepView } from "../agents/observer";
import { PlatformError } from "../errors";
import type { TranscriptStep, Trial } from "./types";

/** The parts of a `Trial` that come from watching the run. */
export type TranscriptRecord = Pick<Trial<unknown>, "transcript" | "usage" | "stopReason">;

/**
 * Watches one run; use a new one for every trial. Each call the agent attempted is recorded, so
 * one that failed or was never executed is in the transcript too: its input can then be the raw
 * text the model sent, and a tool name the model made up carries the risk `destructive`. A step
 * that had not finished when the run broke off is not in it.
 */
export interface TranscriptObserver extends RunObserver {
	onStepEnd(step: StepView): void;
	/**
	 * The record of the finished run. Throws `PlatformError` before the run has ended (there is no
	 * stop reason to report yet), and when the observer was given more than one run.
	 */
	result(): TranscriptRecord;
}

const UNCOPYABLE_INPUT = "[uncopyable input]";

/** A schema can turn an argument into something uncopyable; the call is recorded without it. */
function copyInput(input: unknown): unknown {
	try {
		return structuredClone(input);
	} catch {
		return UNCOPYABLE_INPUT;
	}
}

function copyStep({ toolCalls, text }: StepView): TranscriptStep {
	const calls = toolCalls.map(({ name, input, risk }) =>
		Object.freeze({ name, input: copyInput(input), risk }),
	);
	return Object.freeze({ toolCalls: Object.freeze(calls), text });
}

export function createTranscriptObserver(): TranscriptObserver {
	const steps: TranscriptStep[] = [];
	let record: TranscriptRecord | undefined;
	let reused = false;

	return Object.freeze<TranscriptObserver>({
		onStepEnd(step) {
			if (record === undefined) steps.push(copyStep(step));
			else reused = true;
		},
		onRunEnd({ stopReason, totalTokens }) {
			if (record !== undefined) {
				reused = true;
				return;
			}
			record = Object.freeze({
				transcript: Object.freeze({ steps: Object.freeze([...steps]) }),
				usage: Object.freeze({ inputTokens: totalTokens.input, outputTokens: totalTokens.output }),
				stopReason,
			});
		},
		result() {
			// An agent swallows what an observer throws, so misuse is reported here, to the reader.
			if (record === undefined || reused) {
				throw new PlatformError(
					"invalid-request",
					reused
						? "A transcript observer records one run; create a new one for every trial."
						: "The transcript cannot be read before the run has ended.",
				);
			}
			return record;
		},
	});
}
