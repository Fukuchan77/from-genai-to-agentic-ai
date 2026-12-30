import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	checkModuleDoc,
	extractTestNames,
	inspectDocs,
	main,
	REQUIRED_TOPICS,
} from "./check-docs.mjs";
import { memoryIo } from "./lib/memory-io.mjs";

const TEST_FILE = "packages/demo/src/demo.test.ts";
const TEST_SOURCE = `
describe("demo suite", () => {
	it("keeps the stop reason", () => {});
	test('single quoted name', () => {});
	itLocal("needs a local model", () => {});
	it.skip("is skipped but named", () => {});
	it.each([1, 2])("dynamic case %i", () => {});
	it(\`template \${name}\`, () => {});
});
`;

function topicHeadings(id) {
	return (REQUIRED_TOPICS[id] ?? []).map((topic) => `## ${topic}\n\n本文。\n`).join("\n");
}

const MULTI_AGENT_FIGURES = "階層型 2,433 トークン、単一 1,555 トークン（3-4 の実測）";

/** One scenario block. `omit` drops fields, `override` replaces a field's value (raw text). */
function scenario({ n, title = `題${n}`, kind, omit = [], override = {} }) {
	const fields = {
		要件: "要件の記述。",
		模範解答: `${kind}（採用理由の要約）`,
		判断の根拠: "根拠の説明。",
		参照モジュール: "[2-3](./2-3-workflow-patterns.md)",
	};
	if (kind === "自律型エージェント")
		fields.安全策 = "ポカヨケ、サンドボックス、ハーネス、Evals、停止条件";
	if (kind === "マルチエージェント") fields.トークン実測 = MULTI_AGENT_FIGURES;
	const lines = [`### シナリオ ${n}: ${title}`, ""];
	for (const [label, value] of Object.entries({ ...fields, ...override })) {
		if (!omit.includes(label)) lines.push(`- ${label}: ${value}`);
	}
	return `${lines.join("\n")}\n`;
}

const VALID_KINDS = [
	"単一プロンプト",
	"プロンプトチェーン",
	"ルーティング",
	"並列化",
	"オーケストレーター・ワーカー",
	"評価者・最適化者",
	"自律型エージェント",
	"マルチエージェント",
	"ルーティング",
	"プロンプトチェーン",
];

/** Ten scenarios covering every required architecture, numbered from 1. */
function validScenarios({ kinds = VALID_KINDS, edit = {} } = {}) {
	return kinds
		.map((kind, index) => scenario({ n: index + 1, kind, ...edit[index + 1] }))
		.join("\n");
}

/** A document that satisfies every rule; tests break one rule at a time. */
function validDoc({
	id = "1-2",
	refs = [`${TEST_FILE}#keeps the stop reason`],
	scenarios = id === "4-5" ? validScenarios() : "",
} = {}) {
	const checklist = refs.map((ref) => `- [ ] 項目 <!-- test: ${ref} -->`).join("\n");
	return `# モジュール ${id}

## 学習目標

目標。

## 主要トピック

${topicHeadings(id)}
${scenarios}
## ハンズオン手順

### 手順 1: 起動する

- 実行モード: mock
- 外部サービス: なし

## 習熟度判定チェックリスト

${checklist}
- [ ] 手で確認する項目

## リファレンス実装とテストの所在

所在。

## 元教材との対照表

| 元教材 | TypeScript 版 | 移植で諦めたもの |
|---|---|---|
| A | B | C |

## 移植時の変更点

変更。

## Python / Streamlit 経験者向けコラム

コラム。

## 本番ではどう作るか

リンク。

## 完成時点のタグ

\`module/${id}\`
`;
}

let root;

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "check-docs-"));
	mkdirSync(path.join(root, "docs", "modules"), { recursive: true });
	mkdirSync(path.join(root, "docs", "phases"), { recursive: true });
	mkdirSync(path.join(root, path.dirname(TEST_FILE)), { recursive: true });
	writeFileSync(path.join(root, TEST_FILE), TEST_SOURCE);
	writeFileSync(
		path.join(root, "docs", "phases", "phase-1.md"),
		"# Phase 1\n\nIBM の成熟度モデル。\n",
	);
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function writeModule(name, text) {
	writeFileSync(path.join(root, "docs", "modules", name), text);
}

function run(argv = []) {
	const io = memoryIo({ argv: ["--root", root, ...argv], cwd: root });
	return { code: main(io), io };
}

