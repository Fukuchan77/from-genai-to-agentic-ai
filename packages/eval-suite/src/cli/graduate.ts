// `eval:graduate`: moves a capability task to the regression set, which the quality gate runs. A
// gate check has to be stable and able to fail, so the task needs consecutive passes, a scripted
// `mock` run and a record of a broken change that made it fail.
//
//   node --env-file-if-exists=.env.local packages/eval-suite/src/cli/graduate.ts --task <id>
import path from "node:path";
import type { PlatformConfig } from "@platform/ai-core/config";
import type { SuiteTask } from "../tasks/index.ts";
import {
	asJson,
	type CliDeps,
	CliError,
	type CliIo,
	loadHistory,
	loadTasks,
	MAX_SOURCE_BYTES,
	manifestFile,
	readArguments,
	readTextIfPresent,
	replaceFile,
	runAsScript,
	runCommand,
} from "./capability.ts";

const USAGE = "使い方: --task <課題 ID>";
const ARGUMENT_REASONS = { task: "--task に課題の ID を指定してください。" };

/** Takes out `<!-- … -->`, an unclosed one to the end. One pass, however many there are. */
function withoutComments(text: string): string {
	let kept = "";
	let from = 0;
	for (let open = text.indexOf("<!--"); open >= 0; open = text.indexOf("<!--", from)) {
		kept += text.slice(from, open);
		const close = text.indexOf("-->", open + 4);
		if (close < 0) return kept;
		from = close + 3;
	}
	return kept + text.slice(from);
}

/** The section of the README that holds the records; tables elsewhere are about something else. */
const RECORD_HEADING = "壊した変更と失敗の確認";

/** A cell that is, or starts with, a note that the failure was not seen (`TODO: …`, `未確認（…）`). */
const NOT_YET = /^(?:未$|(?:todo|tbd|n\/a|未確認|未実施|なし)(?![\p{L}\p{N}]))/iu;

const isFilled = (cell: string) => /[\p{L}\p{N}]/u.test(cell) && !NOT_YET.test(cell);

/**
 * Whether the README has a table row for the task with every other cell filled in: the change that
 * broke it and how the failure showed. Only rows of the record section count, and rows in comments
 * and code blocks (fenced or indented) are samples, not records.
 */
function hasBrokenChangeRecord(markdown: string, taskId: string): boolean {
	let fence: string | undefined;
	let inRecords = false;
	for (const raw of withoutComments(markdown).split(/\r?\n/u)) {
		const line = raw.trim();
		const marker = /^(?:`{3,}|~{3,})/u.exec(line)?.[0];
		if (fence !== undefined) {
			if (marker?.startsWith(fence) && line === marker) fence = undefined;
			continue;
		}
		if (marker !== undefined) {
			fence = marker;
			continue;
		}
		const heading = /^#{1,2}\s+(.*)$/u.exec(raw)?.[1];
		if (heading !== undefined) inRecords = heading.trim() === RECORD_HEADING;
		if (!inRecords || !line.startsWith("|") || /^(?: {4}|\t)/u.test(raw)) continue;
		const inner = line.slice(1, line.endsWith("|") ? -1 : undefined);
		const [first = "", ...others] = inner.split(/(?<!\\)\|/u).map((cell) => cell.trim());
		if (first.replaceAll("`", "") !== taskId) continue;
		if (others.length > 0 && others.every(isFilled)) return true;
	}
	return false;
}

/** Why the task may not graduate yet; empty when it may. */
async function missingConditions(
	task: SuiteTask,
	config: PlatformConfig,
	root: string,
): Promise<string[]> {
	const { MAX_HISTORY_RUNS, proposeGraduation } = await import("@platform/ai-core/evals");
	const runs = config.evals.saturationRuns;
	if (runs > MAX_HISTORY_RUNS) {
		throw new CliError([`EVAL_SATURATION_RUNS は ${MAX_HISTORY_RUNS} 以下にしてください。`]);
	}
	const missing: string[] = [];

	const { history, warning } = await loadHistory(root);
	if (warning) {
		missing.push(`評価履歴が読めないため、連続して合格したか確かめられません。${warning}`);
	} else if (!proposeGraduation(history, runs).includes(task.id)) {
		missing.push(
			`直近 ${runs} 回の Capability 評価で連続して合格していません（mise run eval:capability）。`,
		);
	}

	// The script only builds its turns here; nothing runs, so the path is never opened.
	if (!task.script(path.join(root, "workspace")).some(({ turns }) => turns.length > 0)) {
		missing.push(
			"mock の fixture（課題の script が返すシナリオ）がありません。課題の定義に追加してください。",
		);
	}

	const readme = path.join(root, "tests", "regression", "README.md");
	const record = (await readTextIfPresent(readme, MAX_SOURCE_BYTES)) ?? "";
	if (!hasBrokenChangeRecord(record, task.id)) {
		missing.push(
			`壊した変更で失敗することの記録がありません。${readme} の表に、1 列目を課題 ID にして、壊した変更と確認した失敗（評価用 Stryker の結果を含む）を書いた行を足してください。`,
		);
	}
	return missing;
}

export async function main(io: CliIo, deps: CliDeps = {}): Promise<number> {
	return runCommand("eval:graduate", io, deps, async ({ config, root }) => {
		const { graduateArgsSchema, parseManifest } = await import("@platform/ai-core/evals");
		const args = readArguments(io.argv, graduateArgsSchema, ARGUMENT_REASONS, USAGE);
		const { manifest, tasks } = await loadTasks(root, deps.definitions);
		const task = tasks.find(({ id }) => id === args.task);
		if (task === undefined) throw new CliError([`${args.task} という課題はありません。`]);
		if (task.category === "regression") {
			throw new CliError([`${task.id} は既に Regression の課題です。`]);
		}

		const missing = await missingConditions(task, config, root);
		if (missing.length > 0) {
			throw new CliError([
				`${task.id} はまだ卒業できません。`,
				...missing.map((reason) => `- ${reason}`),
			]);
		}

		const next = asJson({ ...manifest, [task.id]: "regression" });
		parseManifest(next);
		await replaceFile(manifestFile(root), next);
		io.stdout(
			`${task.id} を Regression に移しました。mise run gate で実行されることを確かめてください。`,
		);
		return 0;
	});
}

if (import.meta.main) await runAsScript(main);
