import { PlatformError } from "@platform/ai-core/errors";
import type { RagEvent, RagResult, RetrievalTrace } from "@platform/ai-core/rag";
import { describe, expect, it } from "vitest";
import { GuardError, parseStreamErrorText } from "./errors";
import { toRagStreamError, writeRagEvents } from "./rag-stream";

type Part = { type: string; [key: string]: unknown };

function collector() {
	const parts: Part[] = [];
	return { parts, writer: { write: (part: Part) => void parts.push(part) } };
}

async function* events(...items: RagEvent[]): AsyncGenerator<RagEvent, void> {
	for (const item of items) yield item;
}

const TRACE = {
	settings: { topK: 5, minSimilarity: 0.5, pool: 20, methods: {} },
	vector: [],
	fullText: [],
	fused: [],
	rerank: { status: "disabled" },
	final: [],
	stages: [],
} as unknown as RetrievalTrace;

const RESULT: RagResult = {
	answer: "回答 [1]",
	citations: [],
	removedCitations: [],
	noEvidence: false,
	rerank: { status: "disabled" },
	settings: TRACE.settings,
	usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3, cacheReadTokens: 0 },
};

const textOf = (parts: readonly Part[]) =>
	parts
		.filter((part) => part.type === "text-delta")
		.map((part) => part.delta)
		.join("");

const deltas = (...texts: string[]): RagEvent[] =>
	texts.map((text) => ({ type: "text-delta", text }));

describe("writeRagEvents", () => {
	it("maps a stage event to data-rag-stage with an id per stage, so later events overwrite", async () => {
		const { parts, writer } = collector();
		await writeRagEvents(
			events(
				{ type: "stage", stage: "vector-search", status: "running" },
				{ type: "stage", stage: "vector-search", status: "done", detail: "3 件" },
				{ type: "stage", stage: "fusion", status: "skipped", detail: "無効" },
			),
			writer,
		);
		expect(parts).toEqual([
			{
				type: "data-rag-stage",
				id: "stage-vector-search",
				data: { stage: "vector-search", status: "running" },
			},
			{
				type: "data-rag-stage",
				id: "stage-vector-search",
				data: { stage: "vector-search", status: "done", detail: "3 件" },
			},
			{
				type: "data-rag-stage",
				id: "stage-fusion",
				data: { stage: "fusion", status: "skipped", detail: "無効" },
			},
		]);
	});

	it("maps the trace to data-rag-trace under the fixed id 'trace'", async () => {
		const { parts, writer } = collector();
		await writeRagEvents(
			events({ type: "trace", trace: TRACE }, { type: "trace", trace: TRACE }),
			writer,
		);
		expect(parts.map((part) => [part.type, part.id])).toEqual([
			["data-rag-trace", "trace"],
			["data-rag-trace", "trace"],
		]);
		expect(parts[0]?.data).toEqual(TRACE);
	});

	it("maps text deltas to one text-start, the deltas, and a text-end before the result", async () => {
		const { parts, writer } = collector();
		await writeRagEvents(
			events(
				{ type: "text-delta", text: "答え" },
				{ type: "text-delta", text: "です" },
				{ type: "result", result: RESULT },
			),
			writer,
		);
		expect(parts.map((part) => part.type)).toEqual([
			"text-start",
			"text-delta",
			"text-end",
			"data-rag-result",
		]);
		const id = parts[0]?.id;
		expect(typeof id).toBe("string");
		expect(
			parts.filter((part) => part.type.startsWith("text")).every((part) => part.id === id),
		).toBe(true);
		// Deltas are gathered until a line ends or the part does, so these two arrive together.
		expect(textOf(parts)).toBe("答えです");
	});

	it("maps the result to data-rag-result under the fixed id 'result'", async () => {
		const { parts, writer } = collector();
		await writeRagEvents(events({ type: "result", result: RESULT }), writer);
		expect(parts).toEqual([{ type: "data-rag-result", id: "result", data: RESULT }]);
	});

	it("writes no text parts when the answer has no text", async () => {
		const { parts, writer } = collector();
		await writeRagEvents(events({ type: "trace", trace: TRACE }), writer);
		expect(parts.some((part) => part.type.startsWith("text"))).toBe(false);
	});

	it("sends no data-rag-result when the event stream is cut by an abort", async () => {
		const { parts, writer } = collector();
		async function* aborted(): AsyncGenerator<RagEvent, void> {
			yield { type: "text-delta", text: "途中" };
			throw new DOMException("aborted", "AbortError");
		}
		await expect(writeRagEvents(aborted(), writer)).rejects.toThrow("aborted");
		expect(parts.some((part) => part.type === "data-rag-result")).toBe(false);
		expect(parts.some((part) => part.type === "text-end")).toBe(false);
	});

	it("propagates the failure of the event stream to the caller", async () => {
		const { writer } = collector();
		async function* failing(): AsyncGenerator<RagEvent, void> {
			yield { type: "stage", stage: "vector-search", status: "running" };
			throw new PlatformError("provider-unavailable", "失敗しました。");
		}
		await expect(writeRagEvents(failing(), writer)).rejects.toMatchObject({
			code: "provider-unavailable",
		});
	});
});

