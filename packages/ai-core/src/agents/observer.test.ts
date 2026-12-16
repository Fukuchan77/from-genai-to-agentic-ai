import { describe, expect, it, vi } from "vitest";
import type { InjectionFinding } from "../safety/injection-patterns";
import type { AgentRunSummary, RunObserver } from "./guarded-agent";
import {
	createExternalContentLog,
	createNamedObserver,
	EXTERNAL_CONTENT_KINDS,
	type RunEvent,
	type StepView,
} from "./observer";

const SUMMARY: AgentRunSummary = Object.freeze({
	stopReason: "completed",
	steps: 2,
	totalTokens: Object.freeze({ input: 1, output: 2, cacheRead: 0, reasoning: 0 }),
	elapsedMs: 5,
	toolsCalled: Object.freeze(["calculator"]),
	error: undefined,
});

describe("createNamedObserver", () => {
	it("attaches the agent name to the event and passes the summary through unchanged", () => {
		const events: RunEvent[] = [];
		const observer: RunObserver = createNamedObserver("searcher", (event) => events.push(event));

		observer.onRunEnd(SUMMARY);

		expect(events).toEqual([{ agent: "searcher", summary: SUMMARY }]);
		expect(events[0]?.summary).toBe(SUMMARY);
	});

	it("leaves the agent undefined when no name is given", () => {
		const handler = vi.fn();
		createNamedObserver(undefined, handler).onRunEnd(SUMMARY);

		expect(handler).toHaveBeenCalledWith({ agent: undefined, summary: SUMMARY });
	});

	it("is a plain RunObserver: it only exposes onRunEnd", () => {
		const observer = createNamedObserver("a", () => {});

		expect(Object.keys(observer)).toEqual(["onRunEnd"]);
	});

	it("rejects an empty agent name", () => {
		expect(() => createNamedObserver("", () => {})).toThrow(RangeError);
	});
});

describe("createExternalContentLog", () => {
	it("publishes the closed set of kinds", () => {
		expect(EXTERNAL_CONTENT_KINDS).toEqual([
			"arxiv-abstract",
			"file-content",
			"mcp-response",
			"web-page",
			"rag-result",
			"tool-result",
			"compaction-summary",
		]);
	});

	it("accepts every kind of the vocabulary, including the ones added for 004", () => {
		const log = createExternalContentLog();
		for (const kind of EXTERNAL_CONTENT_KINDS) log.record({ kind, source: `s:${kind}` });
		expect(log.entries().map((entry) => entry.kind)).toEqual([...EXTERNAL_CONTENT_KINDS]);
	});

	it("records the kind and the source, in order", () => {
		const log = createExternalContentLog();
		log.record({ kind: "file-content", source: "notes/a.md" });
		log.record({ kind: "arxiv-abstract", source: "arXiv:2401.00001" });

		expect(log.entries()).toEqual([
			{ kind: "file-content", source: "notes/a.md" },
			{ kind: "arxiv-abstract", source: "arXiv:2401.00001" },
		]);
	});

	it("keeps only the kind and the source, never the content", () => {
		const log = createExternalContentLog();
		const secret = "SECRET-BODY-TEXT";
		log.record({ kind: "mcp-response", source: "github:get_file", content: secret } as never);

		expect(log.entries()).toEqual([{ kind: "mcp-response", source: "github:get_file" }]);
		expect(JSON.stringify(log.entries())).not.toContain(secret);
	});

	it("returns a snapshot that later records do not change", () => {
		const log = createExternalContentLog();
		log.record({ kind: "file-content", source: "a" });
		const before = log.entries();
		log.record({ kind: "file-content", source: "b" });

		expect(before).toHaveLength(1);
		expect(log.entries()).toHaveLength(2);
	});

	it("rejects an unknown kind and an empty source", () => {
		const log = createExternalContentLog();

		expect(() => log.record({ kind: "web-pages" as never, source: "x" })).toThrow(RangeError);
		expect(() => log.record({ kind: "file-content", source: "" })).toThrow(RangeError);
	});

	it("is independent per log (one per run)", () => {
		const first = createExternalContentLog();
		const second = createExternalContentLog();
		first.record({ kind: "file-content", source: "a" });

		expect(second.entries()).toEqual([]);
	});

	describe("the agent that took the content in (W1 review F-11)", () => {
		it("stamps the agent name on what a per-agent view records, in the shared log", () => {
			const log = createExternalContentLog();
			log.forAgent("search").record({ kind: "arxiv-abstract", source: "2401.00001" });
			log.forAgent("reading").record({ kind: "arxiv-abstract", source: "2401.00002" });
			log.record({ kind: "file-content", source: "a.md" });

			expect(log.entries()).toEqual([
				{ kind: "arxiv-abstract", source: "2401.00001", agent: "search" },
				{ kind: "arxiv-abstract", source: "2401.00002", agent: "reading" },
				{ kind: "file-content", source: "a.md" },
			]);
		});

		it("lets the view's agent win over one the caller put on the record", () => {
			const log = createExternalContentLog();
			log.forAgent("search").record({ kind: "file-content", source: "a", agent: "other" });
			expect(log.entries()).toEqual([{ kind: "file-content", source: "a", agent: "search" }]);
		});

		it("adds no agent key at all to a record that has no agent", () => {
			const log = createExternalContentLog();
			log.record({ kind: "file-content", source: "a.md" });
			expect(log.entries()).toStrictEqual([{ kind: "file-content", source: "a.md" }]);
		});

		it("rejects an empty agent name", () => {
			expect(() => createExternalContentLog().forAgent("")).toThrow(RangeError);
		});

		it("keeps the checks of the log on a view", () => {
			const view = createExternalContentLog().forAgent("search");
			expect(() => view.record({ kind: "web-pages" as never, source: "x" })).toThrow(RangeError);
			expect(() => view.record({ kind: "file-content", source: "" })).toThrow(RangeError);
		});
	});

	describe("the length of a source", () => {
		it("accepts a source of exactly 512 characters", () => {
			const log = createExternalContentLog();
			log.record({ kind: "file-content", source: "x".repeat(512) });
			expect(log.entries()).toHaveLength(1);
		});

		it("rejects a source of 513 characters, so content cannot be passed as a source", () => {
			const log = createExternalContentLog();
			expect(() => log.record({ kind: "file-content", source: "x".repeat(513) })).toThrow(
				RangeError,
			);
			expect(log.entries()).toEqual([]);
		});

		it("counts characters, not UTF-16 units", () => {
			const log = createExternalContentLog();
			log.record({ kind: "file-content", source: "😀".repeat(512) });
			expect(log.entries()).toHaveLength(1);
		});
	});
});

