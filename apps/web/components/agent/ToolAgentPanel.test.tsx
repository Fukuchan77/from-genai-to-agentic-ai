import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ToolAgentPanel } from "./ToolAgentPanel";

// useChat is replaced so the test controls status and messages without a network.
const chat = vi.hoisted(() => ({
	state: {
		messages: [] as unknown[],
		status: "ready" as string,
		error: undefined as Error | undefined,
	},
	options: undefined as { transport?: unknown } | undefined,
	sendMessage: vi.fn(async () => {}),
	stop: vi.fn(async () => {}),
	regenerate: vi.fn(async () => {}),
	clearError: vi.fn(),
}));

vi.mock("@ai-sdk/react", () => ({
	useChat: (options: { transport?: unknown }) => {
		chat.options = options;
		return {
			...chat.state,
			sendMessage: chat.sendMessage,
			stop: chat.stop,
			regenerate: chat.regenerate,
			clearError: chat.clearError,
		};
	},
}));

const MODELS = [
	{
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
	},
] as const;
const PERSONAS = [{ id: "general-assistant", title: "汎用アシスタント" }] as const;

const RUN = {
	stopReason: "completed",
	steps: 2,
	totalTokens: { input: 10, output: 4, cacheRead: 0, reasoning: 0 },
	elapsedMs: 120,
	toolsCalled: ["weather"],
	error: undefined,
};

const METADATA = {
	modelId: "mock:general-v1",
	modelName: "Deterministic Mock Model",
	provider: "mock",
	personaId: "general-assistant",
	personaVersion: "1",
	disabledTools: [
		{ name: "webSearch", reason: "必要な設定が未設定です。", requiredEnv: ["FROM_SERVER_ONLY"] },
	],
};

function renderPanel() {
	return render(
		<ToolAgentPanel
			models={MODELS}
			defaultModelId="mock:general-v1"
			personas={PERSONAS}
			defaultPersonaId="general-assistant"
		/>,
	);
}

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.releasePointerCapture ??= () => {};
	Element.prototype.setPointerCapture ??= () => {};
	Element.prototype.scrollIntoView ??= () => {};
});

beforeEach(() => {
	chat.state = { messages: [], status: "ready", error: undefined };
	chat.options = undefined;
	vi.clearAllMocks();
});
afterEach(cleanup);

describe("ToolAgentPanel", () => {
	it("posts to the agent route with the selected model and persona", () => {
		renderPanel();
		expect(((chat.options?.transport ?? {}) as { api?: string }).api).toBe("/api/agent/tools");

		fireEvent.change(screen.getByLabelText("メッセージ"), { target: { value: "東京の天気" } });
		fireEvent.click(screen.getByRole("button", { name: "送信" }));

		expect(chat.sendMessage).toHaveBeenCalledWith(
			{ text: "東京の天気" },
			{ body: { modelId: "mock:general-v1", personaId: "general-assistant" } },
		);
	});

	it("draws tool parts between the text around them, with the run summary and disabled notice", () => {
		chat.state.messages = [
			{ id: "u1", role: "user", parts: [{ type: "text", text: "東京の天気" }] },
			{
				id: "a1",
				role: "assistant",
				metadata: { ...METADATA, run: RUN },
				parts: [
					{ type: "text", text: "調べます。" },
					{
						type: "tool-weather",
						toolCallId: "c1",
						state: "output-available",
						input: { city: "Tokyo" },
						output: { ok: true, data: { cityLabel: "東京", condition: "快晴", temperatureC: 22 } },
					},
					{ type: "text", text: "東京は快晴です。" },
				],
			},
		];
		renderPanel();

		const log = screen.getByRole("log", { name: "会話" });
		const order = ["調べます。", "22°C", "東京は快晴です。"].map((text) =>
			log.textContent?.indexOf(text),
		);
		expect(order).toEqual([...order].sort((a, b) => (a ?? 0) - (b ?? 0)));
		expect(within(log).getByRole("region", { name: "天気" })).toBeTruthy();
		expect(within(log).getByRole("status", { name: "実行サマリ" })).toBeTruthy();
		expect(screen.getByText("FROM_SERVER_ONLY")).toBeTruthy();
	});

	it("shows an interrupted display when a finished answer has no run summary", () => {
		chat.state.messages = [
			{ id: "u1", role: "user", parts: [{ type: "text", text: "x" }] },
			{ id: "a1", role: "assistant", parts: [{ type: "text", text: "途中" }] },
		];
		renderPanel();

		expect(screen.getByText("中断")).toBeTruthy();
	});

	it("shows an error display for the last answer when the request failed", () => {
		chat.state.error = new Error(JSON.stringify({ code: "unexpected", message: "失敗しました。" }));
		chat.state.messages = [
			{ id: "u1", role: "user", parts: [{ type: "text", text: "x" }] },
			{ id: "a1", role: "assistant", parts: [{ type: "text", text: "途中" }] },
		];
		renderPanel();

		expect(screen.getByRole("status", { name: "実行サマリ" }).textContent).toContain("エラー");
		expect(screen.getByRole("alert").textContent).toContain("失敗しました。");
	});

	it("hides the run summary of the answer that is still streaming and offers stop", () => {
		chat.state.status = "streaming";
		chat.state.messages = [
			{ id: "u1", role: "user", parts: [{ type: "text", text: "x" }] },
			{ id: "a1", role: "assistant", parts: [{ type: "text", text: "途中" }] },
		];
		renderPanel();

		expect(screen.queryByRole("status", { name: "実行サマリ" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "停止" }));
		expect(chat.stop).toHaveBeenCalledTimes(1);
	});
});

