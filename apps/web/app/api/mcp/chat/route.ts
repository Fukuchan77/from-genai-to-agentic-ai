import { buildToolSet, createThinkTool, FatalLatch } from "@platform/ai-core/aci";
import { createExternalContentLog, createGuardedAgent } from "@platform/ai-core/agents";
import { DEFAULT_TOOLS } from "@platform/ai-core/config";
import { PlatformError } from "@platform/ai-core/errors";
import {
	MCP_CHAT_INSTRUCTIONS,
	type McpChatRequest,
	type McpServerStatus,
	mcpChatRequestSchema,
	publicMcpStatus,
} from "@platform/ai-core/mcp";
import { ollamaRuntimeOptions } from "@platform/ai-core/models";
import { createTracingObserver, withRunSpan } from "@platform/ai-core/observability";
import { createRunSafety, createSanitizingUIStream } from "@platform/ai-core/safety";
import {
	createAgentUIStream,
	createUIMessageStreamResponse,
	type UIMessage,
	type UIMessageChunk,
	validateUIMessages,
} from "ai";
import { GuardError, toErrorResponse, toStreamErrorText } from "@/lib/server/errors";
import { createConversationPolicy, guardRequest } from "@/lib/server/guard";
import { getMcpRegistry, getPlatform } from "@/lib/server/platform";

// POST /api/mcp/chat: guard -> check the requested
// allow-list -> load the allowed read-only MCP tools (and the think tool) -> one GuardedAgent for this
// request with a fatal-error latch -> UI message stream whose `finish` carries `{ run, mcp }`.

export const dynamic = "force-dynamic";

const INVALID_MESSAGES_MESSAGE = "メッセージの形式が正しくありません。";
const AGENT_ID = "mcp-chat";

const POLICY = createConversationPolicy<McpChatRequest>(mcpChatRequestSchema);

/**
 * A platform or guard error keeps its code. Anything else came from the provider or the SDK and may
 * hold request content or credentials, so only the agent's own fixed Japanese text is sent.
 */
function toStreamError(error: unknown, fixedText: string): string {
	if (error instanceof PlatformError || error instanceof GuardError) {
		return toStreamErrorText(error);
	}
	return toStreamErrorText(new PlatformError("provider-unavailable", fixedText));
}

function invalidAllow(message: string): PlatformError {
	return new PlatformError("invalid-request", message);
}

/**
 * The allow-list may only name servers and tools that exist, and only read-only ones: a write or
 * destructive tool is refused here, whatever the configured allow-list says. Names the
 * configuration does not allow are refused by the registry.
 */
function checkRequestedAllow(
	status: readonly McpServerStatus[],
	allow: McpChatRequest["allow"],
): void {
	if (allow === undefined) return;
	for (const [serverId, names] of Object.entries(allow)) {
		const server = status.find((candidate) => candidate.id === serverId);
		if (server === undefined) {
			throw invalidAllow(`MCP サーバー「${serverId}」は設定されていません。`);
		}
		for (const name of names) {
			const tool = server.tools.find((candidate) => candidate.name === name);
			if (tool === undefined) {
				throw invalidAllow(`サーバー「${serverId}」にツール「${name}」はありません。`);
			}
			if (tool.risk !== "read-only") {
				throw invalidAllow(
					`ツール「${name}」のリスク区分は ${tool.risk} です。承認ゲートが実装されるまで、読み取り専用のツールだけを指定できます。`,
				);
			}
		}
	}
}

/**
 * The external-content defence of one run: `safety` goes to the tool set, and `defend` sanitizes
 * the run's UI message stream and adds a `data-injection-warning` part for what `safety` found.
 * `signal` is the run's: it aborts with `requestSignal`, and when the defended stream is cancelled.
 * Create one per request: the queued warnings and the signal are that run's.
 */
