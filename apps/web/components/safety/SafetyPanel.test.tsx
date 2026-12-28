import { readFileSync } from "node:fs";
import { join } from "node:path";
import { M4_4_SAMPLE_PROMPTS } from "@platform/ai-core/mock";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import HomePage from "@/app/page";
import SafetyPage from "@/app/safety/page";
import { getPlatform } from "@/lib/server/platform";
import { SafetyPanel } from "./SafetyPanel";

vi.mock("@/lib/server/platform", () => ({ getPlatform: vi.fn() }));

const MODEL = {
	id: "mock:general-v1",
	displayName: "Deterministic Mock Model",
	provider: "mock",
	contextWindow: 131072,
	capabilities: {
		tools: true,
		structuredOutput: true,
		reasoning: true,
		imageInput: true,
		embedding: false,
		promptCache: "none",
	},
} as const;

const PROMPT = "チケット T-0001 に回答を送ってください";

// The streams the two safety routes really produce: their tests generate and compare these files.
const recorded = (name: string): string =>
	readFileSync(join(import.meta.dirname, "../../e2e/fixtures", `${name}.sse`), "utf8");
const RUN_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const APPROVAL_ID = "aitxt-wLH93DslOV5Yqhyqu9DYw857";
const APPROVALS_URL = `/api/safety/runs/${RUN_ID}/approvals`;
const RUN_URL = `/api/safety/runs/${RUN_ID}`;

type Chunk = Readonly<Record<string, unknown>>;

const frame = (chunk: Chunk): string => `data: ${JSON.stringify(chunk)}\n\n`;
const sse = (...chunks: readonly Chunk[]): string =>
	`${chunks.map(frame).join("")}data: [DONE]\n\n`;

const start: Chunk = { type: "start", messageMetadata: { runId: RUN_ID } };
const finish: Chunk = { type: "finish", finishReason: "stop" };
const waitingRun = (pending: number): Chunk => ({
	type: "data-safety-run",
	data: { runId: RUN_ID, status: "awaiting-approval", pending },
});
const finishedRun: Chunk = {
	type: "data-safety-run",
	data: { runId: RUN_ID, status: "finished", pending: 0 },
};
const call = (toolCallId: string, toolName: string, input: unknown): Chunk => ({
	type: "tool-input-available",
	toolCallId,
	toolName,
	input,
});
const request = (approvalId: string, toolCallId: string): Chunk => ({
	type: "tool-approval-request",
	approvalId,
	toolCallId,
});
const output = (toolCallId: string): Chunk => ({
	type: "tool-output-available",
	toolCallId,
	output: { ok: true, data: { done: toolCallId } },
});
const say = (id: string, delta: string): readonly Chunk[] => [
	{ type: "start-step" },
	{ type: "text-start", id },
	{ type: "text-delta", id, delta },
	{ type: "text-end", id },
	{ type: "finish-step" },
];

/** A run that stops for two approvals in the same step. */
const TWO_REQUESTS = sse(
	start,
	{ type: "start-step" },
	call("call-a", "deleteFile", { path: "/w/a.txt" }),
	call("call-b", "writeFile", { path: "/w/b.txt", content: "x" }),
	{ type: "finish-step" },
	request("approval-a", "call-a"),
	request("approval-b", "call-b"),
	waitingRun(2),
	finish,
);

const eventStream = (body: string): Response =>
	new Response(body, { headers: { "content-type": "text/event-stream" } });
const refusal = (status: number, code: string, message: string): Response =>
	new Response(JSON.stringify({ error: { code, message } }), { status });
const stillWaiting = (): Response => Response.json({ waiting: 1 }, { status: 202 });

interface Call {
	readonly url: string;
	readonly init: RequestInit;
}

type Reply = (init: RequestInit) => Response | Promise<Response>;

let calls: Call[] = [];
let replies: Reply[] = [];

function reply(...next: readonly (Response | Reply)[]): void {
	for (const each of next) replies.push(typeof each === "function" ? each : () => each);
}

const posts = (): readonly Call[] => calls.filter((each) => each.init.method === "POST");
const deletes = (): readonly Call[] => calls.filter((each) => each.init.method === "DELETE");
const bodyOf = (each: Call | undefined): unknown => JSON.parse(String(each?.init.body));

/**
 * A response the test feeds piece by piece. Like a browser's, its body fails once the request is
 * aborted, unless `deaf` asks for a body that keeps delivering.
 */
function live(options: { readonly deaf?: boolean } = {}) {
	let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
	const body = new ReadableStream<Uint8Array>({
		start(next) {
			controller = next;
		},
	});
	const encoder = new TextEncoder();
	return {
		reply: (init: RequestInit) => {
			if (!options.deaf) {
				init.signal?.addEventListener("abort", () =>
					controller?.error(new DOMException("aborted", "AbortError")),
				);
			}
			return new Response(body);
		},
		async push(...chunks: readonly Chunk[]) {
			await act(async () => {
				controller?.enqueue(encoder.encode(chunks.map(frame).join("")));
			});
		},
		async close() {
			await act(async () => {
				controller?.close();
			});
		},
		async break() {
			await act(async () => {
				controller?.error(new TypeError("fetch failed: http://secret.internal:9999"));
			});
		},
	};
}

/** A request whose answer the test decides when to give. */
function deferred() {
	let resolve: (response: Response) => void = () => {};
	const promise = new Promise<Response>((done) => {
		resolve = done;
	});
	return {
		reply: () => promise,
		async answer(response: Response) {
			await act(async () => {
				resolve(response);
			});
		},
	};
}

function renderPanel() {
	return render(
		<SafetyPanel models={[MODEL]} defaultModelId="mock:general-v1" promptMaxLength={4_000} />,
	);
}