describe("extractTestNames", () => {
	it("reads the first string literal of describe, it, test and the local variants", () => {
		expect([...extractTestNames(TEST_SOURCE)].sort()).toEqual([
			"demo suite",
			"keeps the stop reason",
			"needs a local model",
			"single quoted name",
		]);
	});

	it("never names a test that does not run: skip, only, todo, fails", () => {
		const names = extractTestNames(`
it.skip("skipped", () => {});
it.only("focused", () => {});
it.todo("planned only");
it.fails("expected to fail", () => {});
describe.skip("skipped suite", () => {});
describe.concurrent("concurrent suite", () => {});
test.sequential("sequential case", () => {});
`);

		expect([...names].sort()).toEqual(["concurrent suite", "sequential case"]);
	});

	it("ignores .test(...) calls that are not test declarations", () => {
		const names = extractTestNames(`
if (PATTERN.test("not a test")) {}
const ok = schema.it("not a test either");
it("real test", () => {});
`);

		expect([...names]).toEqual(["real test"]);
	});

	it("cannot name tests built with it.each or a template literal", () => {
		const names = extractTestNames(TEST_SOURCE);

		expect(names.has("dynamic case %i")).toBe(false);
		expect(names.has(`template ${"$"}{name}`)).toBe(false);
	});
});

describe("checkModuleDoc", () => {
	it("accepts a document with every required section, topic and step label", () => {
		expect(checkModuleDoc({ id: "1-2", text: validDoc() })).toEqual([]);
	});

	it("reports a missing required section by name", () => {
		const text = validDoc().replace("## 移植時の変更点", "## 別の見出し");

		expect(checkModuleDoc({ id: "1-2", text })).toEqual(["missing section: 移植時の変更点"]);
	});

	it("reports each missing required topic heading of the module", () => {
		const topic = REQUIRED_TOPICS["1-2"][0];
		const text = validDoc().replace(`## ${topic}`, "## 別の話題");

		expect(checkModuleDoc({ id: "1-2", text })).toEqual([`missing topic heading: ${topic}`]);
	});

	it.each(["2-1", "2-2"])(
		"requires module %s to explain what a green mock run cannot show",
		(id) => {
			const topics = REQUIRED_TOPICS[id];

			expect(topics.length).toBeGreaterThan(0);
			expect(topics.some((topic) => topic.includes("mock"))).toBe(true);
			expect(topics.some((topic) => topic.includes("日本語の埋め込みでの閾値の限界"))).toBe(true);
			expect(checkModuleDoc({ id, text: validDoc({ id }) })).toEqual([]);
		},
	);

	it.each(["2-1", "2-2"])("reports each missing required topic heading of module %s", (id) => {
		for (const topic of REQUIRED_TOPICS[id]) {
			const text = validDoc({ id }).replace(`## ${topic}`, "## 別の話題");

			expect(checkModuleDoc({ id, text }), topic).toEqual([`missing topic heading: ${topic}`]);
		}
	});

	it("keeps the Phase 3 topics defined for all six modules", () => {
		for (const id of ["3-1", "3-2", "3-3", "3-4", "3-5", "3-6"]) {
			expect(Object.keys(REQUIRED_TOPICS), id).toContain(id);
			expect(REQUIRED_TOPICS[id].length, id).toBeGreaterThan(0);
		}
	});

	it.each(["3-1", "3-2", "3-3", "3-4", "3-5", "3-6"])(
		"reports each missing required topic heading of Phase 3 module %s",
		(id) => {
			expect(checkModuleDoc({ id, text: validDoc({ id }) })).toEqual([]);
			for (const topic of REQUIRED_TOPICS[id]) {
				const text = validDoc({ id }).replace(`## ${topic}`, "## 別の話題");

				expect(checkModuleDoc({ id, text }), topic).toEqual([`missing topic heading: ${topic}`]);
			}
		},
	);

	it("requires the single-agent token comparison topic in 3-4 and 3-6", () => {
		expect(REQUIRED_TOPICS["3-4"].some((topic) => topic.includes("単一エージェント"))).toBe(true);
		expect(REQUIRED_TOPICS["3-6"].some((topic) => topic.includes("単一エージェント"))).toBe(true);
	});

	it("keeps the Phase 2 topics defined for all four modules", () => {
		for (const id of ["2-1", "2-2", "2-3", "2-4"]) {
			expect(Object.keys(REQUIRED_TOPICS), id).toContain(id);
		}
	});

	it("requires the Python / Streamlit column only in Phase 1 modules", () => {
		const without = validDoc({ id: "2-3" }).replace(
			"## Python / Streamlit 経験者向けコラム",
			"## 別",
		);

		expect(checkModuleDoc({ id: "1-2", text: without })).toContain(
			"missing section: Python / Streamlit 経験者向けコラム",
		);
		expect(checkModuleDoc({ id: "2-3", text: without })).toEqual([]);
	});

	it("requires each hands-on step to state its run mode and external service", () => {
		const text = validDoc().replace("- 外部サービス: なし\n", "");

		expect(checkModuleDoc({ id: "1-2", text })).toEqual([
			"hands-on step '手順 1: 起動する' lacks 外部サービス",
		]);
	});

	it("requires at least one hands-on step", () => {
		const text = validDoc().replace("### 手順 1: 起動する", "### 準備");

		expect(checkModuleDoc({ id: "1-2", text })).toEqual(["no hands-on step (### 手順 N)"]);
	});

	it("requires the 'given up in the port' column in the comparison table", () => {
		const text = validDoc().replace("移植で諦めたもの", "備考");

		expect(checkModuleDoc({ id: "1-2", text })).toEqual([
			"comparison table lacks the 移植で諦めたもの column",
		]);
	});
});

