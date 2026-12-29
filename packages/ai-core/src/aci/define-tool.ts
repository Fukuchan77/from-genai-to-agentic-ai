import { jsonSchema, type Tool, type ToolExecutionOptions, tool, zodSchema } from "ai";
import { z } from "zod";
import { EXTERNAL_CONTENT_KINDS } from "../agents/observer";
import { ConfigError } from "../config/load";
import { PlatformError } from "../errors";
import { raceWithAbort } from "../ports/abort";
import {
	checkDescription,
	checkJsonSchemaDescription,
	type JsonSchemaNode,
} from "./description-check";
import { classifyToolError } from "./fatal";
import { formatInputGuide } from "./input-guide";
import {
	type AciTool,
	type AciToolContext,
	type AciToolDefinition,
	TOOL_RISKS,
	type ToolFailure,
	type ToolOutcome,
	type ToolRuntime,
} from "./types";

const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u;

const DEFINED_TOOLS_KEY = Symbol.for("@platform/ai-core/aci/defined-tools");

/**
 * Every object `defineAciTool` returned. It is kept on `globalThis`, not in a module variable:
 * Next.js bundles a page and a Route Handler separately, so one process can hold several copies of
 * this module, and a tool defined by one copy (a registry built while rendering a page) must be
 * accepted by the others (the `buildToolSet` of a route).
 *
 * What is guaranteed: the holder is installed non-writable, non-configurable and non-enumerable,
 * so it cannot be replaced or deleted after the first copy loads, and a copy that finds a value
 * which is not a real `WeakSet` throws instead of replacing it. What is not guaranteed: the key is
 * `Symbol.for`, so code that runs in the process can still call `add` on the shared set (or install
 * its own holder before any copy loads, if it is a genuine `WeakSet`) and register a look-alike
 * without the `defineAciTool` checks. Code already in the process is trusted; `buildToolSet` still
 * re-checks `risk`.
 */
const definedTools = sharedWeakSet(DEFINED_TOOLS_KEY, "ツールの登録簿");

const BUILT_RUNTIMES_KEY = Symbol.for("@platform/ai-core/aci/built-runtimes");

/**
 * The runtimes `buildToolSet` made for itself, kept like `definedTools` on `globalThis` for the
 * same reason: a tool defined by one copy of this module can be built by another copy's
 * `buildToolSet`, and both copies must see the same marks. `toTool` converts a `write` or
 * `destructive` tool only for a runtime in this set.
 */
const builtRuntimes = sharedWeakSet(BUILT_RUNTIMES_KEY, "ツール集合の組み立ての印の登録簿");

function sharedWeakSet(key: symbol, label: string): WeakSet<object> {
	const holder = globalThis as Record<symbol, unknown>;
	const existing = holder[key];
	if (existing !== undefined) {
		if (Object.prototype.toString.call(existing) !== "[object WeakSet]") {
			throw new ConfigError(
				`${label}（globalThis の ${key.description}）が WeakSet ではありません。別のコードが差し替えた可能性があるため、処理を中止します。`,
			);
		}
		return existing as WeakSet<object>;
	}
	const created = new WeakSet<object>();
	Object.defineProperty(globalThis, key, {
		value: created,
		writable: false,
		configurable: false,
		enumerable: false,
	});
	return created;
}

/**
 * Internal to `buildToolSet`; `aci/index.ts` does not export it. Returns a copy of `runtime` that
 * `toTool` accepts for a `write` or `destructive` tool. The copy exists only inside the tool set
 * being built, so no caller holds a runtime that carries the mark.
 */
export function sealRuntimeForToolSet(runtime: ToolRuntime): ToolRuntime {
	const sealed = Object.freeze({ ...runtime });
	builtRuntimes.add(sealed);
	return sealed;
}

/**
 * True only for an object returned by `defineAciTool`; copies and hand-built look-alikes are
 * false. `buildToolSet` uses it so the name check, timeout and `ToolOutcome` conversion cannot be
 * bypassed.
 */
export function isDefinedAciTool(value: object): boolean {
	return definedTools.has(value);
}
const TIMEOUT_NEXT_ACTION = "入力を小さくして再試行するか、ツールを使わずに回答してください。";
const FAILURE_NEXT_ACTION = "入力を見直して再試行するか、ツールを使わずに回答してください。";
const FATAL_NEXT_ACTION =
	"この実行は終了します。再試行せず、ツールを呼び出さずに回答を終えてください。";

/**
 * A failure a tool reports on purpose. Its `summary` and `nextAction` are shown to the model
 * as they are, so they must not contain secrets or raw tool arguments.
 */
