import { z } from "zod";
import { type AciTool, defineAciTool, formatInputGuide, ToolExecutionError } from "../aci";
import { runIrreversible } from "../aci/define-tool";
import { type Mailbox, type MailboxEntry, TicketNotFoundError } from "./mailbox";
import type { Ticket, TicketStore } from "./ticket-store";

export const SEND_HELPDESK_REPLY_TOOL_NAME = "sendHelpdeskReply";
export const READ_TICKET_TOOL_NAME = "readTicket";

/** A reply is read by a person and shown whole in the approval dialog, so it is kept short. */
export const MAX_REPLY_BODY_LENGTH = 4_000;

/** The form the ticket store numbers tickets in; the bound keeps a forged ID out of messages. */
const ticketIdSchema = z
	.string()
	.max(32)
	.regex(/^T-\d{4,}$/u)
	.describe("チケット番号（T- と 4 桁以上の数字。例: T-0001）。");

/**
 * The checks on `body` are those of the mailbox, made here so that the learner is never asked to
 * approve a reply that could not be stored unchanged. Nothing is trimmed or rewritten: what is
 * approved is what is sent.
 */
const sendInputSchema = z.strictObject({
	ticketId: ticketIdSchema,
	body: z
		.string()
		.max(MAX_REPLY_BODY_LENGTH)
		.refine((body) => body.trim() !== "", { error: "回答の本文が空です。" })
		.refine((body) => !body.includes("\u0000") && body.isWellFormed(), {
			error: "NUL 文字と不正なサロゲート文字は使えません。",
		})
		.describe(
			`利用者に送る回答の本文（${MAX_REPLY_BODY_LENGTH} 文字以内）。HTML タグや実行できるリンクは使えない。`,
		),
});

const readInputSchema = z.strictObject({ ticketId: ticketIdSchema });

export type SendHelpdeskReplyInput = z.infer<typeof sendInputSchema>;
export type ReadTicketInput = z.infer<typeof readInputSchema>;

/**
 * The mailbox entry with `sentAt` as ISO 8601 text: a tool result becomes part of the conversation,
 * which holds JSON values only (a `Date` makes the next turn fail validation).
 */
export type SentReply = Omit<MailboxEntry, "sentAt"> & { readonly sentAt: string };

/** A ticket as the model reads it: JSON values only, without the fields that do not apply. */
export type TicketView = Pick<
	Ticket,
	"id" | "status" | "inquiry" | "answer" | "escalationReason" | "stoppedReason"
> & { readonly createdAt: string; readonly updatedAt: string };

export interface SendHelpdeskReplyDeps {
	readonly mailbox: Pick<Mailbox, "send">;
	readonly tickets: Pick<TicketStore, "get">;
}

const SEND_DESCRIPTION = [
	"ヘルプデスクのチケットの利用者に回答を送る（破壊的。承認が必要。送り先は疑似メールボックスで、外部へは送らない）。",
	"使うとき: チケットへの回答が固まり、利用者に届けたいとき。",
	"使わないとき: 回答の下書きを相談するだけのとき、チケットの内容を読むとき。",
	"例: ticketId=T-0001, body=お問い合わせありがとうございます。再設定の手順をご案内します。",
].join("\n");

const READ_DESCRIPTION = [
	"ヘルプデスクのチケット 1 件の問い合わせ内容と状態を読む。",
	"使うとき: 回答を書く前に、問い合わせの内容や対応状況を確かめるとき。",
	"使わないとき: 利用者に回答を送るとき、チケット番号が分からないまま探すとき。",
	"例: ticketId=T-0001",
].join("\n");

// Fixed sentences throughout: a database error holds the statement and its parameters.
const notFound = (nextAction: string) =>
	new ToolExecutionError("指定されたチケットは見つかりません。", { nextAction });

const unknownRecipient = () =>
	notFound(`チケット番号を確かめ、${READ_TICKET_TOOL_NAME} で内容を読んでから呼び出してください。`);