describe("Phase 4 required topics", () => {
	it("requires the 4-2 topics: the two-layer harness, verified passes, Docker", () => {
		expect(REQUIRED_TOPICS["4-2"]).toEqual([
			"Initializer → Worker の 2 層構成",
			"検証に基づく `passes` の更新",
			"Docker が必須であること",
		]);
	});

	it("requires the 4-5 topics: the decision flow and the exercise scenarios", () => {
		expect(REQUIRED_TOPICS["4-5"]).toEqual(["アーキテクチャ選定の判断フロー", "演習シナリオ"]);
	});

	it.each(["4-2", "4-5"])("accepts a complete document for module %s", (id) => {
		expect(checkModuleDoc({ id, text: validDoc({ id }) })).toEqual([]);
	});

	it.each(["4-2", "4-5"])("reports each missing required topic heading of module %s", (id) => {
		for (const topic of REQUIRED_TOPICS[id]) {
			const text = validDoc({ id }).replace(`## ${topic}`, "## 別の話題");

			expect(checkModuleDoc({ id, text }), topic).toEqual([`missing topic heading: ${topic}`]);
		}
	});

	it("does not apply the scenario rules to other modules", () => {
		const text = validDoc({ id: "4-2", scenarios: "### シナリオ 1: 孤立\n\n- 要件:\n" });

		expect(checkModuleDoc({ id: "4-2", text })).toEqual([]);
	});
});

