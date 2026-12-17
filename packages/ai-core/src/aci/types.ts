import type { Tool, ToolSet } from "ai";
import type { z } from "zod";
import type { ExternalContentKind } from "../agents/observer";
import type { FeatureId, RequiredEnvVariable } from "../config/feature-requirements";
import type { ToolOutputStore } from "../context/disclosure";
import type { Clock } from "../ports/clock";
import type { RunSafety } from "../safety/external-content";
import type { JsonSchemaNode } from "./description-check";
import type { FatalLatch } from "./fatal";

/**
 * Risk class of a tool. A `write` or `destructive` tool is registered only in a tool set whose
 * runtime has an approval gate; without one, `buildToolSet` refuses it.
 */
export const TOOL_RISKS = ["read-only", "write", "destructive"] as const;
export type ToolRisk = (typeof TOOL_RISKS)[number];

/** Failure classes shared with 003. M1 produces only `recoverable` and `timeout`. */
export type ToolFailureKind = "recoverable" | "fatal" | "timeout";

export interface ToolFailure {
	readonly kind: ToolFailureKind;
	/** Learner-facing summary. Never contains secrets, raw tool arguments or stack traces. */
	readonly summary: string;
	readonly nextAction?: string | undefined;
}

/** The value a converted tool returns to the model. */
export type ToolOutcome<T> =
	| { readonly ok: true; readonly data: T }
	| { readonly ok: false; readonly failure: ToolFailure };

/**
 * The part of a run's approval gate that tools read: the approval a learner gave for a tool call.
 * The approval gate's handle satisfies it.
 */
export interface ApprovalGateHandle {
	/** The id of the approval this run consumed for `toolCallId`, or `undefined` when it has none. */
	approvalIdOf(toolCallId: string): string | undefined;
}

/** Per-run settings every converted tool receives. */
export interface ToolRuntime {
	readonly clock: Clock;
	/** Upper bound for one tool execution, from `AGENT_TOOL_TIMEOUT_MS`. */
	readonly toolTimeoutMs: number;
	/**
	 * This run's fatal-error latch. Omit it to keep M1's behaviour, where every tool error is
	 * recoverable and the loop continues.
	 */
	readonly fatal?: FatalLatch | undefined;
	/** The run's approval gate. A `write` or `destructive` tool is accepted only when it is set. */
	readonly gate?: ApprovalGateHandle | undefined;
	/** `read-only` leaves `write` and `destructive` tools out of the tool set. Default `normal`. */
	readonly mode?: "normal" | "read-only" | undefined;
	/** Watches the external content the run takes in. Set it for a tool that declares `externalContent`. */
	readonly safety?: RunSafety | undefined;
	/** Keeps a large output whole and sends the model a preview of at most `maxTokens`. */
	readonly disclosure?: { readonly maxTokens: number; readonly store: ToolOutputStore } | undefined;
}

export interface AciToolContext {
	/** Aborts when the caller aborts or the effective tool timeout elapses. */
	readonly abortSignal: AbortSignal;
	readonly clock: Clock;
	readonly toolCallId: string;
	/** Set only when the call ran after a learner's approval; it is the approval's id. */
	readonly approvalId?: string | undefined;
}

export interface AciToolDefinition<INPUT, OUTPUT> {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: z.ZodType<INPUT>;
	/**
	 * Set for a tool whose input is described by a JSON Schema from outside, such as an MCP server's.
	 *The model receives this schema as it is, the description check reads it with
	 * `checkJsonSchemaDescription`, and `inputSchema` only validates the input before the call (the
	 * server validates it again).
	 */
	readonly externalInputSchema?: JsonSchemaNode | undefined;
	readonly risk: ToolRisk;
	/** Can only shorten `ToolRuntime.toolTimeoutMs`, never extend it. */
	readonly timeoutMs?: number | undefined;
	/** Feature whose environment variables must be set for the tool to be registered. */
	readonly requiredFeature?: FeatureId | undefined;
	/** What the tool's output is, when it is content from outside (a page, a file, a server's reply). */
	readonly externalContent?: ExternalContentKind | undefined;
	/**
	 * Input fields whose text leaves the system or is shown to a person. They must be string fields
	 * of the input schema; they are checked before the tool asks for approval.
	 */
	readonly outboundTextFields?: readonly string[] | undefined;
	execute(input: INPUT, context: AciToolContext): Promise<OUTPUT> | OUTPUT;
}

declare const aciToolBrand: unique symbol;

interface AciToolMetadata {
	/**
	 * Type-level mark that only `defineAciTool` adds, so a hand-built object is a type error where an
	 * `AciTool` is required. `buildToolSet` also checks the origin at run time (W3 review L12).
	 */
	readonly [aciToolBrand]: true;
	readonly name: string;
	readonly description: string;
	/** The Zod schema the tool was defined with (the model receives its JSON Schema). */
	readonly inputSchema: z.ZodType;
	readonly risk: ToolRisk;
	readonly timeoutMs: number | undefined;
	readonly requiredFeature: FeatureId | undefined;
	readonly externalContent: ExternalContentKind | undefined;
	readonly outboundTextFields: readonly string[] | undefined;
}

/** A tool that is not yet an AI SDK `Tool`; `toTool` converts it with a `ToolRuntime`. */
export interface AciTool<INPUT, OUTPUT> extends AciToolMetadata {
	toTool(runtime: ToolRuntime): Tool<INPUT, ToolOutcome<OUTPUT>>;
}

/**
 * An `AciTool` of any input and output type. `Tool<INPUT>` is invariant in `INPUT`, so a list of
 * differently typed tools (`buildToolSet`'s argument) needs this erased form.
 */
export interface AnyAciTool extends AciToolMetadata {
	toTool(runtime: ToolRuntime): Tool;
}

/**
 * Which features are usable in this process. A tool with a `requiredFeature` is registered
 * only when the value for that feature is `true`.
 */
export type ToolAvailability = Readonly<Partial<Record<FeatureId, boolean>>>;

export interface DisabledTool {
	readonly name: string;
	readonly reason: string;
	readonly requiredEnv: readonly RequiredEnvVariable[];
}

declare const guardedToolSetBrand: unique symbol;

/**
 * A `ToolSet` that passed the risk check of `buildToolSet`. The brand symbol is not exported,
 * so only `buildToolSet` can produce one; a raw `ToolSet` is a type error where this is required.
 */
export type GuardedToolSet<TOOLS extends ToolSet = ToolSet> = TOOLS & {
	readonly [guardedToolSetBrand]: true;
};

export interface BuiltToolSet {
	readonly tools: GuardedToolSet;
	readonly disabled: readonly DisabledTool[];
}
