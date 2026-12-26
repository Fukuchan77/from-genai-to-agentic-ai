// `eval:review`: prints the sheet a Human SME fills in for one report of `eval:capability`.
//
//   node --env-file-if-exists=.env.local packages/eval-suite/src/cli/review.ts --report <file.json>
import {
	type CliDeps,
	type CliIo,
	inputPath,
	printable,
	readArguments,
	readText,
	runAsScript,
	runCommand,
} from "./capability.ts";

const USAGE = "使い方: --report <レポートの JSON ファイル>";
const ARGUMENT_REASONS = { report: "--report にレポートの JSON ファイルを指定してください。" };
/** Transcripts make a report large; this still bounds what is read. */
const MAX_REPORT_BYTES = 32 * 1024 * 1024;

export async function main(io: CliIo, deps: CliDeps = {}): Promise<number> {
	return runCommand("eval:review", io, deps, async () => {
		const { parseReportFile, renderReviewSheet, reviewArgsSchema } = await import(
			"@platform/ai-core/evals"
		);
		const args = readArguments(io.argv, reviewArgsSchema, ARGUMENT_REASONS, USAGE);
		const text = await readText(inputPath(io, args.report), MAX_REPORT_BYTES);
		const { report, trials } = parseReportFile(text);
		io.stdout(printable(renderReviewSheet(report, trials)));
		return 0;
	});
}

if (import.meta.main) await runAsScript(main);
