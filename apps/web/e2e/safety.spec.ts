import { expect, type Page, test } from "@playwright/test";
import { fillUntilEnabled } from "./support/form";
import {
	loadFixture,
	type MockApi,
	mockApi,
	noContentReply,
	type SseEvent,
	streamReply,
} from "./support/mock-api";

// The /safety screen end to end: a run stops before a destructive call, the learner answers in the
// dialog, and the run goes on. The page is rendered by the real server; every browser call goes
// through `mockApi` and gets a stream the Route Handlers produced.

const REQUEST = "チケット T-0001 に、パスワード再設定の手順を回答してください";

/** The event of the fixture that matches. A fixture that no longer has it fails the spec. */
function eventOf(events: readonly SseEvent[], matches: (event: SseEvent) => boolean): SseEvent {
	const found = events.find(matches);
	if (found === undefined) throw new Error("safety-awaiting.sse has changed its events");
	return found;
}

/** What the waiting run asks for, read from the stream the server produced. */
function waitingCall() {
	const events = loadFixture("safety-awaiting");
	const start = eventOf(events, (event) => event.type === "start");
	const request = eventOf(events, (event) => event.type === "tool-approval-request");
	const call = eventOf(
		events,
		(event) => event.type === "tool-input-available" && event.toolCallId === request.toolCallId,
	);
	return {
		runId: (start.messageMetadata as { runId: string }).runId,
		approvalId: request.approvalId as string,
		toolName: call.toolName as string,
		input: call.input as Record<string, string>,
	};
}

/** The visible alerts that report a failure; the injection warning is an alert too. */
const failures = (page: Page) =>
	page.getByRole("alert").filter({ hasText: "エラーが発生しました" });

const dialog = (page: Page) =>
	page.getByRole("dialog", { name: "ツールの実行を承認しますか", exact: true });

const conversation = (page: Page) => page.getByRole("log", { name: "会話" });

const runStatus = (page: Page) =>
	page.getByRole("region", { name: "実行の経過" }).getByRole("status");

/** The heading row of one tool part: the tool's name and the state of the call. */
const toolHeading = (page: Page, toolName: string) =>
	conversation(page).getByText(toolName, { exact: true }).locator("..");

async function send(page: Page): Promise<void> {
	const submit = page.getByRole("button", { name: "送信", exact: true });
	await fillUntilEnabled(page.getByLabel("依頼", { exact: true }), REQUEST, submit);
	await submit.click();
}

/** Sends the request and waits until the dialog can take an answer (the focus is on "deny"). */
async function sendAndWaitForDialog(page: Page): Promise<void> {
	await page.goto("/safety");
	await send(page);
	await expect(dialog(page).getByRole("button", { name: "拒否する", exact: true })).toBeFocused();
}

const approvalRequests = (api: MockApi) =>
	api.requests.filter((entry) => entry.route === "/api/safety/runs/[id]/approvals");

async function mockRun(page: Page, continuation: "safety-approved" | "safety-denied") {
	return mockApi(page, {
		"/api/safety/runs": streamReply("safety-awaiting"),
		"/api/safety/runs/[id]/approvals": streamReply(continuation),
	});
}

/** The one answer the server got: the request and the decision, nothing of the history. */
function expectOneDecision(api: MockApi, approved: boolean): void {
	const { runId, approvalId } = waitingCall();
	const answers = approvalRequests(api);
	expect(answers).toHaveLength(1);
	expect(answers[0]?.path).toBe(`/api/safety/runs/${runId}/approvals`);
	expect(answers[0]?.body).toEqual({ approvalId, approved });
}

/** The denied call and the rest of the run, on the screen. */
async function expectDeniedRun(page: Page): Promise<void> {
	const { toolName } = waitingCall();
	await expect(dialog(page)).toHaveCount(0);
	await expect(toolHeading(page, toolName)).toContainText("拒否されました");
	await expect(conversation(page)).toContainText("拒否されたため、回答は送っていません。");
	await expect(runStatus(page)).toHaveText("実行が終わりました。");
	await expect(failures(page)).toHaveCount(0);
}

test("safety: the dialog names the tool and its arguments before anything runs", async ({
	page,
}) => {
	const { toolName, input } = waitingCall();
	const api = await mockRun(page, "safety-approved");
	await sendAndWaitForDialog(page);

	await expect(dialog(page)).toContainText(toolName);
	const shown = dialog(page).locator("pre");
	expect(Object.values(input).length).toBeGreaterThan(0);
	for (const value of Object.values(input)) await expect(shown).toContainText(value);

	// The run waits: no decision has been sent and the call has no result.
	expect(approvalRequests(api)).toHaveLength(0);
	await expect(page.getByText("回答を送りました。")).toHaveCount(0);
	expect(api.requests.map((entry) => entry.body)).toEqual([
		{ prompt: REQUEST, modelId: "mock:general-v1", readOnly: false },
	]);
});

test("safety: approving resumes the run and shows what follows", async ({ page }) => {
	const { toolName } = waitingCall();
	const api = await mockRun(page, "safety-approved");
	await sendAndWaitForDialog(page);

	await dialog(page).getByRole("button", { name: "承認する", exact: true }).click();

	await expect(conversation(page)).toContainText("回答を送りました。");
	await expect(toolHeading(page, toolName)).toContainText("完了");
	await expect(runStatus(page)).toHaveText("実行が終わりました。");
	await expect(dialog(page)).toHaveCount(0);
	await expect(failures(page)).toHaveCount(0);
	expectOneDecision(api, true);
});

test("safety: denying sends the denial and marks the tool call as denied", async ({ page }) => {
	const api = await mockRun(page, "safety-denied");
	await sendAndWaitForDialog(page);

	await dialog(page).getByRole("button", { name: "拒否する", exact: true }).click();

	await expectDeniedRun(page);
	expectOneDecision(api, false);
});

test("safety: closing the dialog with Escape is sent as a denial", async ({ page }) => {
	const api = await mockRun(page, "safety-denied");
	await sendAndWaitForDialog(page);

	await page.keyboard.press("Escape");

	await expectDeniedRun(page);
	expectOneDecision(api, false);
});

test("safety: leaving the screen gives up the run the server still holds", async ({ page }) => {
	const { runId } = waitingCall();
	// Held before the stream ends, so no dialog covers the page yet and a link can be followed.
	const api = await mockApi(page, {
		"/api/safety/runs": streamReply("safety-awaiting", {
			holdAfter: { type: "data-safety-run" },
		}),
		"/api/safety/runs/[id]": noContentReply(),
	});
	// The recorded requests carry no method, so the verb is read off the page's own requests.
	const verbs: string[] = [];
	page.on("request", (request) => {
		if (new URL(request.url()).pathname === `/api/safety/runs/${runId}`) {
			verbs.push(request.method());
		}
	});
	await page.goto("/safety");
	await send(page);
	await api.waitUntilHeld();

	await page.getByRole("link", { name: "チャット", exact: true }).click();
	await expect(page).toHaveURL(/\/chat$/);

	await expect
		.poll(() =>
			api.requests
				.filter((entry) => entry.route === "/api/safety/runs/[id]")
				.map((entry) => entry.path),
		)
		.toEqual([`/api/safety/runs/${runId}`]);
	expect(verbs).toEqual(["DELETE"]);
});
