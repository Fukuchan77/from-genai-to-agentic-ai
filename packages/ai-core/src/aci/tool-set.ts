import type { Tool, ToolSet } from "ai";
import { FEATURE_REQUIREMENTS } from "../config/feature-requirements";
import { ConfigError, type PlatformConfig } from "../config/load";
import { discloseToolOutput, type ToolOutputStore } from "../context/disclosure";
import { READ_TOOL_OUTPUT_TOOL_NAME, type ToolOutputOrigin } from "../context/tool-output-store";
import { wrapExternalContent } from "../safety/external-content";
import { inspectText, type RemovedKind } from "../safety/sanitize";
import { assertValidToolRuntime, isDefinedAciTool, sealRuntimeForToolSet } from "./define-tool";
import type { FatalLatch } from "./fatal";
import type {
	AnyAciTool,
	ApprovalGateHandle,
	BuiltToolSet,
	DisabledTool,
	GuardedToolSet,
	ToolAvailability,
	ToolRisk,
	ToolRuntime,
} from "./types";

const DISABLED_REASON = "必要な設定が未設定のため、このツールは無効です。";
const READ_ONLY_MODE_REASON = "read-only-mode";

/** The accessors' names on a tool set; no tool may take them. */
const RISK_OF = "riskOf";
const INSPECT_INPUT = "inspectInput";

/**
 * A tool set that also says how risky each registered tool is and which disallowed values an
 * input holds in the fields the tool sends out. The accessors are not enumerable, so the AI SDK,
 * which lists a set by its keys, never sees them as tools.
 */
export type RiskAwareToolSet = GuardedToolSet & {
	/** The risk class of a registered tool. Throws for a name that is not registered. */
	riskOf(toolName: string): ToolRisk;
	/**
	 * The kinds of disallowed values (script, HTML tag, executable link) that `input` holds in the
	 * tool's `outboundTextFields`; empty when it holds none. Only reads the input. Throws for a name
	 * that is not registered.
	 */
	inspectInput(toolName: string, input: unknown): readonly RemovedKind[];
};

/**
 * Narrows a tool set `buildToolSet` made to the one that answers `riskOf`. The declared type of
 * `buildToolSet`'s result stays `GuardedToolSet`, because an agent's type depends on its tool
 * set's type and the existing callers build `GuardedAgent<ToolSet>`.
 */
export function asRiskAware(tools: GuardedToolSet): RiskAwareToolSet {
	const candidate = tools as Partial<RiskAwareToolSet>;
	if (typeof candidate.riskOf !== "function" || typeof candidate.inspectInput !== "function") {
		throw new ConfigError(
			"このツール集合は buildToolSet で組み立てられていないため、リスク区分と入力の検査を答えられません。",
		);
	}
	return tools as RiskAwareToolSet;
}

/**
 * A `write` or `destructive` tool is accepted only with an approval gate on the runtime. In
 * read-only mode such a tool never reaches the model, so it needs no gate and is only listed as
 * disabled.
 *
 * A tool that declares `externalContent` is accepted only with a run safety, even when it is then
 * left out as disabled: a caller that forgot the safety must fail whatever the configuration is.
 */
function assertRegistrable(tools: readonly AnyAciTool[], runtime: ToolRuntime): void {
	const names = new Set<string>();
	for (const aciTool of tools) {
		if (!isDefinedAciTool(aciTool)) {
			throw new ConfigError(
				`ツール「${String(aciTool.name)}」は defineAciTool で定義されていません。ツールは defineAciTool で定義してください。`,
			);
		}
		if (aciTool.name === RISK_OF || aciTool.name === INSPECT_INPUT) {
			throw new ConfigError(
				`ツール名「${aciTool.name}」は、ツール集合が答える関数の名前なので使えません。`,
			);
		}
		if (
			aciTool.risk !== "read-only" &&
			runtime.gate === undefined &&
			runtime.mode !== "read-only"
		) {
			throw new ConfigError(
				`ツール「${aciTool.name}」のリスク区分は ${aciTool.risk} です。write / destructive のツールは runtime.gate（承認ゲート）があるときだけ登録できます。`,
			);
		}
		if (aciTool.externalContent !== undefined && runtime.safety === undefined) {
			throw new ConfigError(
				`ツール「${aciTool.name}」は外部コンテンツ（${aciTool.externalContent}）を返します。runtime.safety（createRunSafety）がなければ登録できません。`,
			);
		}
		if (names.has(aciTool.name)) {
			throw new ConfigError(`ツール名「${aciTool.name}」が重複しています。`);
		}
		names.add(aciTool.name);
	}
}

