import type { Tool, ToolSet } from "ai";
import { FEATURE_REQUIREMENTS } from "../config/feature-requirements";
import { ConfigError, type PlatformConfig } from "../config/load";
import { assertValidToolRuntime, isDefinedAciTool, sealRuntimeForToolSet } from "./define-tool";
import type { FatalLatch } from "./fatal";
import type {
	AnyAciTool,
	BuiltToolSet,
	DisabledTool,
	GuardedToolSet,
	ToolAvailability,
	ToolRisk,
	ToolRuntime,
} from "./types";

const DISABLED_REASON = "必要な設定が未設定のため、このツールは無効です。";
const READ_ONLY_MODE_REASON = "read-only-mode";

/** The accessor's name on a tool set; no tool may take it. */
const RISK_OF = "riskOf";

/**
 * A tool set that also says how risky each registered tool is. `riskOf` is not enumerable, so the
 * AI SDK, which lists a set by its keys, never sees it as a tool.
 */
export type RiskAwareToolSet = GuardedToolSet & {
	/** The risk class of a registered tool. Throws for a name that is not registered. */
	riskOf(toolName: string): ToolRisk;
};

/**
 * Narrows a tool set `buildToolSet` made to the one that answers `riskOf`. The declared type of
 * `buildToolSet`'s result stays `GuardedToolSet`, because an agent's type depends on its tool
 * set's type and the existing callers build `GuardedAgent<ToolSet>`.
 */
export function asRiskAware(tools: GuardedToolSet): RiskAwareToolSet {
	if (typeof (tools as Partial<RiskAwareToolSet>).riskOf !== "function") {
		throw new ConfigError(
			"このツール集合は buildToolSet で組み立てられていないため、リスク区分を答えられません。",
		);
	}
	return tools as RiskAwareToolSet;
}

/**
 * A `write` or `destructive` tool is accepted only with an approval gate on the runtime. In
 * read-only mode such a tool never reaches the model, so it needs no gate and is only listed as
 * disabled.
 */
function assertRegistrable(tools: readonly AnyAciTool[], runtime: ToolRuntime): void {
	const names = new Set<string>();
	for (const aciTool of tools) {
		if (!isDefinedAciTool(aciTool)) {
			throw new ConfigError(
				`ツール「${String(aciTool.name)}」は defineAciTool で定義されていません。ツールは defineAciTool で定義してください。`,
			);
		}
		if (aciTool.name === RISK_OF) {
			throw new ConfigError(
				`ツール名「${RISK_OF}」は、ツール集合がリスク区分を答える関数の名前なので使えません。`,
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
	assertRegistrable(tools, runtime);
	// Only this copy of the runtime lets `toTool` convert a write or destructive tool.
	const sealed = sealRuntimeForToolSet(runtime);

	const registered: Record<string, Tool> = {};
	const risks = new Map<string, ToolRisk>();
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
		const converted = aciTool.toTool(sealed);
		registered[aciTool.name] =
			runtime.fatal === undefined ? converted : refuseAfterLatch(converted, runtime.fatal, serial);
		risks.set(aciTool.name, aciTool.risk);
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
	// Frozen so that a raw tool cannot be added to an already checked set.
	const guarded = Object.freeze(registered) as ToolSet as GuardedToolSet;
	if (runtime.fatal !== undefined) latchOfToolSet.set(guarded, runtime.fatal);
	return Object.freeze({ tools: guarded, disabled: Object.freeze(disabled) });
}

/** Derives tool availability from the validated platform configuration. */
export function toolAvailabilityFromConfig(
	config: Pick<PlatformConfig, "credentials">,
): ToolAvailability {
	return { "web-search": config.credentials.tavily !== undefined };
}