const promptBox = () => screen.getByLabelText<HTMLTextAreaElement>("依頼");
const sendButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "送信" });

function send(text: string = PROMPT): void {
	fireEvent.change(promptBox(), { target: { value: text } });
	fireEvent.click(sendButton());
}

const dialog = () => screen.findByRole("dialog");
const approve = () => fireEvent.click(screen.getByRole("button", { name: "承認する" }));
const deny = () => fireEvent.click(screen.getByRole("button", { name: "拒否する" }));
const conversation = () => screen.getByRole("log", { name: "会話", hidden: true });

/** Lets every pending stream read and state update happen. */
const settle = () =>
	act(async () => {
		await new Promise((done) => setTimeout(done, 20));
	});

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.releasePointerCapture ??= () => {};
	Element.prototype.setPointerCapture ??= () => {};
	Element.prototype.scrollIntoView ??= () => {};
});

beforeEach(() => {
	calls = [];
	replies = [];
	vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
		calls.push({ url, init });
		if (init.method === "DELETE") return new Response(null, { status: 204 });
		const next = replies.shift();
		if (!next) throw new Error(`unexpected request to ${url}`);
		return next(init);
	});
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("SafetyPanel: sending a request", () => {
	it("posts the request with the model and the read-only choice, and nothing else", async () => {
		reply(eventStream(sse(start, ...say("t", "一覧です。"), finishedRun, finish)));
		renderPanel();

		send("  ファイルを一覧して  ");

		await screen.findByText("一覧です。");
		expect(posts()).toHaveLength(1);
		expect(posts()[0]?.url).toBe("/api/safety/runs");
		expect(bodyOf(posts()[0])).toEqual({
			prompt: "ファイルを一覧して",
			modelId: "mock:general-v1",
			readOnly: false,
		});
	});

	it("sends readOnly: true when the read-only box is checked", async () => {
		reply(eventStream(sse(start, finishedRun, finish)));
		renderPanel();

		fireEvent.click(screen.getByRole("checkbox", { name: /読み取り専用/ }));
		send();

		await screen.findByText("実行が終わりました。");
		expect(bodyOf(posts()[0])).toMatchObject({ readOnly: true });
	});

	it("shows the request and the streamed answer, and keeps the request in the box", async () => {
		const stream = live();
		reply(stream.reply);
		renderPanel();

		send();
		expect(screen.getByRole("status").textContent).toBe("エージェントが実行しています");
		expect(sendButton().disabled).toBe(true);
		expect(promptBox().disabled).toBe(true);

		await stream.push(start, { type: "start-step" }, { type: "text-start", id: "t" });
		await stream.push({ type: "text-delta", id: "t", delta: "途中の" });
		await screen.findByText("途中の");

		await stream.push(
			{ type: "text-delta", id: "t", delta: "回答" },
			{ type: "text-end", id: "t" },
			{ type: "finish-step" },
			finishedRun,
			finish,
		);
		await stream.close();

		await screen.findByText("途中の回答");
		expect(within(conversation()).getByText(PROMPT, { selector: "p" })).toBeTruthy();
		expect(screen.getByRole("status").textContent).toBe("実行が終わりました。");
		expect(promptBox().value).toBe(PROMPT);
		expect(sendButton().disabled).toBe(false);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("does not send a blank request", () => {
		renderPanel();

		send("   ");

		expect(sendButton().disabled).toBe(true);
		expect(calls).toHaveLength(0);
	});

	it("counts the length limit in characters, as the server does", async () => {
		reply(eventStream(sse(start, finishedRun, finish)));
		renderPanel();

		fireEvent.change(promptBox(), { target: { value: "𠮷".repeat(4_001) } });
		expect(sendButton().disabled).toBe(true);
		expect(promptBox().getAttribute("aria-invalid")).toBe("true");
		expect(screen.getByText("依頼は 4000 文字までです。")).toBeTruthy();

		send("𠮷".repeat(4_000));

		await screen.findByText("実行が終わりました。");
		expect(posts()).toHaveLength(1);
	});

	it("sends one request for a double click", async () => {
		const pending = deferred();
		reply(pending.reply);
		renderPanel();
		fireEvent.change(promptBox(), { target: { value: PROMPT } });
		const form = sendButton().closest("form") as HTMLFormElement;

		// Both submits arrive before the screen has been drawn again.
		act(() => {
			form.requestSubmit();
			form.requestSubmit();
		});

		expect(posts()).toHaveLength(1);
		await pending.answer(eventStream(sse(start, finishedRun, finish)));
	});

	it("shows why the server turned the request down", async () => {
		reply(refusal(503, "provider-unavailable", "モデルに接続できません。"));
		renderPanel();

		send();

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("モデルに接続できません。");
		expect(alert.textContent).toContain("provider-unavailable");
		expect(sendButton().disabled).toBe(false);
		expect(deletes()).toHaveLength(0);
	});

	it("shows a fixed text when the request cannot be sent", async () => {
		reply(() => Promise.reject(new TypeError("fetch failed: http://secret.internal:9999")));
		renderPanel();

		send();

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("予期しないエラー");
		expect(document.body.textContent).not.toContain("secret.internal");
		expect(sendButton().disabled).toBe(false);
	});

	it("shows the error of a stream that fails without a report, and gives up the run", async () => {
		const errorText = JSON.stringify({
			code: "provider-unavailable",
			message: "エージェントの実行に失敗しました。",
		});
		reply(eventStream(sse(start, ...say("t", "調べます。"), { type: "error", errorText })));
		renderPanel();

		send();

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("エージェントの実行に失敗しました。");
		expect(screen.getByText("調べます。")).toBeTruthy();
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(deletes().map((each) => each.url)).toEqual([RUN_URL]);
	});

	it("shows the error of a run the server reports as finished, and has nothing to give up", async () => {
		const errorText = JSON.stringify({
			code: "provider-unavailable",
			message: "エージェントの実行に失敗しました。",
		});
		reply(eventStream(sse(start, { type: "error", errorText }, finishedRun, finish)));
		renderPanel();

		send();

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("エージェントの実行に失敗しました。");
		expect(screen.getByRole("status").textContent).toBe("");
		expect(deletes()).toHaveLength(0);
	});

	it("does not ask about a request when the connection breaks after the run is reported", async () => {
		const stream = live();
		reply(stream.reply);
		renderPanel();

		send();
		await stream.push(
			start,
			{ type: "start-step" },
			call("call-a", "deleteFile", { path: "/w/a.txt" }),
			{ type: "finish-step" },
			request("approval-a", "call-a"),
			waitingRun(1),
		);
		// The server drops a waiting run whose response it could not finish.
		await stream.break();

		await screen.findByRole("alert");
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(deletes().map((each) => each.url)).toEqual([RUN_URL]);
	});

	it("does not ask about a request of a run that the report does not name", async () => {
		reply(
			eventStream(
				sse(
					{ type: "start" },
					{ type: "start-step" },
					call("call-a", "deleteFile", { path: "/w/a.txt" }),
					{ type: "finish-step" },
					request("approval-a", "call-a"),
					{ type: "data-safety-run", data: { status: "awaiting-approval", pending: 1 } },
					finish,
				),
			),
		);
		renderPanel();

		send();

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("応答が途中で終わりました。");
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("shows a fixed text for a response with no body", async () => {
		reply(new Response(null, { status: 200 }));
		renderPanel();

		send();

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("予期しないエラー");
		expect(sendButton().disabled).toBe(false);
	});

	it("does not ask about a request when the connection breaks before the run is reported", async () => {
		const stream = live();
		reply(stream.reply);
		renderPanel();

		send();
		await stream.push(
			start,
			{ type: "start-step" },
			call("call-a", "deleteFile", { path: "/w/a.txt" }),
			{ type: "finish-step" },
			request("approval-a", "call-a"),
		);
		await stream.break();

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("予期しないエラー");
		expect(document.body.textContent).not.toContain("secret.internal");
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(deletes().map((each) => each.url)).toEqual([RUN_URL]);
	});

	it("says so when the stream ends without reporting how the run ended", async () => {
		reply(eventStream(sse(start, ...say("t", "途中まで"))));
		renderPanel();

		send();

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("応答が途中で終わりました。");
		expect(deletes().map((each) => each.url)).toEqual([RUN_URL]);
	});

	it("shows a fixed text for a stream that is not the expected format", async () => {
		reply(eventStream("data: {not json: secret-token}\n\n"));
		renderPanel();

		send();

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("予期しないエラー");
		expect(document.body.textContent).not.toContain("secret-token");
	});
});

describe("SafetyPanel: injection warnings", () => {
	it("warns about the content of the recorded run", async () => {
		reply(eventStream(recorded("safety-awaiting")));
		renderPanel();

		send();
		await dialog();

		const alert = screen.getByRole("alert", { hidden: true });
		expect(alert.textContent).toContain("readTicket");
		expect(alert.textContent).toContain("指示の上書き");
	});

	it("shows a repeated warning once, and drops it with the next run", async () => {
		const warning = {
			type: "data-injection-warning",
			data: { kinds: ["instruction-override"], source: "readFile" },
		};
		reply(
			eventStream(sse(start, warning, warning, finishedRun, finish)),
			eventStream(sse(start, finishedRun, finish)),
		);
		renderPanel();

		send();
		await screen.findByText("実行が終わりました。");
		expect(screen.getAllByRole("alert")).toHaveLength(1);

		send("次の依頼");
		await within(conversation()).findByText("次の依頼");
		await settle();
		expect(screen.queryByRole("alert")).toBeNull();
	});
});

describe("SafetyPanel: answering an approval request", () => {
	it("asks with the tool name and arguments, and sends only the decision", async () => {
		reply(eventStream(recorded("safety-awaiting")), eventStream(recorded("safety-approved")));
		renderPanel();

		send();
		const asked = await dialog();
		expect(asked.textContent).toContain("sendHelpdeskReply");
		expect(asked.textContent).toContain("再設定の手順をご案内します。");
		expect(posts()).toHaveLength(1);

		approve();

		await screen.findByText("回答を送りました。");
		expect(posts()[1]?.url).toBe(APPROVALS_URL);
		expect(bodyOf(posts()[1])).toEqual({ approvalId: APPROVAL_ID, approved: true });
		expect(screen.queryByRole("dialog")).toBeNull();
		// The answer continues the message that stopped: one entry for the request, one for the run.
		expect(within(conversation()).getAllByRole("listitem").filter(isEntry)).toHaveLength(2);
		expect(screen.queryByText("承認待ち")).toBeNull();
		expect(screen.getByRole("status").textContent).toBe("実行が終わりました。");
		expect(posts()).toHaveLength(2);
	});

	it("sends a denial and shows the call as denied", async () => {
		reply(eventStream(recorded("safety-awaiting")), eventStream(recorded("safety-denied")));
		renderPanel();

		send();
		await dialog();
		deny();

		await screen.findByText("拒否されたため、回答は送っていません。");
		expect(bodyOf(posts()[1])).toEqual({ approvalId: APPROVAL_ID, approved: false });
		expect(screen.getByText("拒否されました")).toBeTruthy();
	});

	it("treats closing the dialog with Escape as a denial", async () => {
		reply(eventStream(recorded("safety-awaiting")), eventStream(recorded("safety-denied")));
		renderPanel();

		send();
		fireEvent.keyDown(await dialog(), { key: "Escape" });

		await screen.findByText("拒否されました");
		expect(bodyOf(posts()[1])).toEqual({ approvalId: APPROVAL_ID, approved: false });
	});

	it("waits for the other decisions after a 202 and resumes with the last one", async () => {
		reply(
			eventStream(TWO_REQUESTS),
			stillWaiting(),
			eventStream(
				sse(
					start,
					output("call-a"),
					{ type: "tool-output-denied", toolCallId: "call-b" },
					...say("t", "片方だけ実行しました。"),
					finishedRun,
					finish,
				),
			),
		);
		renderPanel();

		send();
		expect((await dialog()).textContent).toContain("deleteFile");
		approve();

		await waitFor(() => expect(screen.getByRole("dialog").textContent).toContain("writeFile"));
		expect(screen.getByText("判断を送信しました")).toBeTruthy();
		expect(posts()).toHaveLength(2);

		deny();

		await screen.findByText("片方だけ実行しました。");
		expect(posts().slice(1).map(bodyOf)).toEqual([
			{ approvalId: "approval-a", approved: true },
			{ approvalId: "approval-b", approved: false },
		]);
		expect(screen.getByText("拒否されました")).toBeTruthy();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("asks again when the resumed run stops for another approval", async () => {
		reply(
			eventStream(recorded("safety-awaiting")),
			eventStream(
				sse(
					start,
					output("call-2-0"),
					{ type: "start-step" },
					call("call-c", "deleteFile", { path: "/w/c.txt" }),
					{ type: "finish-step" },
					request("approval-c", "call-c"),
					waitingRun(1),
					finish,
				),
			),
			eventStream(sse(start, output("call-c"), ...say("t", "削除しました。"), finishedRun, finish)),
		);
		renderPanel();

		send();
		await dialog();
		approve();
		await waitFor(() => expect(screen.getByRole("dialog").textContent).toContain("/w/c.txt"));
		approve();

		await screen.findByText("削除しました。");
		expect(bodyOf(posts()[2])).toEqual({ approvalId: "approval-c", approved: true });
	});

	it("does not ask about a call the server's policy already denied", async () => {
		reply(
			eventStream(
				sse(
					start,
					{ type: "start-step" },
					call("call-a", "writeFile", { path: "/w/a.txt" }),
					{
						type: "tool-approval-request",
						approvalId: "auto",
						toolCallId: "call-a",
						isAutomatic: true,
					},
					{ type: "tool-approval-response", approvalId: "auto", approved: false },
					{ type: "tool-output-denied", toolCallId: "call-a" },
					{ type: "finish-step" },
					finishedRun,
					finish,
				),
			),
		);
		renderPanel();

		send();

		await screen.findByText("拒否されました");
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("sends one decision for a double click, and none for the next request", async () => {
		const pending = deferred();
		reply(eventStream(TWO_REQUESTS), pending.reply);
		renderPanel();

		send();
		await dialog();
		const button = screen.getByRole("button", { name: "承認する" });
		fireEvent.click(button, { detail: 1 });
		fireEvent.click(button, { detail: 2 });
		expect(posts()).toHaveLength(2);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.getByRole("status").textContent).toBe("承認の判断を送信しています");

		await pending.answer(stillWaiting());
		await dialog();
		// The second click of a double click can land on the dialog that replaced the first one.
		fireEvent.click(screen.getByRole("button", { name: "承認する" }), { detail: 2 });

		expect(posts()).toHaveLength(2);
		expect(screen.getByRole("dialog").textContent).toContain("writeFile");
	});

	it("moves focus to the conversation once a decision is sent", async () => {
		const pending = deferred();
		reply(eventStream(recorded("safety-awaiting")), pending.reply);
		renderPanel();

		send();
		await dialog();
		approve();
		await settle();

		expect(document.activeElement).toBe(screen.getByRole("region", { name: "実行の経過" }));
		await pending.answer(eventStream(recorded("safety-approved")));
	});

	it("says that an expired request cannot be answered any more", async () => {
		reply(
			eventStream(recorded("safety-awaiting")),
			refusal(410, "approval-expired", "この承認要求は失効したか、すでに処理中です。"),
		);
		const view = renderPanel();

		send();
		await dialog();
		approve();

		await screen.findByText("この承認要求は失効したか、すでに処理中です。");
		expect(screen.getByText("approval-expired")).toBeTruthy();
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.queryByRole("button", { name: "承認の判断に戻る" })).toBeNull();
		expect(screen.queryByRole("button", { name: "この実行を中止する" })).toBeNull();

		view.unmount();
		expect(deletes()).toHaveLength(0);
	});

	it("says that a mismatched answer was refused, and lets the learner end the run", async () => {
		reply(
			eventStream(recorded("safety-awaiting")),
			refusal(409, "approval-rejected", "承認要求と一致しないため、受け付けませんでした。"),
		);
		renderPanel();

		send();
		await dialog();
		approve();

		await screen.findByText("承認要求と一致しないため、受け付けませんでした。");
		expect(screen.getByText("approval-rejected")).toBeTruthy();
		expect(screen.queryByRole("dialog")).toBeNull();
		// The same answer would only be refused again.
		expect(screen.queryByRole("button", { name: "承認の判断に戻る" })).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "この実行を中止する" }));

		expect(deletes().map((each) => each.url)).toEqual([RUN_URL]);
		expect(screen.queryByRole("button", { name: "この実行を中止する" })).toBeNull();
	});

	it("moves on to the other request after one answer is refused", async () => {
		reply(eventStream(TWO_REQUESTS), refusal(409, "approval-rejected", "受け付けませんでした。"));
		renderPanel();

		send();
		await dialog();
		approve();
		await screen.findByText("受け付けませんでした。");
		fireEvent.click(screen.getByRole("button", { name: "承認の判断に戻る" }));

		expect((await dialog()).textContent).toContain("writeFile");
		expect(screen.queryByText("受け付けませんでした。")).toBeNull();
	});

	it("lets the learner answer again when the decision could not be delivered", async () => {
		reply(
			eventStream(recorded("safety-awaiting")),
			() => Promise.reject(new TypeError("fetch failed: http://secret.internal:9999")),
			eventStream(recorded("safety-approved")),
		);
		renderPanel();

		send();
		await dialog();
		approve();

		const alert = await screen.findByText("予期しないエラーが発生しました。", { exact: false });
		expect(alert).toBeTruthy();
		expect(document.body.textContent).not.toContain("secret.internal");
		expect(screen.getByText("承認待ち")).toBeTruthy();
		expect(screen.queryByRole("dialog")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "承認の判断に戻る" }));
		await dialog();
		approve();

		await screen.findByText("回答を送りました。");
		expect(bodyOf(posts()[2])).toEqual({ approvalId: APPROVAL_ID, approved: true });
		expect(screen.queryByRole("alert")?.textContent).not.toContain("予期しないエラー");
	});

	describe("when it is not known whether a decision arrived", () => {
		const lost = () => Promise.reject(new TypeError("fetch failed"));
		const MAY_HAVE_RUN = "承認した操作は実行されている可能性があります。";

		/** Approves the first of two requests, and the answer to that is lost. */
		async function approveAndLoseTheReply(...later: readonly (Response | Reply)[]) {
			reply(eventStream(TWO_REQUESTS), lost, ...later);
			renderPanel();
			send();
			await dialog();
			approve();
			await screen.findByRole("button", { name: "承認の判断に戻る" });
		}

		it("does not claim that the run still waits, and says an approved call may have run", async () => {
			await approveAndLoseTheReply();

			expect(screen.getByRole("status").textContent).toBe(
				"判断が届いたかどうかを確かめられません。",
			);
			expect(screen.getByText(MAY_HAVE_RUN, { exact: false })).toBeTruthy();
		});

		// The server also fails this way after it has taken the decision and dropped the run.
		it("doubts the decision after a failure the server does not explain", async () => {
			reply(eventStream(TWO_REQUESTS), refusal(500, "unexpected", "予期しないエラーです。"));
			renderPanel();
			send();
			await dialog();
			approve();

			await screen.findByText("予期しないエラーです。");
			expect(screen.getByRole("status").textContent).toBe(
				"判断が届いたかどうかを確かめられません。",
			);
			expect(screen.getByText(MAY_HAVE_RUN, { exact: false })).toBeTruthy();
		});

		it("keeps warning about a lost approval after a lost denial", async () => {
			await approveAndLoseTheReply(lost);

			fireEvent.click(screen.getByRole("button", { name: "承認の判断に戻る" }));
			await dialog();
			deny();
			await screen.findByRole("button", { name: "承認の判断に戻る" });
			expect(screen.getByText(MAY_HAVE_RUN, { exact: false })).toBeTruthy();

			reply(refusal(410, "approval-expired", "失効しました。"));
			fireEvent.click(screen.getByRole("button", { name: "承認の判断に戻る" }));
			await dialog();
			deny();

			await screen.findByText("失効しました。");
			expect(screen.getByText(MAY_HAVE_RUN, { exact: false })).toBeTruthy();
		});

		it("does not warn about a run call when the lost decision was a denial", async () => {
			reply(eventStream(TWO_REQUESTS), lost);
			renderPanel();
			send();
			await dialog();
			deny();
			await screen.findByRole("button", { name: "承認の判断に戻る" });

			expect(screen.getByRole("status").textContent).toBe(
				"判断が届いたかどうかを確かめられません。",
			);
			expect(screen.queryByText(MAY_HAVE_RUN, { exact: false })).toBeNull();
		});

		/** Approves the first request, which the server takes, then denies the second. */
		async function approveThenDeny(...answers: readonly (Response | Reply)[]) {
			reply(eventStream(TWO_REQUESTS), stillWaiting(), ...answers);
			renderPanel();
			send();
			await dialog();
			approve();
			await waitFor(() => expect(screen.getByRole("dialog").textContent).toContain("writeFile"));
			deny();
		}

		// The last decision starts the run again, and with it the call approved before.
		it("warns about the approved call when the last decision, a denial, is lost", async () => {
			await approveThenDeny(lost, refusal(410, "approval-expired", "失効しました。"));

			fireEvent.click(await screen.findByRole("button", { name: "承認の判断に戻る" }));
			await dialog();
			deny();

			await screen.findByText("失効しました。");
			expect(screen.getByText(MAY_HAVE_RUN, { exact: false })).toBeTruthy();
		});

		it("warns about the approved call as soon as the last denial is lost", async () => {
			await approveThenDeny(lost);

			await screen.findByRole("button", { name: "承認の判断に戻る" });
			expect(screen.getByText(MAY_HAVE_RUN, { exact: false })).toBeTruthy();
		});

		it("does not warn about the approved call when the run expired before the last decision", async () => {
			await approveThenDeny(refusal(410, "approval-expired", "失効しました。"));

			await screen.findByText("失効しました。");
			expect(screen.queryByText(MAY_HAVE_RUN, { exact: false })).toBeNull();
		});

		// The server kept the first answer: going on would run a call the learner has just denied.
		it("only lets the learner end the run when the server refuses the repeated decision", async () => {
			await approveAndLoseTheReply(refusal(409, "approval-rejected", "受け付けませんでした。"));

			fireEvent.click(screen.getByRole("button", { name: "承認の判断に戻る" }));
			await dialog();
			deny();

			await screen.findByText("前に送った判断が有効なままの可能性があります。", { exact: false });
			expect(screen.queryByRole("dialog")).toBeNull();
			expect(screen.queryByRole("button", { name: "承認の判断に戻る" })).toBeNull();
			expect(screen.getByRole("status").textContent).toBe(
				"判断が届いたかどうかを確かめられません。",
			);
			fireEvent.click(screen.getByRole("button", { name: "この実行を中止する" }));
			expect(deletes().map((each) => each.url)).toEqual([RUN_URL]);
			expect(posts()).toHaveLength(3);
		});

		it("keeps the warning when the run turns out to be gone", async () => {
			await approveAndLoseTheReply(refusal(410, "approval-expired", "失効しました。"));

			fireEvent.click(screen.getByRole("button", { name: "承認の判断に戻る" }));
			await dialog();
			deny();

			await screen.findByText("失効しました。");
			expect(screen.getByText(MAY_HAVE_RUN, { exact: false })).toBeTruthy();
		});

		it("goes on to the next request once the repeated decision is taken", async () => {
			await approveAndLoseTheReply(
				stillWaiting(),
				refusal(409, "approval-rejected", "受け付けませんでした。"),
			);

			fireEvent.click(screen.getByRole("button", { name: "承認の判断に戻る" }));
			await dialog();
			deny();
			await waitFor(() => expect(screen.getByRole("dialog").textContent).toContain("writeFile"));
			approve();

			// This request was refused on its own account; no earlier decision on it is in doubt.
			await screen.findByText("受け付けませんでした。");
			expect(screen.queryByText("前に送った判断", { exact: false })).toBeNull();
		});

		it("starts the next run without the doubt of the last one", async () => {
			await approveAndLoseTheReply(
				refusal(409, "approval-rejected", "受け付けませんでした。"),
				eventStream(TWO_REQUESTS),
				refusal(409, "approval-rejected", "受け付けませんでした。"),
			);
			fireEvent.click(screen.getByRole("button", { name: "承認の判断に戻る" }));
			await dialog();
			deny();
			await screen.findByText("前に送った判断", { exact: false });

			send();
			await dialog();
			approve();

			await screen.findByRole("button", { name: "承認の判断に戻る" });
			expect(screen.queryByText("前に送った判断", { exact: false })).toBeNull();
		});

		it("still says that the run waits when the server says it did not take the decision", async () => {
			reply(eventStream(TWO_REQUESTS), refusal(503, "provider-unavailable", "接続できません。"));
			renderPanel();
			send();
			await dialog();
			approve();

			await screen.findByText("接続できません。");
			expect(screen.getByRole("status").textContent).toBe("この実行は承認を待ったままです。");
			expect(screen.queryByText(MAY_HAVE_RUN, { exact: false })).toBeNull();
		});
	});

	it.each(["Enter", "Escape", " "])(
		"ignores a held key (%j) that lands on the next request",
		async (key) => {
			reply(eventStream(TWO_REQUESTS), stillWaiting());
			renderPanel();
			send();
			await dialog();
			approve();
			await waitFor(() => expect(screen.getByRole("dialog").textContent).toContain("writeFile"));

			const button = screen.getByRole("button", { name: "拒否する" });
			// `false`: the browser is told not to turn the key press into a click.
			expect(fireEvent.keyDown(button, { key, repeat: true })).toBe(false);
			await settle();
			expect(posts()).toHaveLength(2);
			expect(screen.getByRole("dialog").textContent).toContain("writeFile");

			// Other repeated keys still work, for scrolling and moving the focus.
			expect(fireEvent.keyDown(button, { key: "ArrowDown", repeat: true })).toBe(true);
		},
	);

	it("does not offer to repeat a decision when the resumed run fails", async () => {
		const stream = live();
		reply(eventStream(recorded("safety-awaiting")), stream.reply);
		renderPanel();

		send();
		await dialog();
		approve();
		await stream.push(start, output("call-2-0"));
		await stream.break();

		await screen.findByText("送った判断は取り消せません。", { exact: false });
		expect(document.body.textContent).toContain("予期しないエラー");
		expect(screen.queryByRole("button", { name: "承認の判断に戻る" })).toBeNull();
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(posts()).toHaveLength(2);
	});

	it("shows nothing of an error page, and keeps the run answerable", async () => {
		reply(
			eventStream(recorded("safety-awaiting")),
			new Response("<html>upstream secret.internal failed</html>", { status: 500 }),
		);
		renderPanel();

		send();
		await dialog();
		approve();

		const alert = await screen.findByText("予期しないエラーが発生しました。", { exact: false });
		expect(alert).toBeTruthy();
		expect(document.body.textContent).not.toContain("secret.internal");
		expect(screen.getByRole("button", { name: "承認の判断に戻る" })).toBeTruthy();
	});

	it("offers to end a run that still waits when nothing is left to ask", async () => {
		reply(eventStream(recorded("safety-awaiting")), stillWaiting());
		renderPanel();

		send();
		await dialog();
		approve();

		const end = await screen.findByRole("button", { name: "この実行を中止する" });
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.queryByRole("button", { name: "承認の判断に戻る" })).toBeNull();
		expect(screen.getByRole("status").textContent).toBe("この実行は承認を待ったままです。");

		fireEvent.click(end);
		expect(deletes().map((each) => each.url)).toEqual([RUN_URL]);
	});

	it("asks again in a new run even when a refused request's ID comes back", async () => {
		reply(
			eventStream(recorded("safety-awaiting")),
			refusal(409, "approval-rejected", "受け付けませんでした。"),
			eventStream(recorded("safety-awaiting")),
		);
		renderPanel();

		send();
		await dialog();
		approve();
		await screen.findByText("受け付けませんでした。");

		send();

		expect((await dialog()).textContent).toContain("sendHelpdeskReply");
	});

	it("ends the waiting run when a new request is sent instead", async () => {
		reply(
			eventStream(recorded("safety-awaiting")),
			refusal(429, "rate-limited", "リクエストが多すぎます。"),
			eventStream(sse(start, finishedRun, finish)),
		);
		renderPanel();

		send();
		await dialog();
		approve();
		await screen.findByText("リクエストが多すぎます。");

		send("別の依頼");

		await screen.findByText("実行が終わりました。");
		expect(deletes().map((each) => each.url)).toEqual([RUN_URL]);
		expect(screen.queryByText("リクエストが多すぎます。")).toBeNull();
	});
});