// Module-level on purpose, so it is per module copy (unlike the defined-tool set, which is shared
// through globalThis). It is safe only while `buildToolSet` and `createGuardedAgent` run in the
// same copy, which holds today: both are called from one Route Handler. A tool set that crossed
// bundles would make `fatalLatchOf` return `undefined` (no latch, so is lost).
const latchOfToolSet = new WeakMap<object, FatalLatch>();

/**
 * The latch a tool set was built with (`runtime.fatal`), so `createGuardedAgent` reads the same
 * instance instead of taking it a second time from the caller.
 */
export function fatalLatchOf(tools: GuardedToolSet): FatalLatch | undefined {
	return latchOfToolSet.get(tools);
}

// Per module copy, like `latchOfToolSet`.
const gateOfToolSet = new WeakMap<object, ApprovalGateHandle>();

/**
 * The approval gate handle a tool set was built with (`runtime.gate`), so `createGuardedAgent` can
 * check that the approval it is given belongs to the same gate and run instead of trusting the caller.
 */
export function gateHandleOf(tools: GuardedToolSet): ApprovalGateHandle | undefined {
	return gateOfToolSet.get(tools);
}

const LATCH_REFUSAL_SUMMARY =
	"致命的なエラーが起きたため、この実行は終了します。このツールは実行されませんでした。";
const LATCH_REFUSAL_NEXT_ACTION =
	"ツールを呼び出さず、これまでの結果と起きたことを説明して回答を終えてください。";

/**
 * Once the run's latch is tripped no tool body runs again: the call returns a refusal result
 * instead. A call that already started is not interrupted (its result is dropped with the run).
 */
function refuseAfterLatch(
	registered: Tool,
	latch: FatalLatch,
	queue: { tail: Promise<unknown> },
): Tool {
	const run = registered.execute;
	if (run === undefined) return registered;
	const refusal = {
		ok: false,
		failure: {
			kind: "recoverable",
			summary: LATCH_REFUSAL_SUMMARY,
			nextAction: LATCH_REFUSAL_NEXT_ACTION,
		},
	};
	return {
		...registered,
		// Calls of one step start together, so a plain check would let a sibling run before the
		// failing call has tripped the latch. Calls therefore run one after another (a run with a
		// latch trades the step's parallelism for "nothing runs after a fatal error").
		execute: (input, options) => {
			const result = queue.tail.then(async () =>
				latch.error === undefined ? await run(input, options) : refusal,
			);
			queue.tail = result.catch(() => undefined);
			return result;
		},
	} as Tool;
}

/** What a tool's `toModelOutput` returns: the content the model is given for a result. */
type ToolResultOutput = Awaited<ReturnType<NonNullable<Tool["toModelOutput"]>>>;

type DisclosureConfig = NonNullable<ToolRuntime["disclosure"]>;

/** A store that can remember which external source an output came from. */
type OriginAwareStore = ToolOutputStore & {
	forOrigin(origin: ToolOutputOrigin): ToolOutputStore;
};

function isPositiveInteger(value: unknown): boolean {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** Checks the run's safety and disclosure settings once, so a bad one fails at build time. */
function assertValidSafetyRuntime(runtime: ToolRuntime): void {
	const { safety, disclosure } = runtime;
	if (safety !== undefined && typeof safety.ingest !== "function") {
		throw new ConfigError("runtime.safety は ingest を持つ RunSafety にしてください。");
	}
	if (disclosure === undefined) return;
	if (!isPositiveInteger(disclosure.maxTokens)) {
		throw new ConfigError("runtime.disclosure.maxTokens は正の整数にしてください。");
	}
	if (typeof disclosure.store?.put !== "function") {
		throw new ConfigError("runtime.disclosure.store は put を持つ出力のストアにしてください。");
	}
}

/** The output as text, the way a reader of the model's prompt would see it; cycles do not throw. */
function serializeOutput(value: unknown): string {
	if (typeof value === "string") return value;
	const ancestors: unknown[] = [];
	try {
		return (
			JSON.stringify(value, function (this: unknown, _key: string, item: unknown) {
				if (typeof item === "bigint") return item.toString();
				if (typeof item !== "object" || item === null) return item;
				while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) ancestors.pop();
				if (ancestors.includes(item)) return "[Circular]";
				ancestors.push(item);
				return item;
			}) ?? "null"
		);
	} catch {
		return "[unserializable output]";
	}
}

