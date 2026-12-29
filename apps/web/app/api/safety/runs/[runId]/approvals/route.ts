import { DEFAULT_INPUT_LIMITS } from "@platform/ai-core/config";
import { PlatformError } from "@platform/ai-core/errors";
import {
	allDecided,
	type PendingApproval,
	recordDecision,
	resumeSafetyRun,
	type SafetyApprovalRequest,
	type SafetyRunHandle,
	safetyApprovalRequestSchema,
} from "@platform/ai-core/safety";
import { createUIMessageStreamResponse, type UIMessageChunk } from "ai";
import { GuardError, toErrorResponse, toStreamErrorText } from "@/lib/server/errors";
import { type GuardPolicy, guardRequest } from "@/lib/server/guard";
import { getPlatform, getSafetyToolDeps, type Platform } from "@/lib/server/platform";
import {
	expirePendingRun,
	getApprovalGate,
	getPendingRuns,
	holdAnsweredRun,
	type WaitingRun,
} from "@/lib/server/safety";

// POST /api/safety/runs/[runId]/approvals: guard -> take the waiting run -> check the answer. While
// other requests of the same step are unanswered, the run goes back with the decision on it (202);
// the last decision resumes it -> UI message stream. The server keeps the messages, the model and
// the usage of the run, so the body names none of them.

export const dynamic = "force-dynamic";

const POLICY: GuardPolicy<SafetyApprovalRequest> = {
	schema: safetyApprovalRequestSchema,
	limits: DEFAULT_INPUT_LIMITS,
	// The approval ID's length is part of the schema.
	inspect: () => undefined,
};

/** The form of the IDs the server gives to runs. Nothing else from the URL is written to the log. */
const RUN_ID_SHAPE = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/u;

/** Writes an answer this route turns down itself; the core records the ones it turns down. */
function recordRefusedAnswer(
	runId: string,
	approvalId: string,
	decision: "rejected" | "expired",
	reason: string,
	asked?: PendingApproval,
): void {
	try {
		getApprovalGate().record({
			runId,
			approvalId,
			toolName: asked?.toolName ?? "",
			input: asked?.input ?? null,
			decision,
			reason,
		});
	} catch {
		// Nothing runs either way, and the gate remembers that its log is failing.
	}
}

const gone = () =>
	toErrorResponse(
		new GuardError(
			"approval-expired",
			"この承認要求は失効したか、すでに処理中です。必要な場合は、依頼を送り直してください。",
		),
	);

const mismatched = () =>
	toErrorResponse(
		new GuardError(
			"approval-rejected",
			"承認の応答が承認要求と一致しないため、受け付けませんでした。",
		),
	);

/** What resuming needs beyond the kept run. Nothing is spent until the run is resumed. */
async function prepareResume(platform: Platform, modelId: string) {
	const { model, entry } = await platform.gateway.resolve({
		purpose: "chat",
		modelId,
		require: ["tools"],
	});
	return { model, entry, tools: await getSafetyToolDeps() };
}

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
 * The resumed run as the browser gets it, by the same rules as the stream that starts a run: the
 * injection warnings, and, before `finish`, whether the run waits for approval again. New approval
 * requests are held back until the run is kept, so the learner cannot answer one the server does not
 * hold yet. When the request is cut off before the stream was delivered, the run is not kept, or no
 * longer, and its new approvals expire: the learner may never have seen them.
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
			// The run's own fixed text, in the form the client reads; it would replace plain text.
			const readable = (text: string) =>
				toStreamErrorText(new PlatformError("provider-unavailable", text));
			const forward = async () => {
				const requests: UIMessageChunk[] = [];
				let finish: UIMessageChunk | undefined;
				for (let next = await reader.read(); !next.done; next = await reader.read()) {
					const chunk = next.value;
					sendWarnings();
					if (chunk.type === "start") send({ ...chunk, messageMetadata: { runId } });
					else if (chunk.type === "finish") finish = chunk;
					// A request the policy answers itself is followed by that answer, so it stays in place.
					else if (chunk.type === "tool-approval-request" && !chunk.isAutomatic) {
						requests.push(chunk);
					} else if ("errorText" in chunk) {
						// Also the reason an approved call was not run, which is on its tool part.
						send({ ...chunk, errorText: readable(chunk.errorText) });
					} else send(chunk);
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

export async function POST(
	request: Request,
	context: { params: Promise<{ runId: string }> },
): Promise<Response> {
	try {
		const { runId } = await context.params;
		const platform = await getPlatform();
		const guarded = await guardRequest(request, POLICY, {
			limiter: platform.limiter,
			mode: platform.mode,
		});
		if (!guarded.ok) return guarded.response;
		const { approvalId, approved } = guarded.body;

		// The run is taken in one step, before anything else is awaited: a concurrent answer finds
		// either the run as this one leaves it, or no run, and two cannot resume it.
		const registry = getPendingRuns();
		const taken = registry.take(runId);
		if (taken === undefined) {
			const issuable = RUN_ID_SHAPE.test(runId) ? runId : "";
			recordRefusedAnswer(issuable, approvalId, "expired", "not-waiting");
			return gone();
		}
		const { pending, modelId } = taken.value;
		/** Puts the run back with its deadline. A run that cannot go back can never be answered. */
		const putBack = (value: WaitingRun = taken.value) => {
			const restored = registry.restore(runId, { value, lastActive: taken.lastActive });
			if (!restored) expirePendingRun(value.pending, "aborted");
			return restored;
		};

		const asked = pending.approvals.find((each) => each.approvalId === approvalId);
		if (asked === undefined || asked.decision !== undefined) {
			putBack();
			const reason = asked === undefined ? "unknown" : "already-decided";
			recordRefusedAnswer(runId, approvalId, "rejected", reason, asked);
			return mismatched();
		}
		const answered = recordDecision(pending, approvalId, approved);
		if (!allDecided(answered)) {
			if (!putBack({ pending: answered, modelId })) return gone();
			const waiting = answered.approvals.filter((each) => each.decision === undefined).length;
			return Response.json({ waiting }, { status: 202 });
		}

		const release = holdAnsweredRun(answered);
		const prepared = await prepareResume(platform, modelId).catch((error: unknown) => ({ error }));
		// Nothing may be awaited from here to the resume. A run the learner ended meanwhile is over,
		// and its decisions are recorded.
		if (!release()) return gone();
		// A sender that has gone interrupted the
		// run while it waited, so nothing runs, and its approvals expire.
		if (request.signal.aborted) {
			expirePendingRun(answered, "aborted");
			return gone();
		}
		if ("error" in prepared) {
			// Nothing is spent yet, so the same answer can be sent again.
			putBack();
			throw prepared.error;
		}

		const warnings: UIMessageChunk[] = [];
		// From here the run stays out of the registry: a failure may come after the approvals are
		// spent, and a spent approval cannot be answered again.
		const result = resumeSafetyRun({
			...prepared,
			pending,
			decisions: [{ approvalId, approved }],
			gate: getApprovalGate(),
			limits: platform.config.agent,
			clock: platform.clock,
			signal: request.signal,
			onWarning: ({ source, findings }) => {
				const kinds = findings.map((finding) => finding.kind);
				warnings.push({ type: "data-injection-warning", data: { kinds, source } });
			},
		});
		if (result.status === "rejected") {
			putBack();
			return mismatched();
		}
		if (result.status === "expired") return gone();

		return createUIMessageStreamResponse({
			stream: toResponseStream({
				runId,
				modelId,
				run: result.run,
				signal: request.signal,
				warnings,
			}),
		});
	} catch (error) {
		return toErrorResponse(error);
	}
}
