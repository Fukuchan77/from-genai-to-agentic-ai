// Public API of `@platform/ai-core/agents`. Server-only: `createGuardedAgent` pulls in the
// AI SDK agent runtime. Client components may import the types (e.g. `AgentRunSummary`,
// `StopReason`) with `import type`.
export {
	AGENT_RUN_ERROR_MESSAGE,
	type AgentRunError,
	type AgentRunErrorCode,
	type AgentRunSummary,
	type AgentTokenTotals,
	createGuardedAgent,
	type GuardedAgent,
	type GuardedAgentOptions,
	type LoopLimits,
	MAX_AGENT_TOOLS,
	type RunMessageMetadata,
	type RunObserver,
	type TelemetrySettings,
} from "./guarded-agent";
export {
	createExternalContentLog,
	createNamedObserver,
	EXTERNAL_CONTENT_KINDS,
	type ExternalContentIngestion,
	type ExternalContentKind,
	type ExternalContentLog,
	MAX_EXTERNAL_SOURCE_CHARACTERS,
	type RunEvent,
	type StepToolCall,
	type StepView,
} from "./observer";
export {
	createRunStopConditions,
	createStopConditionRecord,
	deadline,
	type GuardStopCondition,
	type RunStopConditions,
	type RunStopConditionsOptions,
	STOP_CONDITION_NAMES,
	type StepUsageView,
	type StopConditionName,
	type StopConditionRecord,
	type StopConditionRecorder,
	stepLimit,
	tokenBudget,
} from "./stop-conditions";
export {
	type AbortCause,
	deriveStopReason,
	STOP_REASONS,
	type StopReason,
	type StopReasonInput,
} from "./stop-reason";
export {
	type RoleUsage,
	type TokenBreakdown,
	TokenLedger,
	type UsageInput,
	type UsageTotals,
	usageFromRun,
} from "./token-ledger";