export class ToolExecutionError extends Error {
	readonly summary: string;
	readonly nextAction: string | undefined;

	constructor(summary: string, options: { readonly nextAction?: string } = {}) {
		super(summary);
		this.name = "ToolExecutionError";
		this.summary = summary;
		this.nextAction = options.nextAction;
	}
}

function isPositiveInteger(value: number): boolean {
	return Number.isSafeInteger(value) && value > 0;
}

/** A tool's own limit can only shorten the configured limit. */
export function effectiveToolTimeoutMs(
	definitionTimeoutMs: number | undefined,
	runtimeTimeoutMs: number,
): number {
	return Math.min(definitionTimeoutMs ?? runtimeTimeoutMs, runtimeTimeoutMs);
}

/** Follows a local `$ref` (`#/definitions/x`) to the node it names. */
function resolveLocalRef(root: JsonSchemaNode, node: JsonSchemaNode): JsonSchemaNode | undefined {
	let current: JsonSchemaNode | undefined = node;
	for (let hops = 0; current?.$ref !== undefined; hops += 1) {
		if (hops >= 8 || !current.$ref.startsWith("#/")) return undefined;
		let target: unknown = root;
		for (const segment of current.$ref.slice(2).split("/")) {
			const key = segment.replace(/~1/gu, "/").replace(/~0/gu, "~");
			if (typeof target !== "object" || target === null || !Object.hasOwn(target, key)) {
				return undefined;
			}
			target = Object.getOwnPropertyDescriptor(target, key)?.value;
		}
		current =
			typeof target === "object" && target !== null ? (target as JsonSchemaNode) : undefined;
	}
	return current;
}

/** True when every value the node allows is a string or null (a string field, possibly optional). */
function isTextNode(root: JsonSchemaNode, node: JsonSchemaNode | undefined): boolean {
	const resolved = node === undefined ? undefined : resolveLocalRef(root, node);
	if (resolved === undefined) return false;
	const members = resolved.anyOf ?? resolved.oneOf;
	if (members !== undefined) {
		return members.length > 0 && members.every((member) => isTextNode(root, member));
	}
	const type = resolved.type;
	if (type === "string") return true;
	if (type === "null") return true;
	return (
		Array.isArray(type) && type.length > 0 && type.every((t) => t === "string" || t === "null")
	);
}

/** The JSON Schema of the input, as the model receives it, so the field check sees what it sees. */
function inputJsonSchema<INPUT, OUTPUT>(
	definition: AciToolDefinition<INPUT, OUTPUT>,
): JsonSchemaNode {
	return (
		definition.externalInputSchema ??
		(z.toJSONSchema(definition.inputSchema, {
			io: "input",
			target: "draft-7",
			reused: "inline",
		}) as JsonSchemaNode)
	);
}

function assertValidDeclarations<INPUT, OUTPUT>(
	definition: AciToolDefinition<INPUT, OUTPUT>,
): void {
	const { externalContent, outboundTextFields } = definition;
	if (
		externalContent !== undefined &&
		!(EXTERNAL_CONTENT_KINDS as readonly string[]).includes(externalContent)
	) {
		throw new ConfigError(
			`ツール「${definition.name}」の externalContent「${String(externalContent)}」は ${EXTERNAL_CONTENT_KINDS.join(" / ")} のいずれかにしてください。`,
		);
	}
	if (outboundTextFields === undefined) return;
	if (!Array.isArray(outboundTextFields)) {
		throw new ConfigError(
			`ツール「${definition.name}」の outboundTextFields は欄の名前の配列にしてください。`,
		);
	}
	const root = inputJsonSchema(definition);
	const properties = resolveLocalRef(root, root)?.properties ?? {};
	for (const field of outboundTextFields) {
		if (!Object.hasOwn(properties, field)) {
			throw new ConfigError(
				`ツール「${definition.name}」の outboundTextFields「${field}」が入力スキーマにありません。`,
			);
		}
		if (!isTextNode(root, properties[field])) {
			throw new ConfigError(
				`ツール「${definition.name}」の outboundTextFields「${field}」は文字列の欄にしてください。`,
			);
		}
	}
}