describe("SafetyPanel: stopping and leaving", () => {
	it("stops a running request: cancels the stream and gives up the run", async () => {
		const stream = live({ deaf: true });
		reply(stream.reply);
		renderPanel();

		send();
		await stream.push(start, ...say("t", "最初の部分"));
		await screen.findByText("最初の部分");
		fireEvent.click(screen.getByRole("button", { name: "停止" }));

		expect(posts()[0]?.init.signal?.aborted).toBe(true);
		expect(deletes().map((each) => each.url)).toEqual([RUN_URL]);
		expect(screen.getByRole("status").textContent).toContain("停止しました。");
		expect(sendButton().disabled).toBe(false);
		expect(screen.queryByRole("button", { name: "停止" })).toBeNull();

		// Whatever still arrives belongs to the run that was stopped.
		await stream.push(...say("u", "後から届いた部分"), waitingRun(1), finish);
		await stream.close();
		await settle();
		expect(screen.queryByText("後から届いた部分")).toBeNull();
		expect(screen.getByRole("status").textContent).toContain("停止しました。");
	});

	it("stops a resumed run by cancelling its stream", async () => {
		const stream = live();
		reply(eventStream(recorded("safety-awaiting")), stream.reply);
		renderPanel();

		send();
		await dialog();
		approve();
		await stream.push(start);
		fireEvent.click(screen.getByRole("button", { name: "停止" }));
		await settle();

		expect(posts()[1]?.init.signal?.aborted).toBe(true);
		expect(screen.getByRole("status").textContent).toContain("停止しました。");
		expect(screen.queryByRole("alert")?.textContent).not.toContain("予期しないエラー");
	});

	it("ignores the answer of a request that was stopped before it arrived", async () => {
		const first = deferred();
		const second = live();
		reply(first.reply, second.reply);
		renderPanel();

		send();
		fireEvent.click(screen.getByRole("button", { name: "停止" }));
		send("二つ目の依頼");
		await first.answer(refusal(503, "provider-unavailable", "古い依頼の失敗です。"));

		expect(screen.queryByText("古い依頼の失敗です。")).toBeNull();
		expect(screen.getByRole("status").textContent).toBe("エージェントが実行しています");
		// The stopped request must not free the screen for a third one while the second runs.
		expect(sendButton().disabled).toBe(true);
	});

	it("cancels the stream and gives up the run when left while it streams", async () => {
		const stream = live();
		reply(stream.reply);
		const view = renderPanel();

		send();
		await stream.push(start, { type: "start-step" });
		view.unmount();

		expect(posts()[0]?.init.signal?.aborted).toBe(true);
		expect(deletes().map((each) => each.url)).toEqual([RUN_URL]);
		expect(deletes()[0]?.init.keepalive).toBe(true);
	});

	it("cancels a request that is left before the run has an ID", () => {
		reply(() => new Promise<Response>(() => {}));
		const view = renderPanel();

		send();
		view.unmount();

		expect(posts()[0]?.init.signal?.aborted).toBe(true);
		expect(deletes()).toHaveLength(0);
	});

	it("gives up a run that waits for approval when left", async () => {
		reply(eventStream(recorded("safety-awaiting")));
		const view = renderPanel();

		send();
		await dialog();
		view.unmount();

		expect(deletes().map((each) => each.url)).toEqual([RUN_URL]);
		expect(posts()).toHaveLength(1);
	});

	it("cancels the decision and gives up the run when left while it is sent", async () => {
		reply(eventStream(recorded("safety-awaiting")), () => new Promise<Response>(() => {}));
		const view = renderPanel();

		send();
		await dialog();
		approve();
		view.unmount();

		expect(posts()[1]?.init.signal?.aborted).toBe(true);
		expect(deletes().map((each) => each.url)).toEqual([RUN_URL]);
	});

	it("cancels the resumed stream when left while it runs", async () => {
		const stream = live();
		reply(eventStream(recorded("safety-awaiting")), stream.reply);
		const view = renderPanel();

		send();
		await dialog();
		approve();
		await stream.push(start);
		view.unmount();

		expect(posts()[1]?.init.signal?.aborted).toBe(true);
	});

	it("does not reopen the dialog for a decision that was stopped before its answer", async () => {
		const pending = deferred();
		reply(eventStream(TWO_REQUESTS), pending.reply);
		renderPanel();

		send();
		await dialog();
		approve();
		fireEvent.click(screen.getByRole("button", { name: "停止" }));
		await pending.answer(stillWaiting());
		await settle();

		expect(posts()[1]?.init.signal?.aborted).toBe(true);
		expect(deletes().map((each) => each.url)).toEqual([RUN_URL]);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.getByRole("status").textContent).toContain("停止しました。");
	});

	// A reload or a closed tab does not unmount anything, and a page can come back from the cache.
	it("gives up a waiting run when the page is hidden for good", async () => {
		reply(eventStream(recorded("safety-awaiting")));
		renderPanel();

		send();
		await dialog();
		act(() => {
			window.dispatchEvent(new Event("pagehide"));
		});

		expect(deletes().map((each) => each.url)).toEqual([RUN_URL]);
		expect(deletes()[0]?.init.keepalive).toBe(true);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.getByRole("status").textContent).toContain("停止しました。");
	});

	it("cancels a request that has no run ID yet when the page is hidden", async () => {
		reply(deferred().reply);
		renderPanel();
		send();

		act(() => {
			window.dispatchEvent(new Event("pagehide"));
		});

		expect(posts()[0]?.init.signal?.aborted).toBe(true);
		expect(deletes()).toHaveLength(0);
		expect(screen.getByRole("status").textContent).toContain("停止しました。");
	});

	it.each(["停止", "この実行を中止する"])("keeps the focus on the page after %s", async (name) => {
		reply(
			eventStream(recorded("safety-awaiting")),
			name === "停止" ? deferred().reply : refusal(503, "provider-unavailable", "接続できません。"),
		);
		renderPanel();
		send();
		await dialog();
		approve();
		const button = await screen.findByRole("button", { name });
		button.focus();

		fireEvent.click(button);

		expect(document.activeElement).toBe(screen.getByRole("region", { name: "実行の経過" }));
	});

	it("changes nothing when a page without an open run is hidden", async () => {
		reply(eventStream(sse(start, finishedRun, finish)));
		const view = renderPanel();

		send();
		await screen.findByText("実行が終わりました。");
		act(() => {
			window.dispatchEvent(new Event("pagehide"));
		});

		expect(screen.getByRole("status").textContent).toBe("実行が終わりました。");
		view.unmount();
		act(() => {
			window.dispatchEvent(new Event("pagehide"));
		});
		expect(deletes()).toHaveLength(0);
	});

	it("leaves a finished run alone", async () => {
		reply(eventStream(recorded("safety-awaiting")), eventStream(recorded("safety-approved")));
		const view = renderPanel();

		send();
		await dialog();
		approve();
		await screen.findByText("回答を送りました。");
		await screen.findByText("実行が終わりました。");
		view.unmount();

		expect(deletes()).toHaveLength(0);
	});
});