function createRunDefence(requestSignal: AbortSignal) {
	const cancelled = new AbortController();
	const warnings: UIMessageChunk[] = [];
	const safety = createRunSafety({
		log: createExternalContentLog(),
		onWarning: ({ source, findings }) => {
			const kinds = findings.map((finding) => finding.kind);
			warnings.push({ type: "data-injection-warning", data: { kinds, source } });
		},
	});
	// Warnings are queued and written from inside the stream, so none is written after it closes.
	// One found in the history is queued before the stream exists; `start` still goes first,
	// because it is what opens the message on the client.
	// `cancel` is in the Streams standard and in Node, but not yet in TypeScript's `Transformer`.
	const transformer: Transformer<UIMessageChunk, UIMessageChunk> & { cancel(): void } = {
		transform(chunk, controller) {
			if (chunk.type === "start") controller.enqueue(chunk);
			for (const warning of warnings.splice(0)) controller.enqueue(warning);
			if (chunk.type !== "start") controller.enqueue(chunk);
		},
		// Nobody takes the response any more, so the run ends too.
		cancel: () => cancelled.abort(),
	};
	const defend = (stream: ReadableStream<UIMessageChunk>) =>
		createSanitizingUIStream(stream).pipeThrough(new TransformStream(transformer));
	return { safety, defend, signal: AbortSignal.any([requestSignal, cancelled.signal]) };
}

const RUN_SPAN_NAME = "mcp-chat-run";

/**
 * Runs one request's agent inside a root span of its own and gives the response as soon as `start`
 * has made it. The span stays open until `done`, so what the run takes in is recorded on it. A
 * failure of `start` ends the span and is thrown here.
 */
function inRunSpan(
	start: () => Promise<{ response: Response; done: Promise<unknown> }>,
): Promise<Response> {
	return new Promise((resolve, reject) => {
		withRunSpan(RUN_SPAN_NAME, { runId: crypto.randomUUID() }, async () => {
			const { response, done } = await start();
			resolve(response);
			await done;
		}).catch(reject);
	});
}

export async function POST(request: Request): Promise<Response> {
	try {
		const platform = await getPlatform();
		const guarded = await guardRequest(request, POLICY, {
			limiter: platform.limiter,
			mode: platform.mode,
		});
		if (!guarded.ok) return guarded.response;
		const { body } = guarded;

		const registry = await getMcpRegistry();
		checkRequestedAllow(registry.status(), body.allow);

		// The think tool takes one of the agent's 20 tool slots.
		const think = createThinkTool({ enabled: body.think ?? DEFAULT_TOOLS.thinkEnabled });
		const mcpTools = registry.toolsFor(AGENT_ID, {
			...(body.allow ? { allow: body.allow } : {}),
			reservedTools: think ? 1 : 0,
		});

		return await inRunSpan(async () => {
			const { model, entry } = await platform.gateway.resolve({
				purpose: "chat",
				...(body.modelId ? { modelId: body.modelId } : {}),
				require: ["tools"],
			});

			// One latch per request: a fatal tool error (a path outside the allowed root, a rejected token)
			// ends this run with stop reason `error` and the learner's message in `finish`.
			const { safety, defend, signal } = createRunDefence(request.signal);
			const { tools } = buildToolSet(
				think ? [...mcpTools, think] : mcpTools,
				// Availability comes from the server's own configuration, never from the request.
				{},
				{ ...platform.toolRuntime, fatal: new FatalLatch(), safety },
			);

			const agent = createGuardedAgent({
				model,
				instructions: MCP_CHAT_INSTRUCTIONS,
				tools,
				limits: platform.config.agent,
				clock: platform.clock,
				signal,
				observers: [createTracingObserver()],
				...ollamaRuntimeOptions(entry),
			});

			let validated: UIMessage[];
			try {
				validated = await validateUIMessages<UIMessage>({
					messages: body.messages,
					tools: tools as never,
				});
			} catch {
				throw new PlatformError("invalid-request", INVALID_MESSAGES_MESSAGE);
			}

			const stream = await createAgentUIStream({
				agent: agent.agent,
				uiMessages: validated,
				abortSignal: agent.abortSignal,
				messageMetadata: ({ part }) => {
					if (part.type !== "finish") return undefined;
					// The guarded agent finalises its summary here. The servers' state is read now, so a
					// server that disconnected during the run shows as unavailable.
					const { run } = agent.messageMetadata({ part }) ?? {};
					return run ? { run, mcp: registry.status().map(publicMcpStatus) } : undefined;
				},
				onError: (error) => toStreamError(error, agent.onError(error)),
			});
			return {
				response: createUIMessageStreamResponse({ stream: defend(stream) }),
				done: agent.done,
			};
		});
	} catch (error) {
		return toErrorResponse(error);
	}
}
