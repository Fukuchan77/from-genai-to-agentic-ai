import { buildToolSet, createSearchKnowledgeBaseTool } from "@platform/ai-core/aci";
import { createExternalContentLog, createGuardedAgent } from "@platform/ai-core/agents";
import { type AgentRequest, agentRequestSchema } from "@platform/ai-core/chat";
import { PlatformError } from "@platform/ai-core/errors";
import { ollamaRuntimeOptions } from "@platform/ai-core/models";
import { createTracingObserver, withRunSpan } from "@platform/ai-core/observability";
import {
	AGENTIC_RAG_INSTRUCTIONS,
	createCitationRegistry,
	createKnowledgeSearcher,
	createKnowledgeStore,
	summarizeAgenticRun,
} from "@platform/ai-core/rag";
import { createRunSafety, createSanitizingUIStream } from "@platform/ai-core/safety";
import {
	createAgentUIStream,
	createUIMessageStreamResponse,
	type UIMessage,
	type UIMessageChunk,
	validateUIMessages,
} from "ai";
import { sanitized } from "@/lib/server/domain-stream";
import { GuardError, toErrorResponse, toStreamErrorText } from "@/lib/server/errors";
import { createConversationPolicy, guardRequest } from "@/lib/server/guard";
import { getKnowledgeBase, getPlatform, resolveKnowledgeEmbedding } from "@/lib/server/platform";

// POST /api/rag/agent: the same shape as /api/agent/tools, with one
// tool, `searchKnowledgeBase`. The agent decides whether, what and how often to search; "did it
// search" and the citations come from the run record, not from the agent's own account.

export const dynamic = "force-dynamic";

const INVALID_MESSAGES_MESSAGE = "メッセージの形式が正しくありません。";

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

const AGENT_POLICY = createConversationPolicy<AgentRequest>(agentRequestSchema);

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

const RUN_SPAN_NAME = "rag-agent-run";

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
		const guarded = await guardRequest(request, AGENT_POLICY, {
			limiter: platform.limiter,
			mode: platform.mode,
		});
		if (!guarded.ok) return guarded.response;
		const { body } = guarded;

		return await inRunSpan(async () => {
			const { model, entry } = await platform.gateway.resolve({
				purpose: "chat",
				...(body.modelId ? { modelId: body.modelId } : {}),
				require: ["tools"],
			});
			const embedding = await resolveKnowledgeEmbedding(platform);
			const { db } = await getKnowledgeBase();

			// One registry per request: the footnote numbers are only meaningful inside this run.
			const registry = createCitationRegistry();
			const search = createKnowledgeSearcher({
				store: createKnowledgeStore(db, { clock: platform.clock }),
				embedding,
				// The agent's searches are plain vector searches: no query transform runs.
				structuredModel: model,
				rerank: platform.ports.rerank,
				clock: platform.clock,
			});
			const { safety, defend, signal } = createRunDefence(request.signal);
			const { tools } = buildToolSet(
				[createSearchKnowledgeBaseTool({ search, registry })],
				// Availability comes from the server's own configuration, never from the request.
				{},
				{ ...platform.toolRuntime, safety },
			);

			const agent = createGuardedAgent({
				model,
				instructions: AGENTIC_RAG_INSTRUCTIONS,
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

			// The text of the newest step is the answer; earlier steps only announce a search.
			let stepText = "";
			const stream = await createAgentUIStream({
				agent: agent.agent,
				uiMessages: validated,
				abortSignal: agent.abortSignal,
				messageMetadata: ({ part }) => {
					if (part.type === "start-step") stepText = "";
					if (part.type === "text-delta") stepText += part.text;
					if (part.type !== "finish") return undefined;
					// The guarded agent finalises its summary here, before the RAG summary is built.
					const { run } = agent.messageMetadata({ part }) ?? {};
					if (!run) return undefined;
					const rag = summarizeAgenticRun(run, registry, stepText);
					// The answer here is a copy that does not pass through the sanitized text parts, and the
					// citations quote the documents. Both are cleaned after the summary, because taking a
					// footnote out can join the text around it.
					return { run, rag: sanitized(rag) };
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