/** What the SDK sends for a tool without `toModelOutput`: a string as text, anything else as JSON. */
function defaultModelOutput(output: unknown): ToolResultOutput {
	if (typeof output === "string") return { type: "text", value: output };
	const serialized = JSON.stringify(output);
	return {
		type: "json",
		value: serialized === undefined ? null : (JSON.parse(serialized) as never),
	};
}

function isSuccessfulOutcome(output: unknown): output is { ok: true; data: unknown } {
	return (
		typeof output === "object" &&
		output !== null &&
		(output as { ok?: unknown }).ok === true &&
		"data" in output
	);
}

type SettledModelOutput =
	| { readonly ok: true; readonly value: ToolResultOutput }
	| { readonly ok: false; readonly error: unknown };

/**
 * Gives a tool the `toModelOutput` that decides what the model receives, while the tool's own
 * result (what the UI shows and the stream carries) stays the structured `{ ok, data }`. The
 * order is fixed: the whole output is checked and taken into the run first (so the check sees
 * what a cut would hide), then disclosure keeps a large output whole and cuts a preview, then the
 * preview is delimited as a unit, so a cut can never remove the closing tag. A failure result is
 * the tool's own text and goes through unchanged.
 *
 * The SDK may ask for the same call's output many times (once per step that carries it in the
 * prompt). The first answer for a call is kept and given again, so the log, the warnings and the
 * stored copy are made once; the same call id with different content is new content.
 *
 * The SDK also asks for the results in the history, which the client writes. The server tells them
 * apart by the calls it has run itself: any other result is taken in as replayed. A call that runs
 * under an id the history already used is new content too.
 */
function withModelOutput(converted: Tool, aciTool: AnyAciTool, runtime: ToolRuntime): Tool {
	const { safety } = runtime;
	const external = aciTool.externalContent;
	// A fragment `readToolOutput` returns is already bounded and delimited by the tool itself;
	// disclosing it again would answer a pointer with another pointer.
	const disclosure: DisclosureConfig | undefined =
		aciTool.name === READ_TOOL_OUTPUT_TOOL_NAME ? undefined : runtime.disclosure;
	if (external === undefined && disclosure === undefined) return converted;

	const origin: ToolOutputOrigin | undefined =
		external === undefined ? undefined : { kind: external, source: aciTool.name };
	let store: ToolOutputStore | undefined = disclosure?.store;
	if (origin !== undefined && store !== undefined) {
		const bindable = store as Partial<OriginAwareStore>;
		if (typeof bindable.forOrigin !== "function") {
			throw new ConfigError(
				`ツール「${aciTool.name}」は外部コンテンツを返しますが、runtime.disclosure.store に forOrigin がありません。出所を覚えられないストアでは、保存した出力を読み返したときに区切りと taint が付きません。`,
			);
		}
		store = bindable.forOrigin(origin);
	}

	const settled = new Map<
		string,
		{ whole: string; replayed: boolean; result: SettledModelOutput }
	>();
	// The calls run through this set. A route builds one set per request, so a result for any other
	// call came in with the history.
	const ran = new Set<string>();
	const run = converted.execute;

	function build(
		outcome: { ok: true; data: unknown },
		whole: string,
		replayed: boolean,
	): ToolResultOutput {
		const wrappedWhole =
			origin === undefined || safety === undefined
				? undefined
				: safety.ingest({ ...origin, text: whole, replayed });
		if (disclosure === undefined || store === undefined) {
			return { type: "text", value: wrappedWhole ?? whole };
		}
		const disclosed = discloseToolOutput({
			toolName: aciTool.name,
			output: outcome.data,
			maxTokens: disclosure.maxTokens,
			store,
		});
		if (!disclosed.disclosed) {
			return wrappedWhole === undefined
				? defaultModelOutput(outcome)
				: { type: "text", value: wrappedWhole };
		}
		const preview =
			origin === undefined
				? disclosed.preview
				: wrapExternalContent({ ...origin, text: disclosed.preview });
		return { type: "text", value: `${preview}\n\n${disclosed.guide}` };
	}

	return {
		...converted,
		...(run === undefined
			? {}
			: {
					execute: (input, options) => {
						ran.add(options.toolCallId);
						return run(input, options);
					},
				}),
		toModelOutput: ({ toolCallId, output }) => {
			if (!isSuccessfulOutcome(output)) return defaultModelOutput(output);
			const whole = serializeOutput(output.data);
			const replayed = !ran.has(toolCallId);
			let entry = settled.get(toolCallId);
			if (entry === undefined || entry.whole !== whole || entry.replayed !== replayed) {
				let result: SettledModelOutput;
				try {
					result = { ok: true, value: build(output, whole, replayed) };
				} catch (error) {
					result = { ok: false, error };
				}
				entry = { whole, replayed, result };
				settled.set(toolCallId, entry);
			}
			if (!entry.result.ok) throw entry.result.error;
			return entry.result.value;
		},
	} as Tool;
}