describe("4-5 exercise scenarios", () => {
	const problemsOf = (scenarios) =>
		checkModuleDoc({ id: "4-5", text: validDoc({ id: "4-5", scenarios }) });

	it("accepts ten scenarios that cover every required architecture", () => {
		expect(problemsOf(validScenarios())).toEqual([]);
	});

	it.each(["要件", "模範解答", "判断の根拠", "参照モジュール"])(
		"requires the field %s in every scenario and names the scenario",
		(label) => {
			const scenarios = validScenarios({ edit: { 9: { omit: [label] } } });

			expect(problemsOf(scenarios)).toEqual([`scenario 9 (題9): missing field: ${label}`]);
		},
	);

	it("reports a field with an empty value, also when only a blank is left after the colon", () => {
		const scenarios = validScenarios({ edit: { 10: { override: { 判断の根拠: "   " } } } });

		expect(problemsOf(scenarios)).toEqual(["scenario 10 (題10): empty field: 判断の根拠"]);
	});

	it("treats an empty-valued field with nothing below it as empty, not as the next field", () => {
		const scenarios = validScenarios({ edit: { 10: { override: { 要件: "" } } } });

		expect(problemsOf(scenarios)).toEqual(["scenario 10 (題10): empty field: 要件"]);
	});

	it("accepts a value that continues on lines indented under the field", () => {
		const scenarios = validScenarios({
			edit: { 10: { override: { 要件: "\n  - 件目の要件\n  - 二件目の要件" } } },
		});

		expect(problemsOf(scenarios)).toEqual([]);
	});

	it("accepts the full-width colon and bold labels", () => {
		const scenarios = validScenarios().replace(
			"- 要件: 要件の記述。\n- 模範解答: 単一プロンプト（採用理由の要約）",
			"- **要件**： 要件の記述。\n- **模範解答:** 単一プロンプト（採用理由の要約）",
		);

		expect(problemsOf(scenarios)).toEqual([]);
	});

	it("requires 安全策 in a scenario whose model answer is the autonomous agent", () => {
		const scenarios = validScenarios({ edit: { 7: { omit: ["安全策"] } } });

		expect(problemsOf(scenarios)).toEqual([
			"scenario 7 (題7): missing field: 安全策 (required for 自律型エージェント)",
		]);
	});

	it("rejects an empty 安全策 of an autonomous-agent scenario", () => {
		const scenarios = validScenarios({ edit: { 7: { override: { 安全策: "" } } } });

		expect(problemsOf(scenarios)).toEqual(["scenario 7 (題7): empty field: 安全策"]);
	});

	it("does not require 安全策 for the other architectures", () => {
		const scenarios = validScenarios({ edit: { 3: { omit: ["安全策"] } } });

		expect(problemsOf(scenarios)).toEqual([]);
	});

	it("requires トークン実測 in a scenario whose model answer is the multi-agent system", () => {
		const scenarios = validScenarios({ edit: { 8: { omit: ["トークン実測"] } } });

		expect(problemsOf(scenarios)).toEqual([
			"scenario 8 (題8): missing field: トークン実測 (required for マルチエージェント)",
		]);
	});

	it("rejects an empty トークン実測 of a multi-agent scenario", () => {
		const scenarios = validScenarios({ edit: { 8: { override: { トークン実測: "" } } } });

		expect(problemsOf(scenarios)).toEqual(["scenario 8 (題8): empty field: トークン実測"]);
	});

	it("requires at least ten scenarios", () => {
		const nine = VALID_KINDS.slice(0, 9);

		expect(problemsOf(validScenarios({ kinds: nine }))).toEqual([
			"found 9 scenarios, need at least 10",
		]);
		expect(problemsOf("")).toContain("found 0 scenarios, need at least 10");
	});

	it.each([
		"単一プロンプト",
		"プロンプトチェーン",
		"ルーティング",
		"並列化",
		"オーケストレーター・ワーカー",
		"評価者・最適化者",
		"自律型エージェント",
	])("requires at least one scenario whose model answer is %s", (kind) => {
		const replaced = VALID_KINDS.map((each) => (each === kind ? "マルチエージェント" : each));
		const scenarios = validScenarios({ kinds: replaced });

		expect(problemsOf(scenarios)).toEqual([`missing scenario for architecture: ${kind}`]);
	});

	it("does not require a multi-agent scenario", () => {
		const kinds = VALID_KINDS.map((kind) =>
			kind === "マルチエージェント" ? "ルーティング" : kind,
		);

		expect(problemsOf(validScenarios({ kinds }))).toEqual([]);
	});

	it("counts the architecture a model answer starts with, not one it only mentions", () => {
		const scenarios = validScenarios({
			edit: { 6: { override: { 模範解答: "ルーティング（評価者・最適化者は不要）" } } },
		});

		expect(problemsOf(scenarios)).toEqual(["missing scenario for architecture: 評価者・最適化者"]);
	});

	it.each([
		"単一プロンプトでは足りず、自律型エージェントを採用する",
		"「単一プロンプト」では足りず、自律型エージェントを採用する",
		"**単一プロンプト**では足りず、自律型エージェントを採用する",
	])("does not take the architecture that an answer rejects for the chosen one: %s", (answer) => {
		const scenarios = validScenarios({ edit: { 9: { override: { 模範解答: answer } } } });

		expect(problemsOf(scenarios)).toEqual([
			expect.stringContaining("scenario 9 (題9): 模範解答 must start with one of"),
		]);
	});

	it.each([
		"ルーティング",
		"ルーティング。理由は次のとおり",
		"ルーティング、ただし 2 段",
		"**ルーティング**: 理由",
	])("accepts a model answer where the name ends before the explanation: %s", (answer) => {
		const scenarios = validScenarios({ edit: { 9: { override: { 模範解答: answer } } } });

		expect(problemsOf(scenarios)).toEqual([]);
	});

	it("reports a model answer that names no known architecture", () => {
		const scenarios = validScenarios({ edit: { 9: { override: { 模範解答: "ワークフロー" } } } });

		expect(problemsOf(scenarios)).toEqual([
			"scenario 9 (題9): 模範解答 must start with one of: 単一プロンプト, プロンプトチェーン, ルーティング, 並列化, オーケストレーター・ワーカー, 評価者・最適化者, 自律型エージェント, マルチエージェント",
		]);
	});

	it("reports a model answer with an empty value once, as an empty field", () => {
		const scenarios = validScenarios({ edit: { 9: { override: { 模範解答: "" } } } });

		expect(problemsOf(scenarios)).toEqual(["scenario 9 (題9): empty field: 模範解答"]);
	});

	it("reports a scenario number that is used twice and names both titles", () => {
		const scenarios = `${validScenarios()}\n${scenario({ n: 3, title: "再掲", kind: "ルーティング" })}`;

		expect(problemsOf(scenarios)).toEqual(["duplicate scenario number 3: 題3, 再掲"]);
	});

	it("reports a scenario heading that does not follow ### シナリオ N: <題>", () => {
		const bad = [
			"### シナリオ: 番号なし",
			"#### シナリオ 11: 見出しの階層違い",
			"### シナリオ 12 題だけ",
		];
		for (const heading of bad) {
			const scenarios = `${validScenarios()}\n${heading}\n\n- 要件: x\n`;

			expect(problemsOf(scenarios), heading).toEqual([
				`malformed scenario heading '${heading.replace(/^#+\s+/u, "")}' (expected ### シナリオ N: <題>)`,
			]);
		}
	});

	it("reports a scenario field that sits outside every scenario", () => {
		const before = `- 要件: 先頭の孤立した項目\n\n${validScenarios()}`;
		const after = `${validScenarios()}\n## まとめ\n\n- 判断の根拠: 末尾の孤立した項目\n`;

		expect(problemsOf(before)).toEqual([
			expect.stringMatching(/^field 要件 outside any scenario/u),
		]);
		expect(problemsOf(after)).toEqual([
			expect.stringMatching(/^field 判断の根拠 outside any scenario/u),
		]);
	});

	it("ends a scenario at the next heading of its level or above", () => {
		const scenarios = `${validScenarios()}\n### 補足\n\n- 参照モジュール: 補足の項目\n`;

		expect(problemsOf(scenarios)).toEqual([
			expect.stringMatching(/^field 参照モジュール outside any scenario/u),
		]);
	});

	it("keeps a sub-heading inside its scenario", () => {
		const scenarios = validScenarios({
			edit: { 10: { override: { 要件: "要件の記述。\n\n#### 補足\n\n補足の本文。" } } },
		});

		expect(problemsOf(scenarios)).toEqual([]);
	});

	it("ignores scenario headings and fields inside code fences", () => {
		const fenced = ["```markdown", "### シナリオ 99: 書式の例", "", "- 要件: 例", "```", ""].join(
			"\n",
		);

		expect(problemsOf(`${fenced}${validScenarios()}`)).toEqual([]);
		const nine = validScenarios({ kinds: VALID_KINDS.slice(0, 9) });
		expect(problemsOf(`${nine}\n${fenced}`)).toEqual(["found 9 scenarios, need at least 10"]);
	});

	it("does not take a field inside a code fence as the scenario's own", () => {
		const scenarios = validScenarios({
			edit: {
				10: {
					omit: ["判断の根拠"],
					override: { 要件: "要件の記述。\n\n```\n- 判断の根拠: 例\n```" },
				},
			},
		});

		expect(problemsOf(scenarios)).toEqual(["scenario 10 (題10): missing field: 判断の根拠"]);
	});
});

