import { z } from "zod";
import { agentRequestSchema } from "../chat/request-schema";

export const SAFETY_REQUEST_LIMITS = Object.freeze({
	promptMaxCharacters: 4_000,
	approvalIdMaxLength: 200,
});

// Reused from the conversation schema so a model is checked the same way as in the chat: it must
// be in the catalog.
const { modelId } = agentRequestSchema.shape;

// The length counts characters (code points), and a blank prompt is no prompt.
const promptSchema = z
	.string()
	.min(1)
	.refine((prompt) => [...prompt].length <= SAFETY_REQUEST_LIMITS.promptMaxCharacters, {
		error: `依頼は ${SAFETY_REQUEST_LIMITS.promptMaxCharacters} 文字までです。`,
	})
	.refine((prompt) => prompt.trim() !== "", { error: "依頼を入力してください。" });

/**
 * The body of `POST /api/safety/runs`. Unknown fields are rejected; the run ID is one of them,
 * because the server issues it.
 */
export const safetyRunRequestSchema = z.strictObject({
	prompt: promptSchema,
	modelId,
	readOnly: z.boolean(),
});

/**
 * The body of `POST /api/safety/runs/[runId]/approvals`: one answer to one approval request. The
 * server keeps the conversation, the model and the usage of the waiting run, so a body that claims
 * any of them is rejected instead of being ignored.
 */
export const safetyApprovalRequestSchema = z.strictObject({
	approvalId: z.string().min(1).max(SAFETY_REQUEST_LIMITS.approvalIdMaxLength),
	approved: z.boolean(),
});

export type SafetyRunRequest = z.infer<typeof safetyRunRequestSchema>;
export type SafetyApprovalRequest = z.infer<typeof safetyApprovalRequestSchema>;