const warningPart = (kinds: unknown, source: unknown) => ({
	type: "data-injection-warning",
	data: { kinds, source },
});

/** One finished turn: the user's message and the answer with the given parts. */
const turn = (n: number, ...parts: unknown[]) => [
	{ id: `u${n}`, role: "user", parts: [{ type: "text", text: `質問 ${n}` }] },
	{ id: `a${n}`, role: "assistant", parts: [...parts, { type: "text", text: `回答 ${n}` }] },
];

/** The text of each warning in the answer that shows it, in reading order. */
function warningsByMessage(): string[][] {
	return within(screen.getByRole("log", { name: "会話" }))
		.getAllByRole("listitem")
		.filter((item) => item.parentElement?.tagName === "OL")
		.map((item) =>
			within(item)
				.queryAllByRole("alert")
				.map((alert) => alert.textContent ?? ""),
		);
}

describe("ToolAgentPanel injection warnings", () => {
	it("shows the warning with its source in the answer that carried it", () => {
		chat.state.messages = turn(1, warningPart(["instruction-override"], "webSearch"));
		renderPanel();

		const [asked, answered] = warningsByMessage();
		expect(asked).toEqual([]);
		expect(answered).toHaveLength(1);
		expect(answered?.[0]).toContain("webSearch");
		expect(answered?.[0]).toContain("指示の上書き");
	});

	it("shows nothing when no warning was reported", () => {
		chat.state.messages = turn(1);
		renderPanel();

		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("shows every different warning of one answer", () => {
		chat.state.messages = turn(
			1,
			warningPart(["instruction-override"], "webSearch"),
			warningPart(["instruction-override"], "readFile"),
			warningPart(["role-impersonation"], "webSearch"),
		);
		renderPanel();

		expect(warningsByMessage()[1]).toHaveLength(3);
	});

	it("shows identical warnings of one answer once, whatever order the kinds come in", () => {
		chat.state.messages = turn(
			1,
			warningPart(["instruction-override", "delimiter-escape"], "webSearch"),
			warningPart(["delimiter-escape", "instruction-override", "delimiter-escape"], "webSearch"),
		);
		renderPanel();

		expect(warningsByMessage()[1]).toHaveLength(1);
		expect(screen.getAllByText("区切りの脱出")).toHaveLength(1);
	});

	it("does not repeat a warning that a later turn reports again from the history", () => {
		const warning = warningPart(["instruction-override"], "webSearch");
		chat.state.messages = [...turn(1, warning), ...turn(2, warning), ...turn(3, warning)];
		renderPanel();

		expect(warningsByMessage().map((alerts) => alerts.length)).toEqual([0, 1, 0, 0, 0, 0]);
	});

	it("shows a new source or a new kind that arrives with repeated warnings", () => {
		const old = warningPart(["instruction-override"], "webSearch");
		chat.state.messages = [
			...turn(1, old),
			...turn(2, old, warningPart(["instruction-override"], "readFile")),
			...turn(3, old, warningPart(["tool-call-induction"], "webSearch")),
		];
		renderPanel();

		const shown = warningsByMessage();
		expect(shown[3]).toHaveLength(1);
		expect(shown[3]?.[0]).toContain("readFile");
		expect(shown[5]).toHaveLength(1);
		expect(shown[5]?.[0]).toContain("ツール呼び出しの誘導");
	});

	// The source is only the tool's name, so a second bad page from the same tool reads the same.
	it("shows a warning again when a later turn reports it more times than before", () => {
		const warning = warningPart(["instruction-override"], "webSearch");
		chat.state.messages = [
			...turn(1, warning),
			...turn(2, warning, warning),
			...turn(3, warning, warning),
		];
		renderPanel();

		expect(warningsByMessage().map((alerts) => alerts.length)).toEqual([0, 1, 0, 1, 0, 0]);
	});

	it("skips unreadable warning parts and keeps the rest of the screen", () => {
		chat.state.messages = turn(
			1,
			{ type: "data-injection-warning" },
			{ type: "data-injection-warning", data: null },
			{ type: "data-injection-warning", data: "instruction-override" },
			warningPart(undefined, "a"),
			warningPart("instruction-override", "b"),
			warningPart([], "c"),
			warningPart([1, null, { kind: "x" }, ""], "d"),
		);
		renderPanel();

		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.getByText("回答 1")).toBeTruthy();
	});

	it("keeps a warning whose source or some kinds are unreadable", () => {
		chat.state.messages = turn(
			1,
			warningPart([{}, "delimiter-escape"], { url: "x" }),
			warningPart(["role-impersonation"], ""),
		);
		renderPanel();

		const alerts = warningsByMessage()[1];
		expect(alerts).toHaveLength(2);
		expect(alerts?.[0]).toContain("出所: 不明");
		expect(alerts?.[0]).toContain("区切りの脱出");
		expect(alerts?.[1]).toContain("出所: 不明");
	});
});
