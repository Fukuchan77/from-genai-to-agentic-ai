// Public API of `@platform/ai-core/context`. Server-only except for the types: the conversation
// engine and the memories pull in the agent runtime and the database layer.
export {
	type CompactionFailureReason,
	type CompactionOutcome,
	type CompactionRecord,
	type CompactionSummarizer,
	type CompactionSummarizerInput,
	type CompactionSummary,
	type CompactMessagesParams,
	compactionSummarySchema,
	compactMessages,
	createModelSummarizer,
} from "./compaction";
export {
	type CompactionStepOptions,
	composePrepareSteps,
	createCompactionStep,
	DEFAULT_KEEP_RECENT_EXCHANGES,
} from "./compaction-step";
export {
	type ConversationCompaction,
	type ConversationResult,
	compactLogArgsSchema,
	conversationLogSchema,
	type RetainedFacts,
	type RunConversationOptions,
	runConversation,
} from "./conversation";
export {
	type DisclosedOutput,
	type DiscloseToolOutputParams,
	discloseToolOutput,
	TOOL_OUTPUT_MAX_TOKENS,
	type ToolOutputStore,
} from "./disclosure";
export {
	type AgentMemory,
	type AgentMemoryConfig,
	type AgentMemoryDeps,
	createAgentMemory,
	MEMORY_KINDS,
	type MemoryKind,
} from "./memory/agent-memory";
export {
	createNoteStore,
	NOTE_CONTENT_MAX_LENGTH,
	NOTE_KEY_MAX_LENGTH,
	type Note,
	type NoteStore,
	type NoteStoreOptions,
	type ReadNotesParams,
	type WriteNoteParams,
} from "./memory/note-store";
export {
	createSemanticMemoryStore,
	MEMORY_BODY_MAX_LENGTH,
	MEMORY_RECALL_MAX_LIMIT,
	type Memory,
	type RecalledMemory,
	type RecallParams,
	type RememberParams,
	type SemanticMemoryStore,
	type SemanticMemoryStoreOptions,
} from "./memory/semantic-store";
export {
	createNoteTools,
	createSemanticMemoryTools,
	type NoteTools,
	type NoteToolsOptions,
	type SemanticMemoryTools,
	type SemanticMemoryToolsOptions,
} from "./memory/tools";
export {
	defineSystemPrompt,
	EXTERNAL_CONTENT_CLAUSE,
	type RenderedSystemPrompt,
	SYSTEM_PROMPT_HEADINGS,
	type SystemPromptContextEntry,
	type SystemPromptSpec,
	type SystemPromptTemplate,
	type SystemPromptVars,
} from "./system-prompt";
export {
	compactionThreshold,
	DEFAULT_COMPACTION_RATIO,
	estimateMessagesTokens,
} from "./token-budget";
export {
	createReadToolOutputTool,
	createToolOutputStore,
	READ_TOOL_OUTPUT_MAX_LIMIT,
	READ_TOOL_OUTPUT_TOOL_NAME,
	type ReadableToolOutputStore,
	type ReadToolOutputOptions,
	type StoredToolOutput,
	type ToolOutputOrigin,
} from "./tool-output-store";
