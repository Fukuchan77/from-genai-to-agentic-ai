import type { JSONValue } from "ai";
import type { ModelPurpose } from "../models/types";
import type { LanguageModelV4CallOptions } from "./request-key";

/** How the call a request ends with came out: it ran, its approval was refused, or it failed. */
export type ScenarioToolResultKind = "success" | "denied" | "failed";

export interface ScenarioMatch {
	readonly lastUserTextIncludes?: string;
	readonly stepIndex?: number;
	readonly toolResultFor?: string;
	readonly toolResultKind?: ScenarioToolResultKind;
	readonly purpose?: ModelPurpose;
}

export interface ScenarioToolCall {
	readonly toolName: string;
	readonly input: JSONValue;
}

export interface ScenarioUsage {
	readonly inputTokens?: number;
	readonly outputTokens?: number;
	readonly cacheReadTokens?: number;
	readonly reasoningTokens?: number;
}

export interface ScenarioResponse {
	readonly text?: string;
	readonly reasoning?: string;
	readonly toolCalls?: readonly ScenarioToolCall[];
	readonly object?: JSONValue;
	readonly usage?: ScenarioUsage;
	readonly chunkSize?: number;
}

export interface ScenarioTurn {
	readonly match: ScenarioMatch;
	readonly respond: ScenarioResponse;
}

export interface ScenarioDefinition {
	readonly id: string;
	readonly turns: readonly ScenarioTurn[];
}

export interface ScenarioContext {
	readonly lastUserText: string;
	readonly stepIndex: number;
	readonly toolResultFor?: string;
	readonly toolResultKind?: ScenarioToolResultKind;
	readonly purpose: ModelPurpose;
}

export function defineScenario(scenario: ScenarioDefinition): ScenarioDefinition {
	return Object.freeze({
		...scenario,
		turns: Object.freeze(scenario.turns.map((turn) => Object.freeze(turn))),
	});
}

type PromptPart = Exclude<LanguageModelV4CallOptions["prompt"][number]["content"], string>[number];
type ToolResultOutput = Extract<PromptPart, { type: "tool-result" }>["output"];

/**
 * The SDK marks a refused approval and a call it could not make (an unknown tool, a bad input) by
 * the type of the output. A tool that ran and failed reports it in its own `{ ok: false }` outcome.
 */
function toolResultKindOf(output: ToolResultOutput): ScenarioToolResultKind {
	if (output.type === "execution-denied") return "denied";
	if (output.type === "error-text" || output.type === "error-json") return "failed";
	if (output.type !== "json") return "success";
	const { value } = output;
	return typeof value === "object" && value !== null && "ok" in value && value.ok === false
		? "failed"
		: "success";
}

export function deriveScenarioContext(
	params: LanguageModelV4CallOptions,
	purpose: ModelPurpose,
): ScenarioContext {
	let lastUserIndex = -1;
	let lastUserText = "";
	for (let index = 0; index < params.prompt.length; index += 1) {
		const message = params.prompt[index];
		if (message?.role !== "user") continue;
		lastUserIndex = index;
		lastUserText = message.content
			.filter((part) => part.type === "text")
			.map((part) => part.text)
			.join("");
	}
	const stepIndex = params.prompt
		.slice(lastUserIndex + 1)
		.filter((message) => message.role === "assistant").length;
	const trailing = params.prompt.at(-1);
	const lastResult =
		trailing?.role === "tool"
			? [...trailing.content].reverse().find((part) => part.type === "tool-result")
			: undefined;
	return {
		lastUserText,
		stepIndex,
		...(lastResult
			? {
					toolResultFor: lastResult.toolName,
					toolResultKind: toolResultKindOf(lastResult.output),
				}
			: {}),
		purpose,
	};
}

export function scenarioMatches(match: ScenarioMatch, context: ScenarioContext): boolean {
	return (
		(match.lastUserTextIncludes === undefined ||
			context.lastUserText.includes(match.lastUserTextIncludes)) &&
		(match.stepIndex === undefined || context.stepIndex === match.stepIndex) &&
		(match.toolResultFor === undefined || context.toolResultFor === match.toolResultFor) &&
		(match.toolResultKind === undefined || context.toolResultKind === match.toolResultKind) &&
		(match.purpose === undefined || context.purpose === match.purpose)
	);
}
