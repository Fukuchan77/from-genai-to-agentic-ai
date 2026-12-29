// Public API of `@platform/ai-core/safety`. Server-only: it pulls in the agent runtime
// (`agent.ts`), the file system (`audit-log.ts`) and the signing key (`approval-gate.ts`). Client
// components may import the types (e.g. `InjectionWarning`) with `import type`.
export {
	type ApprovalAnswer,
	type ResumeSafetyRunParams,
	type ResumeSafetyRunResult,
	resumeSafetyRun,
	type SafetyRunHandle,
	type SafetyRunSettled,
	type SafetyToolDeps,
	type StartSafetyRunParams,
	startSafetyRun,
} from "./agent";
export {
	type ApprovalBinding,
	type ApprovalDecisionRecord,
	type ApprovalGate,
	type ApprovalGateDeps,
	type ApprovalGateHandle,
	type ApprovalRefusal,
	type ApprovalRequestedPart,
	type ApprovalToolSet,
	createApprovalGate,
} from "./approval-gate";
export type {
	ApprovalLedger,
	ConsumeAllVerdict,
	LedgerFailureReason,
	LedgerIssue,
	LedgerResponse,
	LedgerVerdict,
} from "./approval-ledger";
export {
	type ApprovalDecision,
	type ApprovalPolicyInput,
	decideApproval,
} from "./approval-policy";
export {
	type ApprovalAuditEntry,
	AUDIT_DECISIONS,
	type AuditDecision,
	type AuditLog,
	createJsonlAuditLog,
	createMemoryAuditLog,
	type MemoryAuditLog,
} from "./audit-log";
export {
	createRunSafety,
	type InjectionWarning,
	type RunSafety,
	type RunSafetyOptions,
	wrapExternalContent,
} from "./external-content";
export {
	createGithubIssueTool,
	GITHUB_ISSUE_TOOL_NAME,
	type GithubIssueDisabledReason,
	type GithubIssueInput,
	type GithubIssueToolResult,
} from "./github-issue";
export {
	detectInjection,
	INJECTION_KINDS,
	type InjectionFinding,
	type InjectionKind,
} from "./injection-patterns";
export { allDecided, type PendingApproval, type PendingRun, recordDecision } from "./pending-run";
export { SAFETY_SYSTEM_PROMPT } from "./prompt";
export {
	SAFETY_REQUEST_LIMITS,
	type SafetyApprovalRequest,
	type SafetyRunRequest,
	safetyApprovalRequestSchema,
	safetyRunRequestSchema,
} from "./request-schema";
export {
	createSanitizingUIStream,
	inspectText,
	REMOVED_KINDS,
	type RemovedKind,
	type SanitizeResult,
	SanitizeValidationError,
	sanitizeStructured,
	sanitizeText,
} from "./sanitize";