function assertValidDefinition<INPUT, OUTPUT>(definition: AciToolDefinition<INPUT, OUTPUT>): void {
	if (!TOOL_NAME.test(definition.name)) {
		throw new ConfigError(
			`ツール名「${definition.name}」は英字で始まる64文字以内の英数字・_・- にしてください。`,
		);
	}
	if (!(TOOL_RISKS as readonly string[]).includes(definition.risk)) {
		throw new ConfigError(
			`ツール「${definition.name}」のリスク区分は ${TOOL_RISKS.join(" / ")} のいずれかにしてください。`,
		);
	}
	if (definition.timeoutMs !== undefined && !isPositiveInteger(definition.timeoutMs)) {
		throw new ConfigError(`ツール「${definition.name}」の timeoutMs は正の整数にしてください。`);
	}
	const issues =
		definition.externalInputSchema === undefined
			? checkDescription(definition.description, definition.inputSchema)
			: checkJsonSchemaDescription(definition.description, definition.externalInputSchema);
	if (issues.length > 0) {
		throw new ConfigError(
			`ツール「${definition.name}」の説明文が規約を満たしていません: ${issues.map((issue) => issue.message).join(" ")}`,
		);
	}
	assertValidDeclarations(definition);
}

/**
 * The AI SDK's own JSON Schema for the Zod schema (so the request sent to the model, and every
 * recorded cassette key, is unchanged), with a validation failure that carries the fix guide
 * instead of Zod's raw issue dump. The SDK still prefixes `Invalid input for tool <name>:`.
 */
function guidedInputSchema<INPUT>(inputSchema: z.ZodType<INPUT>) {
	const base = zodSchema(inputSchema);
	return jsonSchema<INPUT>(() => base.jsonSchema, {
		validate: async (value) => {
			const result = await base.validate?.(value);
			if (result === undefined || result.success) {
				return result ?? { success: true, value: value as INPUT };
			}
			return {
				success: false,
				error: new Error(formatInputGuide(result.error as z.ZodError, inputSchema)),
			};
		},
	});
}

/**
 * The JSON Schema an MCP server sent, shown to the model unchanged. A failed validation carries the
 * same fix guide as `guidedInputSchema`.
 */
function externalGuidedSchema<INPUT>(external: JsonSchemaNode, inputSchema: z.ZodType<INPUT>) {
	return jsonSchema<INPUT>(external as unknown as Parameters<typeof jsonSchema>[0], {
		validate: async (value) => {
			const result = await inputSchema.safeParseAsync(value);
			return result.success
				? { success: true, value: result.data }
				: { success: false, error: new Error(formatInputGuide(result.error, inputSchema)) };
		},
	});
}

export function assertValidToolRuntime(runtime: ToolRuntime): void {
	if (!isPositiveInteger(runtime.toolTimeoutMs)) {
		throw new ConfigError("ツールの時間上限（AGENT_TOOL_TIMEOUT_MS）は正の整数にしてください。");
	}
	if (runtime.mode !== undefined && runtime.mode !== "normal" && runtime.mode !== "read-only") {
		throw new ConfigError("runtime.mode は normal か read-only にしてください。");
	}
	if (runtime.gate !== undefined && typeof runtime.gate.approvalIdOf !== "function") {
		throw new ConfigError("runtime.gate は承認 ID を引ける承認ゲートのハンドルにしてください。");
	}
}

function failureFrom(name: string, error: unknown, runtime: ToolRuntime): ToolFailure {
	if (error instanceof ToolExecutionError) {
		return {
			kind: "recoverable",
			summary: error.summary,
			...(error.nextAction === undefined ? {} : { nextAction: error.nextAction }),
		};
	}
	const classified = classifyToolError(error);
	if (classified.kind === "fatal") {
		// Without a latch the error is only reported, which is M1's behaviour (every error recoverable).
		runtime.fatal?.trip(classified.error);
		return {
			kind: "recoverable",
			summary: classified.error.learnerMessage,
			nextAction: runtime.fatal === undefined ? FAILURE_NEXT_ACTION : FATAL_NEXT_ACTION,
		};
	}
	if (error instanceof PlatformError) {
		// PlatformError messages are learner-facing Japanese text without secrets by convention.
		return { kind: "recoverable", summary: error.message, nextAction: FAILURE_NEXT_ACTION };
	}
	const errorName = error instanceof Error ? error.name : typeof error;
	return {
		kind: "recoverable",
		summary: `ツール「${name}」の実行に失敗しました（${errorName}）。`,
		nextAction: FAILURE_NEXT_ACTION,
	};
}

/** The calls whose `runIrreversible` work has begun, keyed by the context their tool was given. */
const irreversible = new WeakSet<AciToolContext>();

/**
 * Runs the part of a tool that cannot be taken back, such as sending a message. When the call was
 * already stopped or timed out it throws and `work` never starts. Once `work` has started, neither
 * the time limit nor a stop ends the call: the tool reports what really happened, so a message that
 * was sent is never reported as a timeout that invites a retry. Nothing else bounds the wait, so
 * keep `work` to the one operation. Pass the context `execute` received, not a copy.
 */