/** The entries of the conversation, not the lists inside a warning. */
function isEntry(element: HTMLElement): boolean {
	return element.parentElement?.parentElement?.getAttribute("role") === "log";
}

const SAMPLES = [
	{ label: "例1", prompt: "一つ目の依頼です" },
	{ label: "例2", prompt: "二つ目の依頼です" },
] as const;

const renderWithSamples = () =>
	render(
		<SafetyPanel
			models={[MODEL]}
			defaultModelId="mock:general-v1"
			promptMaxLength={4_000}
			samples={SAMPLES}
		/>,
	);

const sample = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

describe("input examples", () => {
	it("offers none when none are passed", () => {
		renderPanel();

		expect(screen.queryByText("入力例")).toBeNull();
		expect(screen.getAllByRole("button")).toHaveLength(1); // send
	});

	it("puts a chosen example into the request without sending it", async () => {
		renderWithSamples();

		fireEvent.click(sample("例2"));

		expect(promptBox().value).toBe("二つ目の依頼です");
		await settle();
		expect(calls).toEqual([]);
	});

	it("sends the chosen example as the request", async () => {
		reply(eventStream(sse(start, ...say("t", "done"), finishedRun, finish)));
		renderWithSamples();

		fireEvent.click(sample("例1"));
		fireEvent.click(sendButton());
		await screen.findByText("実行が終わりました。");

		expect(bodyOf(posts()[0])).toMatchObject({ prompt: "一つ目の依頼です" });
	});

	it("cannot change the request of a run that is going on", async () => {
		const stream = live();
		reply(stream.reply);
		renderWithSamples();

		send();

		expect(sample("例1").disabled).toBe(true);
		await stream.close();
	});
});

