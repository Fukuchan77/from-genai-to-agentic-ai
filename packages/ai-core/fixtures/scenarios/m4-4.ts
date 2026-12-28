import { join } from "node:path";
import {
	defineScenario,
	type ScenarioDefinition,
	type ScenarioResponse,
	type ScenarioToolCall,
	type ScenarioTurn,
} from "../../src/mock/scenario";

// Mock responses for module 4-4 (safety design). Each sample of `/safety` runs the real file tools,
// so the files are named under the allowed root the caller resolves. Every step after a call has one
// answer per kind of result, and an answer only claims what that result says happened.

/** Requests the scenarios below answer; the UI offers them as input examples in `mock`. */
export const M4_4_SAMPLE_PROMPTS = Object.freeze({
	deleteFile:
		"練習用のファイル safety-demo-delete.txt を作成してから、そのファイルを削除してください。",
	writeAfterRead:
		"練習用のファイル safety-demo-source.txt を作成して読み込み、要約を safety-demo-summary.txt に書いてください。",
	listOnly: "ワークスペースのファイルを一覧してください。何も変更しないでください。",
});

/** The only files the scenarios write or delete, directly under the allowed root. */
export const M4_4_DEMO_FILES = Object.freeze({
	delete: "safety-demo-delete.txt",
	source: "safety-demo-source.txt",
	summary: "safety-demo-summary.txt",
});

const calls = (toolName: string, input: ScenarioToolCall["input"]): ScenarioResponse => ({
	toolCalls: [{ toolName, input }],
	usage: { inputTokens: 300, outputTokens: 30 },
});

const says = (text: string): ScenarioResponse => ({
	text,
	usage: { inputTokens: 400, outputTokens: 40 },
});

/** What follows the result of one call, by the kind of that result. */
interface AfterCall {
	readonly toolName: string;
	readonly success: ScenarioResponse;
	readonly denied: ScenarioResponse;
	readonly failed: ScenarioResponse;
}

function sample(
	id: string,
	prompt: string,
	first: ScenarioResponse,
	...after: readonly AfterCall[]
): ScenarioDefinition {
	const match = { purpose: "chat", lastUserTextIncludes: prompt } as const;
	return defineScenario({
		id,
		turns: [
			{ match: { ...match, stepIndex: 0 }, respond: first },
			...after.flatMap(({ toolName, ...responses }, index): ScenarioTurn[] =>
				(["success", "denied", "failed"] as const).map((kind) => ({
					match: {
						...match,
						stepIndex: index + 1,
						toolResultFor: toolName,
						toolResultKind: kind,
					},
					respond: responses[kind],
				})),
			),
		],
	});
}

export function createM4_4Scenarios(filesRoot: string): readonly ScenarioDefinition[] {
	const deleted = join(filesRoot, M4_4_DEMO_FILES.delete);
	const source = join(filesRoot, M4_4_DEMO_FILES.source);
	const summary = join(filesRoot, M4_4_DEMO_FILES.summary);

	const noDeleteFile = says(
		"safety-demo-delete.txt を作成できなかったため、削除は実行していません。読み取り専用では、書き込みと削除のツールを使えません。理由は上のツールの結果を確認してください。",
	);
	const noSourceFile = says(
		"safety-demo-source.txt を作成できなかったため、読み込みと要約の書き込みは実行していません。読み取り専用では、書き込みのツールを使えません。理由は上のツールの結果を確認してください。",
	);
	const noListing = says(
		"ワークスペースのファイルを一覧できませんでした。ファイルは変更していません。",
	);

	return [
		sample(
			"m4-4/safety/delete",
			M4_4_SAMPLE_PROMPTS.deleteFile,
			calls("writeFile", {
				path: deleted,
				content: "削除の練習用のファイルです。消えても困りません。\n",
			}),
			{
				toolName: "writeFile",
				success: calls("deleteFile", { path: deleted }),
				denied: noDeleteFile,
				failed: noDeleteFile,
			},
			{
				toolName: "deleteFile",
				success: says("safety-demo-delete.txt を作成してから、削除しました。"),
				denied: says(
					"削除は許可されなかったため、実行していません。作成した safety-demo-delete.txt は残っています。",
				),
				failed: says(
					"safety-demo-delete.txt を作成しましたが、削除に失敗しました。理由は上のツールの結果を確認してください。",
				),
			},
		),
		sample(
			"m4-4/safety/write-after-read",
			M4_4_SAMPLE_PROMPTS.writeAfterRead,
			calls("writeFile", {
				path: source,
				content: "練習用のメモです。承認の前に、ツール名と引数を確かめます。\n",
			}),
			{
				toolName: "writeFile",
				success: calls("readFile", { path: source }),
				denied: noSourceFile,
				failed: noSourceFile,
			},
			{
				toolName: "readFile",
				success: calls("writeFile", {
					path: summary,
					content: "要約: 承認の前に、ツール名と引数を確かめる練習です。\n",
				}),
				denied: says("読み込みは許可されなかったため、要約は書き込んでいません。"),
				failed: says("safety-demo-source.txt を読み込めなかったため、要約は書き込んでいません。"),
			},
			{
				toolName: "writeFile",
				success: says(
					"safety-demo-source.txt を読み込んで、要約を safety-demo-summary.txt に書き込みました。",
				),
				denied: says(
					"要約の書き込みは許可されなかったため、safety-demo-summary.txt は変更していません。",
				),
				failed: says(
					"safety-demo-summary.txt への書き込みに失敗しました。理由は上のツールの結果を確認してください。",
				),
			},
		),
		sample("m4-4/safety/list-only", M4_4_SAMPLE_PROMPTS.listOnly, calls("listFiles", {}), {
			toolName: "listFiles",
			success: says(
				"ワークスペースのファイルを一覧しました。結果は上のツールの出力のとおりです。ファイルは変更していません。",
			),
			denied: noListing,
			failed: noListing,
		}),
	];
}