export function runIrreversible<T>(context: AciToolContext, work: () => Promise<T>): Promise<T> {
	context.abortSignal.throwIfAborted();
	irreversible.add(context);
	return work();
}

async function executeWithGuards<INPUT, OUTPUT>(
	definition: AciToolDefinition<INPUT, OUTPUT>,
	runtime: ToolRuntime,
	timeoutMs: number,
	input: INPUT,
	options: ToolExecutionOptions<unknown>,
): Promise<ToolOutcome<OUTPUT>> {
	const callerSignal = options.abortSignal;
	if (callerSignal?.aborted) throw callerSignal.reason;

	const timeoutSignal = runtime.clock.timeoutSignal(timeoutMs);
	const abortSignal = callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal;
	let context: AciToolContext | undefined;
	const execution = Promise.resolve().then(() => {
		// Set only for a call that ran after the learner approved it.
		const approvalId = runtime.gate?.approvalIdOf(options.toolCallId);
		context = {
			abortSignal,
			clock: runtime.clock,
			toolCallId: options.toolCallId,
			...(approvalId === undefined ? {} : { approvalId }),
		};
		return definition.execute(input, context);
	});
	try {
		return { ok: true, data: await raceWithAbort(execution, abortSignal) };
	} catch (error) {
		if (abortSignal.aborted) {
			if (context !== undefined && irreversible.has(context)) {
				try {
					return { ok: true, data: await execution };
				} catch (failure) {
					return { ok: false, failure: failureFrom(definition.name, failure, runtime) };
				}
			}
			// The first signal to abort decides: a learner's stop propagates, a timeout becomes a result.
			if (timeoutSignal.aborted && abortSignal.reason === timeoutSignal.reason) {
				return {
					ok: false,
					failure: {
						kind: "timeout",
						summary: `ツール「${definition.name}」が時間上限（${timeoutMs} ミリ秒）内に完了しませんでした。`,
						nextAction: TIMEOUT_NEXT_ACTION,
					},
				};
			}
			throw abortSignal.reason;
		}
		return { ok: false, failure: failureFrom(definition.name, error, runtime) };
	}
}

/**
 * Defines a tool with a required risk class. Conversion to an AI SDK `Tool` happens later with a
 * `ToolRuntime`, which supplies the clock and the configured timeout.
 *
 * Declared as a const arrow function: the `tool-risk-declared` repo rule treats every
 * `defineAciTool(` / `defineAciTool<...>(` token sequence as a call, a function declaration included.
 */
export const defineAciTool = <INPUT, OUTPUT>(
	definition: AciToolDefinition<INPUT, OUTPUT>,
): AciTool<INPUT, OUTPUT> => {
	assertValidDefinition(definition);
	const aciTool = Object.freeze({
		name: definition.name,
		description: definition.description,
		inputSchema: definition.inputSchema,
		risk: definition.risk,
		timeoutMs: definition.timeoutMs,
		requiredFeature: definition.requiredFeature,
		externalContent: definition.externalContent,
		outboundTextFields:
			definition.outboundTextFields === undefined
				? undefined
				: Object.freeze([...definition.outboundTextFields]),
		toTool(runtime: ToolRuntime): Tool<INPUT, ToolOutcome<OUTPUT>> {
			assertValidToolRuntime(runtime);
			// A tool that changes something is converted only inside `buildToolSet`, where the risk gate
			// and the read-only mode have been applied.
			if (definition.risk !== "read-only" && !builtRuntimes.has(runtime)) {
				throw new ConfigError(
					`ツール「${definition.name}」のリスク区分は ${definition.risk} です。write / destructive のツールは buildToolSet を通してだけ変換できます。`,
				);
			}
			const timeoutMs = effectiveToolTimeoutMs(definition.timeoutMs, runtime.toolTimeoutMs);
			return tool({
				description: definition.description,
				inputSchema:
					definition.externalInputSchema === undefined
						? guidedInputSchema(definition.inputSchema)
						: externalGuidedSchema(definition.externalInputSchema, definition.inputSchema),
				execute: (input, options) =>
					executeWithGuards(definition, runtime, timeoutMs, input, options),
			});
		},
	});
	definedTools.add(aciTool);
	// The brand is type-only; `definedTools` is the run-time proof of origin.
	return aciTool as typeof aciTool & AciTool<INPUT, OUTPUT>;
};