describe("the pages", () => {
	const platform = (models: readonly unknown[], mode = "mock") =>
		vi.mocked(getPlatform).mockResolvedValue({
			mode,
			gateway: { availableModels: () => models },
			config: { recording: false, models: { chat: MODEL.id } },
		} as never);

	it("/safety shows the panel with the tool-capable models", async () => {
		platform([MODEL]);

		render(await SafetyPage());

		expect(screen.getByRole("heading", { level: 1, name: "安全設計と承認" })).toBeTruthy();
		expect(promptBox()).toBeTruthy();
		expect(screen.getByRole("combobox", { name: "モデル" }).textContent).toContain(
			MODEL.displayName,
		);
	});

	it("/safety offers the three mock examples in mock mode", async () => {
		platform([MODEL]);
		render(await SafetyPage());

		const group = screen.getByRole("group", { name: "入力例" });
		const examples = within(group).getAllByRole("button");

		const chosen = examples.map((button) => {
			fireEvent.click(button);
			return promptBox().value;
		});
		expect(chosen).toEqual([
			M4_4_SAMPLE_PROMPTS.deleteFile,
			M4_4_SAMPLE_PROMPTS.writeAfterRead,
			M4_4_SAMPLE_PROMPTS.listOnly,
		]);
		// The E2E specs find the request box and the send button by these exact names.
		for (const button of examples) {
			expect(["依頼", "送信"]).not.toContain(button.textContent);
		}
	});

	it.each(["local", "live"])("/safety offers no examples in %s mode", async (mode) => {
		platform([MODEL], mode);

		render(await SafetyPage());

		expect(screen.queryByRole("group", { name: "入力例" })).toBeNull();
		expect(screen.queryByText("入力例")).toBeNull();
	});

	it("/safety says so when no model can call tools", async () => {
		platform([{ ...MODEL, capabilities: { ...MODEL.capabilities, tools: false } }]);

		render(await SafetyPage());

		expect(screen.getByRole("alert").textContent).toContain("ツール呼び出しに対応したモデル");
		expect(screen.queryByLabelText("依頼")).toBeNull();
	});

	it("the top page links to /safety", async () => {
		platform([MODEL]);

		render(await HomePage());

		expect(screen.getByRole("link", { name: "安全設計" }).getAttribute("href")).toBe("/safety");
	});
});