describe("writeRagEvents: the answer is sanitized while it streams", () => {
	it.each([
		["a script cut inside its tag", ["前<scr", "ipt>alert(1)</scr", "ipt>後"]],
		["an executable link cut inside its scheme", ["前[後](java", "script:alert(1))"]],
		["an executable link cut between `]` and `(`", ["前[後]", "(javascript:alert(1))"]],
		["a tag with a line break inside", ["前<img src=x\n", " onerror=alert(1)>後"]],
	])("removes %s", async (_name, texts) => {
		const { parts, writer } = collector();
		await writeRagEvents(events(...deltas(...texts), { type: "result", result: RESULT }), writer);
		expect(textOf(parts)).toBe("前後");
		for (const part of parts.filter((one) => one.type === "text-delta")) {
			expect(part.delta).not.toMatch(/<scr|<img|javascript|alert/);
		}
	});

	it("removes it even when every character is a delta of its own", async () => {
		const { parts, writer } = collector();
		const text = "前<script>alert(1)</script>\n[後](javascript:alert(1))\n";
		await writeRagEvents(events(...deltas(...text), { type: "result", result: RESULT }), writer);
		expect(textOf(parts)).toBe("前\n後\n");
	});

	it("keeps citations, Markdown and code types in the streamed text", async () => {
		const { parts, writer } = collector();
		const texts = [
			"## 見出し\n- 項目 [1]",
			"[2, 3]\n- `Array<string>`",
			" と [資料](https://example.com)",
		];
		await writeRagEvents(events(...deltas(...texts), { type: "result", result: RESULT }), writer);
		expect(textOf(parts)).toBe(texts.join(""));
	});

	it("sends what is settled before a later stage, so the order of the events is kept", async () => {
		const { parts, writer } = collector();
		await writeRagEvents(
			events(...deltas("答え"), { type: "stage", stage: "fusion", status: "done" }),
			writer,
		);
		expect(parts.map((part) => part.type)).toEqual(["text-start", "text-delta", "data-rag-stage"]);
	});

	it("writes a finished line while the source is still working on the next event", async () => {
		const { parts, writer } = collector();
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		async function* slow(): AsyncGenerator<RagEvent, void> {
			yield { type: "text-delta", text: "一行目\n" };
			await gate;
			yield { type: "result", result: RESULT };
		}

		const written = writeRagEvents(slow(), writer);
		await new Promise((resolve) => setTimeout(resolve, 20));
		const early = textOf(parts);
		release();
		await written;

		expect(early).toBe("一行目\n");
	});

	it("sanitizes what was held back when the stream fails, and then fails as the source did", async () => {
		const { parts, writer } = collector();
		const failure = new PlatformError("provider-unavailable", "失敗しました。");
		async function* failing(): AsyncGenerator<RagEvent, void> {
			yield { type: "text-delta", text: "前<img src=x onerror=alert(1)" };
			throw failure;
		}
		await expect(writeRagEvents(failing(), writer)).rejects.toBe(failure);
		expect(textOf(parts)).toBe("前");
		expect(parts.some((part) => part.type === "text-end")).toBe(false);
	});

	it("closes the event stream when the writer fails, so retrieval does not run on", async () => {
		let closed = false;
		async function* endless(): AsyncGenerator<RagEvent, void> {
			try {
				for (;;) yield { type: "stage", stage: "fusion", status: "running" };
			} finally {
				closed = true;
			}
		}
		const failure = new Error("closed");
		const writer = {
			write: () => {
				throw failure;
			},
		};
		await expect(writeRagEvents(endless(), writer)).rejects.toBe(failure);
		expect(closed).toBe(true);
	});
});

