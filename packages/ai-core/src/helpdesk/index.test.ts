import { describe, expect, it } from "vitest";
import * as helpdesk from "./index";

describe("helpdesk public API", () => {
	it("re-exports the reply tools and the pseudo mailbox they send to", () => {
		for (const name of [
			"createSendHelpdeskReplyTool",
			"createReadTicketTool",
			"SEND_HELPDESK_REPLY_TOOL_NAME",
			"READ_TICKET_TOOL_NAME",
			"MAX_REPLY_BODY_LENGTH",
			"createMailbox",
			"TicketNotFoundError",
		]) {
			expect(helpdesk, name).toHaveProperty(name);
			expect(typeof (helpdesk as Record<string, unknown>)[name], name).not.toBe("undefined");
		}
	});

	it("keeps the run, store and seed functions it already had", () => {
		for (const name of ["runHelpdesk", "createTicketStore", "seedHelpdesk", "planTasks"]) {
			expect(helpdesk, name).toHaveProperty(name);
		}
	});
});
