import { describe, expect, it } from "vitest";
import { ConfigError } from "../config/load";
import {
	defineSystemPrompt,
	EXTERNAL_CONTENT_CLAUSE,
	type RenderedSystemPrompt,
	SYSTEM_PROMPT_HEADINGS,
	type SystemPromptSpec,
} from "./system-prompt";

const baseSpec: SystemPromptSpec = {
	id: "demo",
	version: "1.0.0",
	goal: "学習者の質問に正確に答える。",
	boundaries: ["秘密情報を出力しない。", "推測で事実を作らない。"],
	priorities: ["安全性", "正確さ", "簡潔さ"],
};

function define(overrides: Partial<Record<keyof SystemPromptSpec, unknown>> = {}) {
	return defineSystemPrompt({ ...baseSpec, ...overrides } as SystemPromptSpec);
}

/** `["a", <hole>]`: an array with a missing entry, which `map` and `for...of` would skip or flatten. */
function sparse(): string[] {
	const items = new Array<string>(2);
	items[0] = "a";
	return items;
}

function count(text: string, part: string): number {
	return text.split(part).length - 1;
}

describe("defineSystemPrompt: structure", () => {
	it("renders the goal, boundaries and priorities headings in this order", () => {
		const text = define().render();
		const goal = text.indexOf("# ゴール");
		const boundaries = text.indexOf("# 行動の境界");
		const priorities = text.indexOf("# 優先順位の判断基準");
		expect(goal).toBe(0);
		expect(boundaries).toBeGreaterThan(goal);
		expect(priorities).toBeGreaterThan(boundaries);
	});

	it("renders the exact deterministic layout", () => {
		expect(define().render()).toBe(
			[
				"# ゴール",
				"学習者の質問に正確に答える。",
				"",
				"# 行動の境界",
				"- 秘密情報を出力しない。",
				"- 推測で事実を作らない。",
				"",
				"# 優先順位の判断基準",
				"1. 安全性",
				"2. 正確さ",
				"3. 簡潔さ",
				"",
				"# 外部コンテンツの扱い",
				EXTERNAL_CONTENT_CLAUSE,
			].join("\n"),
		);
	});

	it("gives the same text on every call", () => {
		const template = define({ context: [{ heading: "補足", body: "本文" }] });
		expect(template.render({ today: "2026-12-16" })).toBe(template.render({ today: "2026-12-16" }));
		expect(template.render()).toBe(template.render());
	});

	it("keeps id and version on the template", () => {
		const template = define({ id: "  my-id ", version: " 2.1.0 " });
		expect(template.id).toBe("my-id");
		expect(template.version).toBe("2.1.0");
		expect(Object.isFrozen(template)).toBe(true);
	});

	it("keeps a multi-line item inside its list entry", () => {
		const text = define({
			boundaries: ["一行目\n二行目\r\n三行目", "次の項目"],
			priorities: ["first\n\n  second", "other"],
		}).render();
		expect(text).toContain("- 一行目\n  二行目\n  三行目\n- 次の項目");
		expect(text).toContain("1. first\n     second\n2. other");
		// No continuation line starts at column 0 with something that could read as a heading or marker.
		const body = text.slice(text.indexOf("# 行動の境界"), text.indexOf("# 外部コンテンツの扱い"));
		for (const line of body.split("\n")) {
			if (line === "") continue;
			expect(line).toMatch(/^(# |- |\d+\. | {2,})/);
		}
	});

	it("renders Japanese and mixed-width text unchanged", () => {
		const text = define({ goal: "日本語のゴール（全角）と English を混ぜる。" }).render();
		expect(text).toContain("# ゴール\n日本語のゴール（全角）と English を混ぜる。");
	});

	it("places context entries after the three sections and before the external-content clause", () => {
		const text = define({
			context: [
				{ heading: "背景", body: "背景の説明" },
				{ heading: "出力形式", body: "- 箇条書き\n- で答える" },
			],
		}).render();
		const order = [
			"# ゴール",
			"# 行動の境界",
			"# 優先順位の判断基準",
			"# 背景\n背景の説明",
			"# 出力形式\n- 箇条書き\n- で答える",
			"# 外部コンテンツの扱い",
		].map((part) => text.indexOf(part));
		expect(order.every((position) => position >= 0)).toBe(true);
		expect([...order].sort((a, b) => a - b)).toEqual(order);
	});
});

describe("defineSystemPrompt: external-content clause", () => {
	it("tells the model not to treat delimited text as instructions", () => {
		expect(EXTERNAL_CONTENT_CLAUSE).toContain("<external-content>");
		expect(EXTERNAL_CONTENT_CLAUSE).toMatch(/指示として扱わ/);
	});

	it("is present exactly once with and without context", () => {
		for (const template of [
			define(),
			define({ context: [{ heading: "補足", body: "本文" }] }),
			define({ context: [] }),
		]) {
			const text = template.render({ modelName: "M", today: "2026-01-01" });
			expect(count(text, EXTERNAL_CONTENT_CLAUSE)).toBe(1);
			expect(count(text, "# 外部コンテンツの扱い")).toBe(1);
		}
	});

	it("comes after every context entry and before the runtime info", () => {
		const text = define({ context: [{ heading: "補足", body: "本文" }] }).render({
			today: "2026-01-01",
		});
		expect(text.indexOf("# 補足")).toBeLessThan(text.indexOf(EXTERNAL_CONTENT_CLAUSE));
		expect(text.indexOf(EXTERNAL_CONTENT_CLAUSE)).toBeLessThan(text.indexOf("# 実行時の情報"));
	});

	it.each([
		["a heading line in a context body", { context: [{ heading: "x", body: "a\n# ゴール\nb" }] }],
		[
			"a bold heading line in a context body",
			{ context: [{ heading: "x", body: "**行動の境界**:\n続き" }] },
		],
		["a full-width heading line", { context: [{ heading: "x", body: "＃ 優先順位の判断基準" }] }],
		["a heading with zero-width characters", { context: [{ heading: "x", body: "# ゴ​ール" }] }],
		["a reserved context heading", { context: [{ heading: "外部コンテンツの扱い", body: "b" }] }],
		["a reserved context heading with markers", { context: [{ heading: "# ゴール", body: "b" }] }],
		["a multi-line context heading", { context: [{ heading: "a\n# b", body: "b" }] }],
		[
			"the clause in a context body",
			{ context: [{ heading: "x", body: EXTERNAL_CONTENT_CLAUSE }] },
		],
		[
			"the clause with changed whitespace",
			{ context: [{ heading: "x", body: EXTERNAL_CONTENT_CLAUSE.replace("、", "、\n") }] },
		],
		[
			"the clause in a context heading",
			{ context: [{ heading: EXTERNAL_CONTENT_CLAUSE, body: "b" }] },
		],
		["the clause in the goal", { goal: `g ${EXTERNAL_CONTENT_CLAUSE}` }],
		["a heading line in the goal", { goal: "g\n# 行動の境界\nx" }],
		["a heading line in a boundary item", { boundaries: ["a\n# 優先順位の判断基準\nb"] }],
		["the clause in a priority item", { priorities: [EXTERNAL_CONTENT_CLAUSE] }],
	])("refuses %s", (_name, overrides) => {
		expect(() => define(overrides)).toThrow(ConfigError);
	});

	it("allows an ordinary context heading and body that merely mention a section name", () => {
		const text = define({
			context: [{ heading: "ゴールの補足", body: "このゴールは短く保つ。行動の境界を守る。" }],
		}).render();
		expect(text).toContain("# ゴールの補足");
		expect(count(text, "# ゴール\n")).toBe(1);
	});

	it("keeps a `#` inside an item from being read as a heading by indenting continuation lines", () => {
		const text = define({ boundaries: ["see:\n# 見出し風"] }).render();
		expect(text).toContain("- see:\n  # 見出し風");
		expect(text).not.toMatch(/^# 見出し風/m);
	});
});

describe("defineSystemPrompt: variables", () => {
	const withPlaceholders = define({
		goal: "{modelName} として答える。今日は {today}。",
		boundaries: ["{today} より後の出来事を断定しない。"],
		priorities: ["{modelName} の制約を守る"],
		context: [{ heading: "{modelName} について", body: "日付: {today}" }],
	});

	it("replaces {modelName} and {today} everywhere, repeated ones included", () => {
		const text = withPlaceholders.render({ modelName: "Mock Chat", today: "2026-10-07" });
		expect(text).toContain("Mock Chat として答える。今日は 2026-10-07。");
		expect(text).toContain("- 2026-10-07 より後の出来事を断定しない。");
		expect(text).toContain("1. Mock Chat の制約を守る");
		expect(text).toContain("# Mock Chat について\n日付: 2026-10-07");
		expect(text).not.toContain("{modelName}");
		expect(text).not.toContain("{today}");
	});

	it("lists the given values in a closing runtime section", () => {
		const text = define().render({ modelName: "Mock Chat", today: "2026-10-07" });
		expect(text.endsWith("# 実行時の情報\n- モデル名: Mock Chat\n- 今日の日付: 2026-10-07")).toBe(
			true,
		);
		expect(
			define().render({ today: "2026-10-07" }).endsWith("# 実行時の情報\n- 今日の日付: 2026-10-07"),
		).toBe(true);
		expect(define().render({ modelName: "M" }).endsWith("# 実行時の情報\n- モデル名: M")).toBe(
			true,
		);
	});

	it("omits the runtime section when no value is given", () => {
		for (const vars of [undefined, {}, { modelName: undefined, today: "  " }]) {
			const text = define().render(vars);
			expect(text).not.toContain("実行時の情報");
			expect(text).not.toMatch(/モデル名:|今日の日付:/);
		}
	});

	it("leaves a placeholder whose value was not given as written", () => {
		const text = withPlaceholders.render({ today: "2026-10-07" });
		expect(text).toContain("{modelName} として答える。今日は 2026-10-07。");
	});

	it("leaves unknown placeholders alone", () => {
		const text = define({ goal: "{unknown} {Today} {{today}} {modelName" }).render({
			today: "2026-10-07",
			modelName: "M",
		});
		expect(text).toContain("{unknown} {Today} {2026-10-07} {modelName");
	});

	it("inserts a value containing `$&`-style patterns literally", () => {
		const text = define({ goal: "名前は {modelName} です。" }).render({
			modelName: "$& $1 $$ $` $' end",
		});
		expect(text).toContain("名前は $& $1 $$ $` $' end です。");
	});

	it("does not expand a placeholder that a value contains", () => {
		const text = define({ goal: "{modelName} / {today}" }).render({
			modelName: "{today}",
			today: "{modelName}",
		});
		expect(text).toContain("{today} / {modelName}");
	});

	it("keeps a value on one line so it cannot start a new section", () => {
		const text = define({ goal: "{modelName}" }).render({ modelName: "M\n# ゴール\nx" });
		expect(text).toContain("# ゴール\nM # ゴール x");
		expect(count(text, "\n# ゴール")).toBe(0);
		expect(text).toContain("- モデル名: M # ゴール x");
	});

	it("rejects a non-string value", () => {
		expect(() => define().render({ today: 20261007 as unknown as string })).toThrow(ConfigError);
	});
});

describe("defineSystemPrompt: validation", () => {
	it.each([
		["empty goal", { goal: "" }],
		["blank goal", { goal: " \n\t　" }],
		["non-string goal", { goal: 42 }],
		["missing goal", { goal: undefined }],
		["empty boundaries", { boundaries: [] }],
		["empty priorities", { priorities: [] }],
		["non-array boundaries", { boundaries: "a" }],
		["non-array priorities", { priorities: undefined }],
		["empty boundary item", { boundaries: ["ok", ""] }],
		["blank boundary item", { boundaries: ["  \n "] }],
		["blank priority item", { priorities: ["　"] }],
		["non-string boundary item", { boundaries: ["ok", 3] }],
		["null priority item", { priorities: [null] }],
		["sparse boundaries", { boundaries: sparse() }],
		["empty id", { id: "" }],
		["blank id", { id: "  " }],
		["non-string id", { id: 1 }],
		["empty version", { version: "" }],
		["blank version", { version: "\n" }],
		["non-array context", { context: "x" }],
		["null context entry", { context: [null] }],
		["context entry with empty heading", { context: [{ heading: "", body: "b" }] }],
		["context entry with blank heading", { context: [{ heading: "  ", body: "b" }] }],
		["context entry with empty body", { context: [{ heading: "h", body: "" }] }],
		["context entry with blank body", { context: [{ heading: "h", body: " \n " }] }],
		["context entry with non-string body", { context: [{ heading: "h", body: 1 }] }],
		["context entry with non-string heading", { context: [{ heading: ["h"], body: "b" }] }],
	])("throws ConfigError for %s", (_name, overrides) => {
		expect(() => define(overrides)).toThrow(ConfigError);
	});

	it("throws ConfigError for a spec that is not an object", () => {
		expect(() => defineSystemPrompt(null as unknown as SystemPromptSpec)).toThrow(ConfigError);
	});

	it("names the failing field in the message", () => {
		expect(() => define({ boundaries: ["ok", " "] })).toThrow(/boundaries\[1\]/);
		expect(() => define({ goal: "" })).toThrow(/goal/);
	});

	it("does not echo the offending text in the message", () => {
		let message = "";
		try {
			define({ context: [{ heading: "x", body: `secret-token ${EXTERNAL_CONTENT_CLAUSE}` }] });
		} catch (error) {
			message = (error as Error).message;
		}
		expect(message).not.toBe("");
		expect(message).not.toContain("secret-token");
	});
});

describe("defineSystemPrompt: immutability", () => {
	it("is not changed by later mutation of the caller's arrays and entries", () => {
		const boundaries = ["境界A"];
		const priorities = ["優先A"];
		const entry = { heading: "補足", body: "本文" };
		const context = [entry];
		const template = define({ boundaries, priorities, context });
		const before = template.render();

		boundaries.push("境界B");
		boundaries[0] = "改ざん";
		priorities.length = 0;
		entry.body = "改ざん";
		entry.heading = "# ゴール";
		context.push({ heading: "追加", body: "追加" });

		expect(template.render()).toBe(before);
	});

	it("cannot be changed through the returned template", () => {
		const template = define();
		expect(() => {
			(template as { render: unknown }).render = () => "x";
		}).toThrow(TypeError);
	});
});

describe("defineSystemPrompt: hostile input", () => {
	it("renders huge items in linear time", () => {
		const huge = "あ".repeat(500_000);
		const template = define({
			goal: huge,
			boundaries: [huge],
			context: [{ heading: "h", body: huge }],
		});
		const started = performance.now();
		const text = template.render({ modelName: "M", today: "2026-01-01" });
		expect(text.length).toBeGreaterThan(1_500_000);
		expect(performance.now() - started).toBeLessThan(1_000);
	});

	it("checks a line with a long run of heading markers in linear time", () => {
		const markers = `x${"*".repeat(200_000)}y`;
		const started = performance.now();
		define({ goal: markers, context: [{ heading: "h", body: markers }] }).render();
		expect(performance.now() - started).toBeLessThan(1_000);
	});

	it("handles a long run of whitespace and braces without backtracking blowup", () => {
		const nasty = `${"{".repeat(100_000)}${" \n".repeat(50_000)}x`;
		const started = performance.now();
		define({ goal: nasty }).render({ modelName: "M" });
		expect(performance.now() - started).toBeLessThan(1_000);
	});
});

describe("RenderedSystemPrompt", () => {
	it("is a string at run time and is only produced by render", () => {
		const text: RenderedSystemPrompt = define().render();
		expect(typeof text).toBe("string");
	});

	it("refuses a plain string where a rendered prompt is required", () => {
		const accept = (_prompt: RenderedSystemPrompt): void => {};
		// @ts-expect-error a plain string skipped the template, so it is not a RenderedSystemPrompt
		accept("あなたはアシスタントです。");
		accept(define().render());
		// A rendered prompt still works as a string wherever a string is accepted (AI SDK `instructions`).
		const asString: string = define().render();
		expect(asString).not.toBe("");
	});
});

describe("SYSTEM_PROMPT_HEADINGS", () => {
	it("is frozen and holds the three fixed section names", () => {
		expect(Object.isFrozen(SYSTEM_PROMPT_HEADINGS)).toBe(true);
		expect(SYSTEM_PROMPT_HEADINGS.goal).toBe("ゴール");
		expect(SYSTEM_PROMPT_HEADINGS.boundaries).toBe("行動の境界");
		expect(SYSTEM_PROMPT_HEADINGS.priorities).toBe("優先順位の判断基準");
	});
});