describe("Phase 4 documents in inspectDocs", () => {
	it("stays green while no Phase 4 module document exists", () => {
		writeModule("1-2-demo.md", validDoc());
		writeModule("2-3-demo.md", validDoc({ id: "2-3" }));
		writeFileSync(path.join(root, "docs", "phases", "phase-2.md"), "# Phase 2\n\n成熟度。\n");

		expect(inspectDocs(root).problems).toEqual([]);
	});

	it.each([
		["4-2-long-running-harness.md", "4-2", "missing topic heading: Docker が必須であること"],
		["4-5-architecture-selection.md", "4-5", "scenario 10 (題10): missing field: 判断の根拠"],
	])("checks %s as soon as it exists and names the document", (file, id, problem) => {
		writeModule("1-2-demo.md", validDoc());
		let text = validDoc({ id });
		text =
			id === "4-2"
				? text.replace("## Docker が必須であること", "## 別の話題")
				: validDoc({ id, scenarios: validScenarios({ edit: { 10: { omit: ["判断の根拠"] } } }) });
		writeModule(file, text);

		expect(inspectDocs(root).problems).toEqual([`${file}: ${problem}`]);
	});

	it("accepts complete Phase 4 documents", () => {
		writeModule("1-2-demo.md", validDoc());
		writeModule("4-2-long-running-harness.md", validDoc({ id: "4-2" }));
		writeModule("4-5-architecture-selection.md", validDoc({ id: "4-5" }));

		const result = inspectDocs(root);

		expect(result.problems).toEqual([]);
		expect(result.modules).toBe(3);
	});
});