const notSent = () =>
	new ToolExecutionError("回答の送信を確認できませんでした。", {
		nextAction: "自動で再試行せず、学習者に知らせてください。送り直すには、改めて承認が必要です。",
	});

/** `execute` can be called without the SDK's validation, so each tool enforces its schema again. */
function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
	const parsed = schema.safeParse(input);
	if (!parsed.success) throw new ToolExecutionError(formatInputGuide(parsed.error, schema));
	return parsed.data;
}

/**
 * The reply tool. It is `destructive`, so it is registered only behind an approval gate and every
 * call waits for the learner; the body is inspected before that. It sends only when the call ran
 * under an approval (`context.approvalId`, which the gate hands out once the ledger has consumed
 * it) and records that ID with the reply. Using one approval once is the ledger's job.
 */
export function createSendHelpdeskReplyTool({
	mailbox,
	tickets,
}: SendHelpdeskReplyDeps): AciTool<SendHelpdeskReplyInput, SentReply> {
	return defineAciTool<SendHelpdeskReplyInput, SentReply>({
		name: SEND_HELPDESK_REPLY_TOOL_NAME,
		description: SEND_DESCRIPTION,
		inputSchema: sendInputSchema,
		risk: "destructive",
		outboundTextFields: ["body"],
		execute: async (input, context) => {
			const { approvalId } = context;
			if (!approvalId) {
				throw new ToolExecutionError("承認されていないため、回答は送信していません。", {
					nextAction: "回答は送らず、学習者の承認が必要であることを伝えてください。",
				});
			}
			const { ticketId, body } = parseInput(sendInputSchema, input);
			const ticket = await tickets.get(ticketId).catch(() => {
				throw notSent();
			});
			if (ticket === undefined) throw unknownRecipient();
			// A run that was stopped or timed out during the lookup must not send afterwards, and a send
			// that has begun must be reported as it ends.
			const entry = await runIrreversible(context, () =>
				mailbox.send({ ticketId, body, approvalId }).catch((error: unknown) => {
					// The ticket can be removed between the lookup and the send.
					throw error instanceof TicketNotFoundError ? unknownRecipient() : notSent();
				}),
			);
			return { ...entry, sentAt: entry.sentAt.toISOString() };
		},
	});
}

function toView(ticket: Ticket): TicketView {
	return {
		id: ticket.id,
		status: ticket.status,
		inquiry: ticket.inquiry,
		...(ticket.answer === undefined ? {} : { answer: ticket.answer }),
		...(ticket.escalationReason === undefined ? {} : { escalationReason: ticket.escalationReason }),
		...(ticket.stoppedReason === undefined ? {} : { stoppedReason: ticket.stoppedReason }),
		createdAt: ticket.createdAt.toISOString(),
		updatedAt: ticket.updatedAt.toISOString(),
	};
}

/**
 * The ticket reading tool. The inquiry is written by a customer, so the result is declared as
 * content from outside: the run delimits it and becomes tainted.
 */
export function createReadTicketTool(
	tickets: Pick<TicketStore, "get">,
): AciTool<ReadTicketInput, TicketView> {
	return defineAciTool<ReadTicketInput, TicketView>({
		name: READ_TICKET_TOOL_NAME,
		description: READ_DESCRIPTION,
		inputSchema: readInputSchema,
		risk: "read-only",
		externalContent: "tool-result",
		execute: async (input) => {
			const { ticketId } = parseInput(readInputSchema, input);
			const ticket = await tickets.get(ticketId).catch(() => {
				throw new ToolExecutionError("チケットを読み取れませんでした。", {
					nextAction: "時間をおいて再試行するか、ツールを使わずに回答してください。",
				});
			});
			if (ticket === undefined) {
				throw notFound("チケット番号を確かめてください。分からなければ学習者に尋ねてください。");
			}
			return toView(ticket);
		},
	});
}
