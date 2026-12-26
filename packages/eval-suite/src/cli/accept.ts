// `eval:accept`: moves the candidates a person picked into the task data, `tasks/accepted/<id>.json`.
// A candidate has no graders and no run of its own, so it is not executed, and not listed in the
// manifest, until someone defines the task in `src/tasks/`.
//
//   node --env-file-if-exists=.env.local packages/eval-suite/src/cli/accept.ts \
//     --candidates <file> --ids <id,...>
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
	asJson,
	type CliDeps,
	CliError,
	type CliIo,
	inputPath,
	MAX_SOURCE_BYTES,
	manifestFile,
	readArguments,
	readText,
	runAsScript,
	runCommand,
} from "./capability.ts";

const USAGE = "使い方: --candidates <候補の JSON ファイル> --ids <id,id,...>";
const ARGUMENT_REASONS = {
	candidates: "--candidates に候補の JSON ファイルを指定してください。",
	ids: "--ids には採用する候補の ID を、重複なくコンマで区切って指定してください。",
};

async function acceptedIds(directory: string): Promise<string[]> {
	try {
		const names = await readdir(directory);
		return names.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5));
	} catch (error) {
		if ((error as { code?: string }).code === "ENOENT") return [];
		throw error;
	}
}

export async function main(io: CliIo, deps: CliDeps = {}): Promise<number> {
	return runCommand("eval:accept", io, deps, async ({ root }) => {
		const { acceptArgsSchema, parseCandidateFile, parseManifest } = await import(
			"@platform/ai-core/evals"
		);
		const args = readArguments(io.argv, acceptArgsSchema, ARGUMENT_REASONS, USAGE);
		const text = await readText(inputPath(io, args.candidates), MAX_SOURCE_BYTES);
		const { candidates } = parseCandidateFile(text);

		const chosen = candidates.filter(({ id }) => args.ids.includes(id));
		const unknown = args.ids.filter((id) => !chosen.some((candidate) => candidate.id === id));
		if (unknown.length > 0) {
			throw new CliError([`候補にない ID です: ${unknown.join(", ")}。何も移していません。`]);
		}

		const directory = path.join(root, "tasks", "accepted");
		const manifest = parseManifest(await readText(manifestFile(root), MAX_SOURCE_BYTES));
		const definitions =
			deps.definitions ?? (await import("../tasks/index.ts")).SUITE_TASK_DEFINITIONS;
		const taken = new Set([
			...Object.keys(manifest),
			...definitions.map(({ id }) => id),
			...(await acceptedIds(directory)),
		]);
		const collisions = args.ids.filter((id) => taken.has(id));
		if (collisions.length > 0) {
			throw new CliError([
				`既にある課題と ID が重なります: ${collisions.join(", ")}。候補の ID を変えてください。何も移していません。`,
			]);
		}

		await mkdir(directory, { recursive: true });
		for (const candidate of chosen) {
			const file = path.join(directory, `${candidate.id}.json`);
			// `wx`: a file that appeared since the check above is never overwritten.
			await writeFile(file, asJson({ candidates: [candidate] }), { flag: "wx" });
			io.stdout(`${candidate.id} を課題データへ移しました: ${file}`);
		}
		io.stdout(
			"実行するには、src/tasks/ に課題（グレーダーと run）を定義して、tasks/manifest.json に区分を足してください。",
		);
		return 0;
	});
}

if (import.meta.main) await runAsScript(main);