/** The kinds of disallowed values in the text fields a tool sends out, each kind once. */
function inspectOutboundFields(fields: readonly string[], input: unknown): readonly RemovedKind[] {
	if (typeof input !== "object" || input === null) return [];
	const found = new Set<RemovedKind>();
	for (const field of fields) {
		if (!Object.hasOwn(input, field)) continue;
		const value = (input as Record<string, unknown>)[field];
		if (typeof value !== "string") continue;
		for (const kind of inspectText(value)) found.add(kind);
	}
	return Object.freeze([...found]);
}

/**
 * Converts ACI tools with `runtime` and returns the only kind of tool set an agent accepts.
 * Tools whose required feature is unavailable are left out and listed in `disabled`.
 */
export function buildToolSet(
	tools: readonly AnyAciTool[],
	availability: ToolAvailability,
	runtime: ToolRuntime,
): BuiltToolSet {
	assertValidToolRuntime(runtime);
	assertValidSafetyRuntime(runtime);
	assertRegistrable(tools, runtime);
	// Only this copy of the runtime lets `toTool` convert a write or destructive tool.
	const sealed = sealRuntimeForToolSet(runtime);

	const registered: Record<string, Tool> = {};
	const risks = new Map<string, ToolRisk>();
	const outboundFields = new Map<string, readonly string[]>();
	const serial: { tail: Promise<unknown> } = { tail: Promise.resolve() };
	const disabled: DisabledTool[] = [];
	for (const aciTool of tools) {
		if (runtime.mode === "read-only" && aciTool.risk !== "read-only") {
			disabled.push(
				Object.freeze({ name: aciTool.name, reason: READ_ONLY_MODE_REASON, requiredEnv: [] }),
			);
			continue;
		}
		const feature = aciTool.requiredFeature;
		if (feature !== undefined && availability[feature] !== true) {
			disabled.push(
				Object.freeze({
					name: aciTool.name,
					reason: DISABLED_REASON,
					requiredEnv: FEATURE_REQUIREMENTS[feature],
				}),
			);
			continue;
		}
		const converted = withModelOutput(aciTool.toTool(sealed), aciTool, runtime);
		registered[aciTool.name] =
			runtime.fatal === undefined ? converted : refuseAfterLatch(converted, runtime.fatal, serial);
		risks.set(aciTool.name, aciTool.risk);
		if (aciTool.outboundTextFields !== undefined && aciTool.outboundTextFields.length > 0) {
			outboundFields.set(aciTool.name, aciTool.outboundTextFields);
		}
	}
	Object.defineProperty(registered, RISK_OF, {
		value: (toolName: string): ToolRisk => {
			const risk = risks.get(toolName);
			if (risk === undefined) {
				throw new ConfigError(`ツール「${toolName}」はこのツール集合に登録されていません。`);
			}
			return risk;
		},
		enumerable: false,
	});
	Object.defineProperty(registered, INSPECT_INPUT, {
		value: (toolName: string, input: unknown): readonly RemovedKind[] => {
			if (!risks.has(toolName)) {
				throw new ConfigError(`ツール「${toolName}」はこのツール集合に登録されていません。`);
			}
			const fields = outboundFields.get(toolName);
			return fields === undefined ? [] : inspectOutboundFields(fields, input);
		},
		enumerable: false,
	});
	// Frozen so that a raw tool cannot be added to an already checked set.
	const guarded = Object.freeze(registered) as ToolSet as GuardedToolSet;
	if (runtime.fatal !== undefined) latchOfToolSet.set(guarded, runtime.fatal);
	if (runtime.gate !== undefined) gateOfToolSet.set(guarded, runtime.gate);
	return Object.freeze({ tools: guarded, disabled: Object.freeze(disabled) });
}

/** Derives tool availability from the validated platform configuration. */
export function toolAvailabilityFromConfig(
	config: Pick<PlatformConfig, "credentials">,
): ToolAvailability {
	return { "web-search": config.credentials.tavily !== undefined };
}
