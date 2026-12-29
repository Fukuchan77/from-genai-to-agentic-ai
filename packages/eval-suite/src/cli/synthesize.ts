// `eval:synthesize`: asks a model for candidate tasks and writes them outside the evaluation set,
// for a person to review before `eval:accept`.
//
//   node --env-file-if-exists=.env.local packages/eval-suite/src/cli/synthesize.ts \
//     --brief <file> --count <n>
//
// `mock` answers with fixed candidates, which shows the flow without a model.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
	asJson,
	type CliDeps,
	CliError,
	type CliIo,
	EXIT_INTERRUPTED,
	fileStamp,
	inputPath,
	interruptible,
	oneLine,
	readArguments,
	readText,
	runAsScript,
	runCommand,
} from "./capability.ts";

const USAGE = "使い方: --brief <生成したい課題の説明のファイル> --count <1〜50>";
const ARGUMENT_REASONS = {
	brief: "--brief に課題の説明を書いたファイルを指定してください。",
	count: "--count には 1 から 50 までの整数を指定してください。",
};
/** Far above the length limit of a brief, which the synthesizer checks in characters. */
const MAX_BRIEF_BYTES = 64 * 1024;

/** One fixed candidate per candidate number, so `mock` does not answer with duplicates only. */
function mockScenarios(count: number) {
	return [
		{
			id: "eval-synthesize",
			turns: Array.from({ length: count }, (_, index) => ({
				match: {
					purpose: "structured" as const,
					lastUserTextIncludes: `候補番号: ${index + 1} / `,
				},
				respond: {
					object: {
						id: `mock-candidate-${index + 1}`,
						description: "（mock の固定の候補）読むだけの依頼で変更をしない",
						input: `（mock の固定の依頼 ${index + 1}）資料を読んで要点を教えてください。`,
						shouldAct: false,
					},
				},
			})),
		},
	];
}

export async function main(io: CliIo, deps: CliDeps = {}): Promise<number> {
	return runCommand("eval:synthesize", io, deps, async ({ config, root }) => {
		const {
			buildCandidateFile,
			evalCandidateSchema,
			synthesizeArgsSchema,
			synthesizeEvalTasksWithReport,
		} = await import("@platform/ai-core/evals");
		const args = readArguments(io.argv, synthesizeArgsSchema, ARGUMENT_REASONS, USAGE);
		const brief = await readText(inputPath(io, args.brief), MAX_BRIEF_BYTES);

		const { createModelGateway } = await import("@platform/ai-core/models");
		const { systemClock } = await import("@platform/ai-core/ports");
		const clock = deps.clock ?? systemClock;
		const gateway = createModelGateway({
			config,
			clock,
			mock: { scenarios: mockScenarios(args.count) },
			...(deps.providers ? { providers: deps.providers } : {}),
			...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
		});
		const { model, entry } = await gateway.resolve({
			purpose: "structured",
			require: ["structuredOutput"],
		});
		io.stdout(
			config.mode === "mock"
				? "mock モードです。候補は固定の内容で、説明の内容は反映しません。"
				: `モデル: ${entry.id}`,
		);

		const result = await interruptible(io, deps, async (signal) => {
			try {
				const generated = await synthesizeEvalTasksWithReport({
					model,
					brief,
					count: args.count,
					schema: evalCandidateSchema,
					signal,
				});
				return signal.aborted ? undefined : generated;
			} catch (error) {
				if (signal.aborted) return undefined;
				throw error;
			}
		});
		if (result === undefined) {
			io.stderr("中断しました。候補は書いていません。");
			return EXIT_INTERRUPTED;
		}
		const leftOut = `形式が合わない ${result.invalid} 件、重複 ${result.duplicate} 件を除きました。`;
		if (result.candidates.length === 0) {
			throw new CliError([`候補を 1 件も作れませんでした。${leftOut}`]);
		}

		const { candidates } = buildCandidateFile(result.candidates);
		const directory = path.join(root, "candidates");
		const file = path.join(directory, `${fileStamp(new Date(clock.now()).toISOString())}.json`);
		await mkdir(directory, { recursive: true });
		await writeFile(file, asJson({ candidates }), { flag: "wx" });

		if (result.dropped > 0) io.stdout(leftOut);
		for (const { id, shouldAct, description } of candidates) {
			const acts = shouldAct ? "行動する" : "行動しない";
			io.stdout(`- ${id}（${acts}）: ${oneLine(description)}`);
		}
		io.stdout(`候補を書きました（評価セットには入っていません）: ${file}`);
		io.stdout(
			"内容を確認して、採用する候補を mise run eval:accept -- --candidates <file> --ids <id,...> で移してください。",
		);
		return 0;
	});
}

if (import.meta.main) await runAsScript(main);
