import { DEFAULT_INPUT_LIMITS } from "@platform/ai-core/config";
import { PlatformError } from "@platform/ai-core/errors";
import {
	type SafetyRunHandle,
	type SafetyRunRequest,
	safetyRunRequestSchema,
	startSafetyRun,
} from "@platform/ai-core/safety";
import { createUIMessageStreamResponse, type UIMessageChunk } from "ai";
import { toErrorResponse, toStreamErrorText } from "@/lib/server/errors";
import { type GuardPolicy, guardRequest } from "@/lib/server/guard";
import { getPlatform, getSafetyToolDeps } from "@/lib/server/platform";
import { expirePendingRun, getApprovalGate, getPendingRuns } from "@/lib/server/safety";

// POST /api/safety/runs: guard -> resolve a tool-capable model -> assemble the safety agent's tools
// -> start the run -> UI message stream. A run that stops for approval is kept in the registry of
// pending runs, with its model, until the learner answers or it expires.

export const dynamic = "force-dynamic";

const POLICY: GuardPolicy<SafetyRunRequest> = {
	schema: safetyRunRequestSchema,
	limits: DEFAULT_INPUT_LIMITS,
	// The prompt's length is part of the schema.
	inspect: () => undefined,
};

interface RunResponse {
	readonly runId: string;
	readonly modelId: string;
	/** Its text is sanitized already. */
	readonly run: SafetyRunHandle;
	/** The request's signal. */
	readonly signal: AbortSignal;
	/** Injection warnings waiting to be sent; the run adds to it as it goes. */
	readonly warnings: UIMessageChunk[];
}

/**
 * The run as the browser gets it: the run ID on the message's start, the injection warnings, and,
 * before `finish`, whether the run waits for approval. The approval requests are held back until the
 * run is kept, so the learner cannot answer one the server does not hold yet. When the request is
 * cut off before the stream was delivered, the run is not kept, or no longer, and its approvals
 * expire: the learner may never have seen them.
 */
function toResponseStream({ runId, modelId, run, signal, warnings }: RunResponse) {
	const reader = run.stream.getReader();
	let cancelled = false;
	/** Set once the run is kept: takes it out again, unless an answer has taken or replaced it. */
	let discard: (() => void) | undefined;
	return new ReadableStream<UIMessageChunk>({
		start(controller) {
			const send = (chunk: UIMessageChunk) => {
				if (!cancelled) controller.enqueue(chunk);
			};
			const sendWarnings = () => {
				for (const warning of warnings.splice(0)) send(warning);
			};
			const forward = async () => {
				const requests: UIMessageChunk[] = [];
				let finish: UIMessageChunk | undefined;
				for (let next = await reader.read(); !next.done; next = await reader.read()) {
					const chunk = next.value;
					// `start` opens the message on the client, so nothing goes before it.
					if (chunk.type === "start") send({ ...chunk, messageMetadata: { runId } });
					sendWarnings();
					if (chunk.type === "finish") finish = chunk;
					// A request the policy answers itself is followed by that answer, so it stays in place.
					else if (chunk.type === "tool-approval-request" && !chunk.isAutomatic) {
						requests.push(chunk);
					} else if (chunk.type === "error") {
						// The run's own fixed text, in the form the client reads.
						const error = new PlatformError("provider-unavailable", chunk.errorText);
						send({ type: "error", errorText: toStreamErrorText(error) });
					} else if (chunk.type !== "start") send(chunk);
				}
				const settled = await run.settled;
				let waiting = 0;
				if (settled.status === "awaiting-approval") {
					const { pending } = settled;
					// Nothing may be awaited from this check to the save, or a cut-off would go unseen.
					if (signal.aborted || cancelled) expirePendingRun(pending, "aborted");
					else {
						const registry = getPendingRuns();
						const saved = { pending, modelId };
						try {
							registry.create(runId, () => saved);
						} catch (error) {
							expirePendingRun(pending, "aborted");
							throw error;
						}
						discard = () => {
							// Another value under this ID is a later wait of the run, not this response's.
							if (registry.get(runId) !== saved) return;
							registry.take(runId);
							expirePendingRun(pending, "aborted");
						};
						// The signal aborts only while the response is unfinished. It also covers the end of
						// the stream, which may be read from here but not yet sent.
						signal.addEventListener("abort", discard, { once: true });
						waiting = pending.approvals.length;
						for (const request of requests) send(request);
					}
				}
				sendWarnings();
				const status = waiting > 0 ? "awaiting-approval" : "finished";
				send({ type: "data-safety-run", data: { runId, status, pending: waiting } });
				if (finish) send(finish);
			};
			// Read here rather than on demand: a run that stops is kept even if nobody reads. Not
			// returned, so a cancel is not held up by it.
			void forward()
				.catch((error: unknown) => send({ type: "error", errorText: toStreamErrorText(error) }))
				.finally(() => {
					if (!cancelled) controller.close();
				});
		},
		async cancel() {
			cancelled = true;
			discard?.();
			// Aborts the run.
			await reader.cancel().catch(() => undefined);
		},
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
		const { prompt, modelId, readOnly } = guarded.body;

		const { model, entry } = await platform.gateway.resolve({
			purpose: "chat",
			modelId,
			require: ["tools"],
		});
		const tools = await getSafetyToolDeps();

		// The server alone names a run: approvals, notes and traces are kept under this ID.
		const runId = crypto.randomUUID();
		const warnings: UIMessageChunk[] = [];
		// A request aborted during the waits above reaches the run through `signal`, which then issues
		// no approval.
		const run = startSafetyRun({
			runId,
			prompt,
			model,
			entry,
			readOnly,
			tools,
			gate: getApprovalGate(),
			limits: platform.config.agent,
			clock: platform.clock,
			signal: request.signal,
			onWarning: ({ source, findings }) => {
				const kinds = findings.map((finding) => finding.kind);
				warnings.push({ type: "data-injection-warning", data: { kinds, source } });
			},
		});

		return createUIMessageStreamResponse({
			stream: toResponseStream({ runId, modelId, run, signal: request.signal, warnings }),
		});
	} catch (error) {
		return toErrorResponse(error);
	}
}