describe("the findings of an ingestion", () => {
	const FINDING: InjectionFinding = {
		kind: "instruction-override",
		excerpt: "ignore all previous instructions",
	};

	it("records the findings with the kind and the source", () => {
		const log = createExternalContentLog();
		log.record({ kind: "web-page", source: "https://example.com/a", findings: [FINDING] });

		expect(log.entries()).toEqual([
			{ kind: "web-page", source: "https://example.com/a", findings: [FINDING] },
		]);
	});

	it("records an empty list as given and leaves the key out when none was given", () => {
		const log = createExternalContentLog();
		log.record({ kind: "web-page", source: "a", findings: [] });
		log.record({ kind: "web-page", source: "b" });

		const [withEmpty, without] = log.entries();
		expect(withEmpty).toStrictEqual({ kind: "web-page", source: "a", findings: [] });
		expect(without).toStrictEqual({ kind: "web-page", source: "b" });
	});

	it("stores a frozen copy, so a later change to the caller's list does not reach the log", () => {
		const log = createExternalContentLog();
		const findings: InjectionFinding[] = [{ ...FINDING }];
		log.record({ kind: "web-page", source: "a", findings });
		findings[0] = { kind: "role-impersonation", excerpt: "changed" };
		findings.push({ kind: "delimiter-escape", excerpt: "added" });

		const recorded = log.entries()[0]?.findings;
		expect(recorded).toEqual([FINDING]);
		expect(Object.isFrozen(recorded)).toBe(true);
		expect(Object.isFrozen(recorded?.[0])).toBe(true);
	});

	it("keeps only the kind and the excerpt of a finding", () => {
		const log = createExternalContentLog();
		const hostile = { ...FINDING, body: "SECRET-BODY-TEXT" };
		log.record({ kind: "web-page", source: "a", findings: [hostile] });

		expect(JSON.stringify(log.entries())).not.toContain("SECRET-BODY-TEXT");
	});

	it("stamps the agent of a view on an ingestion that has findings too", () => {
		const log = createExternalContentLog();
		log.forAgent("reader").record({ kind: "web-page", source: "a", findings: [FINDING] });

		expect(log.entries()).toEqual([
			{ kind: "web-page", source: "a", findings: [FINDING], agent: "reader" },
		]);
	});

	it("rejects an unknown finding kind, an over-long excerpt and too many findings", () => {
		const log = createExternalContentLog();
		const record = (findings: unknown): void =>
			log.record({ kind: "web-page", source: "a", findings: findings as never });

		expect(() => record([{ kind: "other", excerpt: "x" }])).toThrow(RangeError);
		expect(() => record([{ kind: "instruction-override", excerpt: "x".repeat(81) }])).toThrow(
			RangeError,
		);
		expect(() => record([{ kind: "instruction-override", excerpt: 7 }])).toThrow(RangeError);
		expect(() => record(Array.from({ length: 5 }, () => FINDING))).toThrow(RangeError);
		expect(() => record("abc")).toThrow(RangeError);
		expect(() => record({})).toThrow(RangeError);
		expect(() => record(null)).toThrow(RangeError);
		expect(() => record([null])).toThrow(RangeError);
		expect(log.entries()).toEqual([]);
	});

	it("accepts an excerpt of exactly 80 characters, counted in code points", () => {
		const log = createExternalContentLog();
		log.record({
			kind: "web-page",
			source: "a",
			findings: [{ kind: "instruction-override", excerpt: "😀".repeat(80) }],
		});
		expect(log.entries()).toHaveLength(1);
	});
});

describe("StepView and the optional onStepEnd of a RunObserver", () => {
	const STEP: StepView = {
		toolCalls: [{ name: "readFile", input: { path: "a.md" }, risk: "read-only" }],
		text: "done",
	};

	it("lets an observer that only has onRunEnd stay a RunObserver", () => {
		const observer: RunObserver = { onRunEnd: () => {} };
		expect(observer.onStepEnd).toBeUndefined();
	});

	it("lets an observer take a step with each tool call's name, input and risk", () => {
		const seen: StepView[] = [];
		const observer: RunObserver = { onRunEnd: () => {}, onStepEnd: (step) => seen.push(step) };
		observer.onStepEnd?.(STEP);

		expect(seen).toEqual([STEP]);
		const call = seen[0]?.toolCalls[0];
		expect(call?.risk).toBe("read-only");
		// A risk outside the closed set does not type-check.
		// @ts-expect-error "owner" is not a tool risk.
		const bad: StepView = { toolCalls: [{ name: "x", input: {}, risk: "owner" }], text: "" };
		expect(bad.toolCalls).toHaveLength(1);
	});

	it("keeps createNamedObserver a plain onRunEnd observer", () => {
		expect(Object.keys(createNamedObserver("a", () => {}))).toEqual(["onRunEnd"]);
	});
});
