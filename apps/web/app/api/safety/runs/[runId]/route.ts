import { toErrorResponse } from "@/lib/server/errors";
import {
	endAnsweredRun,
	expirePendingRun,
	getApprovalGate,
	getPendingRuns,
} from "@/lib/server/safety";

// DELETE /api/safety/runs/[runId]: the learner gives up on a run that waits for approval. The run is
// dropped, its approval requests can never be used, and the audit log says they expired. A run that
// has already been resumed goes on: cancelling its response is what stops it. Asking again, or for a
// run that never existed or already ended, is not an error. There is no body to guard, and
// `proxy.ts` refuses a cross-site request before it gets here.

export const dynamic = "force-dynamic";

/** The form of the IDs the server gives to runs. Nothing else from the URL is kept or logged. */
const RUN_ID_SHAPE = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/u;

/**
 * Ends the approvals of a run that nobody holds: one that is still streaming has not been kept yet.
 * Expiring by ID stops it from using an approval. The requests themselves are out of reach, so one
 * entry stands for them.
 */
function expireUnheldRun(runId: string): void {
	const gate = getApprovalGate();
	if (gate.ledger.expireRun(runId, "aborted") === 0) return;
	try {
		gate.record({
			runId,
			approvalId: "",
			toolName: "",
			input: null,
			decision: "expired",
			reason: "aborted while the run was in use; its requests are not listed one by one",
		});
	} catch {
		// Nothing runs either way, and the gate offers no approval until its log takes an entry again.
	}
}

export async function DELETE(
	_request: Request,
	context: { params: Promise<{ runId: string }> },
): Promise<Response> {
	try {
		const { runId } = await context.params;
		if (RUN_ID_SHAPE.test(runId)) {
			const taken = getPendingRuns().take(runId);
			// Not `dispose`, which would record the run as one nobody answered in time.
			if (taken) expirePendingRun(taken.value.pending, "aborted");
			else if (!endAnsweredRun(runId)) expireUnheldRun(runId);
		}
		return new Response(null, { status: 204 });
	} catch (error) {
		return toErrorResponse(error);
	}
}