describe("inspectDocs", () => {
	it("counts documents and verified test references", () => {
		writeModule("1-2-demo.md", validDoc());

		const result = inspectDocs(root);

		expect(result.problems).toEqual([]);
		expect(result.modules).toBe(1);
		expect(result.references).toBe(1);
	});

	it("fails when a reference points to a missing file", () => {
		writeModule("1-2-demo.md", validDoc({ refs: ["packages/demo/src/gone.test.ts#x"] }));

		expect(inspectDocs(root).problems).toEqual([
			"1-2-demo.md: test file not found: packages/demo/src/gone.test.ts",
		]);
	});

	it("fails when the file exists but has no test with that literal name", () => {
		writeModule("1-2-demo.md", validDoc({ refs: [`${TEST_FILE}#dynamic case %i`] }));

		expect(inspectDocs(root).problems).toEqual([
			`1-2-demo.md: no test named 'dynamic case %i' in ${TEST_FILE}`,
		]);
	});

	it("fails on a marker that is not path#name", () => {
		writeModule("1-2-demo.md", validDoc({ refs: ["no-hash-here"] }));

		expect(inspectDocs(root).problems).toEqual([
			"1-2-demo.md: malformed test reference 'no-hash-here' (expected path#name)",
		]);
	});

	it("rejects a reference that escapes the repository root", () => {
		writeModule("1-2-demo.md", validDoc({ refs: ["../outside.test.ts#x"] }));

		expect(inspectDocs(root).problems).toEqual([
			"1-2-demo.md: test reference leaves the repository: ../outside.test.ts",
		]);
	});

	it("only reads references from the proficiency checklist", () => {
		writeModule(
			"1-2-demo.md",
			`${validDoc()}\n<!-- test: packages/demo/src/gone.test.ts#elsewhere -->\n`.replace(
				"## 完成時点のタグ",
				"## 完成時点のタグ\n\n<!-- test: packages/demo/src/gone.test.ts#elsewhere -->",
			),
		);

		expect(inspectDocs(root).problems).toEqual([]);
	});

	it("ignores the template and the index, which are not module documents", () => {
		writeModule("_template.md", "# template\n");
		writeModule("index.md", "# index\n");
		writeModule("1-2-demo.md", validDoc());

		expect(inspectDocs(root).modules).toBe(1);
	});

	it("fails when no module document was scanned", () => {
		expect(inspectDocs(root).problems).toEqual(["scanned 0 module documents in docs/modules"]);
	});

	it("fails when module documents carry no test reference at all", () => {
		writeModule("1-2-demo.md", validDoc({ refs: [] }));

		expect(inspectDocs(root).problems).toEqual(["scanned 0 test references in the checklists"]);
	});

	it("requires a phase document to state the IBM maturity level", () => {
		writeModule("1-2-demo.md", validDoc());
		writeFileSync(path.join(root, "docs", "phases", "phase-1.md"), "# Phase 1\n");

		expect(inspectDocs(root).problems).toEqual([
			"phase-1.md: must state the IBM maturity-model level (成熟度)",
		]);
	});
});

describe("check-docs", () => {
	it("exits 0 and reports the scan size for valid documents", () => {
		writeModule("1-2-demo.md", validDoc());

		const { code, io } = run();

		expect(code).toBe(0);
		expect(io.stdoutText()).toBe("Docs: 1 module documents, 1 test references verified\n");
	});

	it("requires the production-reference section on every module document", () => {
		const text = validDoc({ id: "2-1" }).replace("## 本番ではどう作るか", "## 参考");

		expect(checkModuleDoc({ id: "2-1", text })).toContain("missing section: 本番ではどう作るか");
	});

	it("exits 1 and lists every problem on stderr", () => {
		writeModule("1-2-demo.md", validDoc().replace("## 完成時点のタグ", "## 別"));

		const { code, io } = run();

		expect(code).toBe(1);
		expect(io.stderrText()).toContain("1-2-demo.md: missing section: 完成時点のタグ");
	});

	it("rejects unknown options", () => {
		const { code, io } = run(["--bogus", "x"]);

		expect(code).toBe(1);
		expect(io.stderrText()).toContain("unknown option --bogus");
	});
});