describe("writeRagEvents: the result and the trace are sanitized", () => {
	const DIRTY = "前<script>alert(1)</script>[後](javascript:alert(1))";

	const resultWith = (s: string): RagResult => ({
		...RESULT,
		answer: `${s} [1]`,
		citations: [
			{
				chunkId: "c1",
				label: 1,
				documentId: "d1",
				documentTitle: s,
				locator: { kind: "heading", path: [s] },
				excerpt: s,
				cited: true,
			},
		],
	});

	const traceWith = (s: string): RetrievalTrace => {
		const row = {
			chunk: {
				id: "c1",
				documentId: "d1",
				documentTitle: s,
				ordinal: 0,
				headingPath: [s],
				page: null,
				body: s,
			},
			score: 1,
		};
		return {
			...TRACE,
			hypotheticalAnswer: s,
			subQueries: [s],
			vector: [{ query: s, candidates: [row] }],
			fullText: [{ query: s, candidates: [row] }],
			fused: [row],
			reranked: [row],
			final: [row],
		};
	};

	it("removes scripts and executable links from the answer and the citation cards", async () => {
		const { parts, writer } = collector();
		await writeRagEvents(events({ type: "result", result: resultWith(DIRTY) }), writer);
		expect(parts[0]?.data).toEqual(resultWith("前後"));
	});

	it("removes them from the intermediate results as well", async () => {
		const { parts, writer } = collector();
		await writeRagEvents(events({ type: "trace", trace: traceWith(DIRTY) }), writer);
		expect(parts[0]?.data).toEqual(traceWith("前後"));
	});

	it("removes them from a stage's detail", async () => {
		const { parts, writer } = collector();
		await writeRagEvents(
			events({ type: "stage", stage: "rerank", status: "skipped", detail: DIRTY }),
			writer,
		);
		expect(parts[0]?.data).toEqual({ stage: "rerank", status: "skipped", detail: "前後" });
	});
});

describe("toRagStreamError", () => {
	it("keeps the code and the Japanese message of a platform error", () => {
		const text = toRagStreamError(new PlatformError("output-invalid", "出力が不正です。"));
		expect(parseStreamErrorText(text)).toEqual({
			code: "output-invalid",
			message: "出力が不正です。",
		});
	});

	it("keeps a guard error's code", () => {
		const text = toRagStreamError(new GuardError("rate-limited", "しばらく待ってください。"));
		expect(parseStreamErrorText(text).code).toBe("rate-limited");
	});

	it("never forwards the message, stack or SQL of an unexpected error", () => {
		const error = new Error("select * from rag_chunks where key='sk-secret-123' failed");
		const text = toRagStreamError(error);
		expect(text).not.toContain("sk-secret-123");
		expect(text).not.toContain("rag_chunks");
		expect(text).not.toContain("stack");
		expect(parseStreamErrorText(text).code).toBe("unexpected");
	});

	it("does not leak details of a platform error either", () => {
		const text = toRagStreamError(
			new PlatformError("provider-unavailable", "接続できません。", {
				connectionString: "postgres://user:pw@host/db",
			}),
		);
		expect(text).not.toContain("postgres://");
	});
});
