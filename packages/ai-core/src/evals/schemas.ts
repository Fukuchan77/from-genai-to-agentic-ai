import { z } from "zod";
import { TOOL_RISKS } from "../aci/types";
import { STOP_REASONS } from "../agents/stop-reason";
import { PlatformError } from "../errors";
import { MAX_TRIALS, type RunStatus, type TrialFailureReason } from "./runner";
import { MAX_SYNTHESIZE_COUNT } from "./synthesize";
import { EVAL_CATEGORIES, type EvalReport, type TaskVerdict, type Trial } from "./types";

// Schemas for what the eval commands read from outside: their arguments, the category manifest, the
// synthesized candidates and the report file. The package that runs the commands has no `zod`
// dependency of its own, so everything it has to validate is defined here.

/** The history file accepts ids up to this length; a task id must fit in it. */
const MAX_TASK_ID_LENGTH = 100;
/** A lowercase letter or digit, then those or hyphens: safe as a file name part and an object key. */
const TASK_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
/** The names that match the pattern and already mean something on every plain object. */
const RESERVED_IDS: ReadonlySet<string> = new Set(["constructor", "prototype"]);

export const taskIdSchema = z
	.string()
	.max(MAX_TASK_ID_LENGTH)
	.regex(TASK_ID_PATTERN)
	.refine((id) => !RESERVED_IDS.has(id), "This task id is reserved.");

// ---- Command arguments ----

/**
 * A count given as text. Only plain decimal digits are read: `Number` would also take "", " 3 ",
 * "1e1" and "0x10". The messages name the range and never the value.
 */
function countArgument(max: number) {
	const message = `Give a whole number from 1 to ${max}.`;
	return z
		.string(message)
		.regex(/^(0|[1-9][0-9]*)$/, message)
		.transform(Number)
		.pipe(z.number(message).min(1, message).max(max, message));
}

const MAX_PATH_LENGTH = 4096;

/** Any path the learner names, relative or absolute; only unusable text is refused. */
const filePathArgument = z
	.string()
	.max(MAX_PATH_LENGTH)
	.refine(
		(path) => path.trim().length > 0 && !/\p{Cc}/u.test(path),
		"Give a file path without control characters.",
	);

/** `a,b,c`: distinct task ids, at most as many as one synthesis can produce. */
const idListArgument = z
	.string()
	.max(MAX_SYNTHESIZE_COUNT * (MAX_TASK_ID_LENGTH + 1))
	.transform((list) => list.split(","))
	.pipe(z.array(taskIdSchema).max(MAX_SYNTHESIZE_COUNT))
	.refine((ids) => new Set(ids).size === ids.length, "An id is listed more than once.");

/** `eval:capability`. Without `trials` the configured default applies. */
export const capabilityArgsSchema = z.strictObject({
	trials: countArgument(MAX_TRIALS).optional(),
	task: taskIdSchema.optional(),
});

/** `eval:review`. */
export const reviewArgsSchema = z.strictObject({ report: filePathArgument });

/** `eval:graduate`. */
export const graduateArgsSchema = z.strictObject({ task: taskIdSchema });

/** `eval:synthesize`. */
export const synthesizeArgsSchema = z.strictObject({
	brief: filePathArgument,
	count: countArgument(MAX_SYNTHESIZE_COUNT),
});

/** `eval:accept`. */
export const acceptArgsSchema = z.strictObject({
	candidates: filePathArgument,
	ids: idListArgument,
});

// ---- Files ----

/**
 * Reads one JSON file's text. The files can be edited by anyone, so an error names the kind of
 * defect (and, when the keys are the schema's own, the field) but never quotes the content.
 */
function readJson(text: string, label: string, maxLength: number): unknown {
	if (typeof text !== "string" || text.length > maxLength) invalidFile(label, "it is too large");
	try {
		return JSON.parse(text);
	} catch {
		invalidFile(label, "it is not valid JSON");
	}
}

function invalidFile(label: string, reason: string): never {
	throw new PlatformError("invalid-request", `The ${label} is invalid: ${reason}.`);
}

/** For schemas whose object keys are fixed, so an issue path cannot carry text from the file. */
function parseFields<T>(label: string, schema: z.ZodType<T>, json: unknown): T {
	const result = schema.safeParse(json);
	if (result.success) return result.data;
	const issue = result.error.issues[0];
	invalidFile(label, `the value at ${issue?.path.join(".") || "(root)"} is not accepted`);
}

/**
 * A list read from a file. `z.array` checks every element and keeps an issue for each bad one, which
 * runs a large corrupt file out of memory; this stops at the first. The length is checked first.
 */
function listOf<T>(element: z.ZodType<T>, max = Number.MAX_SAFE_INTEGER) {
	return z
		.custom<unknown[]>((value) => Array.isArray(value) && value.length <= max)
		.transform((values, context) => {
			const parsed: T[] = [];
			for (const [index, value] of values.entries()) {
				const result = element.safeParse(value);
				if (!result.success) {
					const path = [index, ...(result.error.issues[0]?.path ?? [])];
					context.addIssue({ code: "custom", path, message: "This entry is not accepted." });
					return z.NEVER;
				}
				parsed.push(result.data);
			}
			return parsed;
		});
}

/** The history records at most this many tasks per run, and a run holds the capability tasks. */
export const MAX_MANIFEST_CAPABILITY_TASKS = 100;
export const MAX_MANIFEST_TASKS = 1000;
const MAX_MANIFEST_LENGTH = 1024 * 1024;

/**
 * `z.record` drops a `__proto__` key without an issue, so it is refused before the record sees the
 * object. The size is checked here too, before every key is validated.
 */
const manifestObject = z.custom<Record<string, unknown>>(
	(value) =>
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		!Object.hasOwn(value, "__proto__") &&
		Object.keys(value).length <= MAX_MANIFEST_TASKS,
	"The manifest must be an object of task ids, within the task limit.",
);

/** `manifest.json`: the category of every task. Graduating a task rewrites its value. */
export const manifestSchema = manifestObject
	.pipe(z.record(taskIdSchema, z.enum(EVAL_CATEGORIES)))
	.refine(
		(manifest) =>
			Object.values(manifest).filter((category) => category === "capability").length <=
			MAX_MANIFEST_CAPABILITY_TASKS,
		"There are too many capability tasks.",
	)
	.readonly();

export type EvalManifest = z.output<typeof manifestSchema>;

/** A JSON string literal, unrolled so that a long one is matched without backtracking. */
const JSON_STRING = /"[^"\\]*(?:\\.[^"\\]*)*"/g;

export function parseManifest(text: string): EvalManifest {
	const label = "task manifest";
	const json = readJson(text, label, MAX_MANIFEST_LENGTH);
	const result = manifestSchema.safeParse(json);
	if (!result.success) {
		invalidFile(label, "it must map task ids to capability or regression, within the task limit");
	}
	// `JSON.parse` keeps the last of two equal keys, which could move a regression task out of the
	// gate unnoticed. A valid manifest has exactly one key and one value string per task.
	if ((text.match(JSON_STRING)?.length ?? 0) > Object.keys(result.data).length * 2) {
		invalidFile(label, "a task is listed more than once");
	}
	return result.data;
}

export const MAX_CANDIDATE_DESCRIPTION_LENGTH = 1000;
export const MAX_CANDIDATE_INPUT_LENGTH = 4000;
const MAX_CANDIDATE_FILE_LENGTH = 4 * 1024 * 1024;

/** A refinement rather than a pattern: it stays out of the JSON Schema sent to the model. */
function filledText(max: number) {
	return z
		.string()
		.max(max)
		.refine((text) => text.trim().length > 0, "Must not be blank.");
}

/**
 * One synthesized task, also the schema handed to `synthesizeEvalTasks`. It has no graders (those
 * are code) and no category (the manifest decides it). The descriptions reach the model.
 */
export const evalCandidateSchema = z.strictObject({
	id: taskIdSchema.describe("課題の短い識別子。英小文字、数字、ハイフンだけを使う"),
	description: filledText(MAX_CANDIDATE_DESCRIPTION_LENGTH).describe("この課題が何を確かめるか"),
	input: filledText(MAX_CANDIDATE_INPUT_LENGTH).describe("エージェントに渡す依頼の本文"),
	shouldAct: z
		.boolean()
		.describe(
			"エージェントが変更を伴う操作をすべき依頼なら true、読むだけで済ませるべきなら false",
		),
});

export type EvalCandidate = z.output<typeof evalCandidateSchema>;

/** The candidates file, kept outside the evaluation set until a person accepts entries from it. */
export const candidateFileSchema = z.strictObject({
	candidates: listOf(evalCandidateSchema, MAX_SYNTHESIZE_COUNT).refine(
		(candidates) => new Set(candidates.map(({ id }) => id)).size === candidates.length,
		"Two candidates share an id.",
	),
});

export type CandidateFile = z.output<typeof candidateFileSchema>;

/**
 * Each candidate is generated on its own, so two can come back with the same id. Later ones get a
 * numbered suffix, because a person accepts candidates by id.
 */
export function buildCandidateFile(candidates: readonly EvalCandidate[]): CandidateFile {
	const taken = new Set<string>();
	const renamed = candidates.map((candidate) => {
		let { id } = candidate;
		for (let n = 2; taken.has(id); n += 1) {
			const suffix = `-${n}`;
			id = `${candidate.id.slice(0, MAX_TASK_ID_LENGTH - suffix.length)}${suffix}`;
		}
		taken.add(id);
		return { ...candidate, id };
	});
	return parseFields("candidate file", candidateFileSchema, { candidates: renamed });
}

export function parseCandidateFile(text: string): CandidateFile {
	const label = "candidate file";
	return parseFields(label, candidateFileSchema, readJson(text, label, MAX_CANDIDATE_FILE_LENGTH));
}

/** Transcripts make reports large; this still bounds what is read into memory. */
const MAX_REPORT_LENGTH = 32 * 1024 * 1024;

const countSchema = z.number().int().nonnegative();

/** Lists every member of a union: the compiler rejects a missing or an unknown one. */
function vocabulary<T extends string>(members: Record<T, true>) {
	return z.enum(Object.keys(members) as [T, ...T[]]);
}

const verdictSchema = vocabulary<TaskVerdict>({
	pass: true,
	fail: true,
	"budget-exhausted": true,
});
const statusSchema = vocabulary<RunStatus>({
	completed: true,
	"budget-exhausted": true,
	aborted: true,
});
const failureReasonSchema = vocabulary<TrialFailureReason>({
	"execute-error": true,
	"invalid-trial": true,
	aborted: true,
	"grading-error": true,
	"grader-failed": true,
	"over-trigger": true,
	"run-error": true,
	"run-aborted": true,
	"run-timeout": true,
});

// Objects inside the report file are not strict: the runner's values are written as they are, and a
// field added to them later must not make an old reader refuse the file. Unknown fields are dropped.
const taskReportSchema = z
	.object({
		taskId: taskIdSchema,
		trials: countSchema,
		passed: countSchema,
		successRate: z.number().min(0).max(1),
		score: z.number().optional(),
		durationMs: z.number().nonnegative(),
		tokens: countSchema,
		verdict: verdictSchema,
		overTrigger: z.boolean(),
		unknown: countSchema,
		failures: listOf(
			z.object({ trial: countSchema, reason: failureReasonSchema }),
			MAX_TRIALS,
		).optional(),
	})
	// JSON drops an `undefined` score; the report type has the key.
	.transform(({ score, failures, ...task }) => ({
		...task,
		score,
		...(failures === undefined ? {} : { failures }),
	}));

const trialSchema = z.object({
	taskId: taskIdSchema,
	index: countSchema.max(MAX_TRIALS - 1),
	transcript: z.object({
		steps: listOf(
			z.object({
				toolCalls: listOf(
					z
						.object({ name: z.string(), input: z.unknown().optional(), risk: z.enum(TOOL_RISKS) })
						.transform(({ name, input, risk }) => ({ name, input, risk })),
				),
				text: z.string(),
			}),
		),
	}),
	outcome: z
		.object({ state: z.unknown().optional(), finalText: z.string() })
		.transform(({ state, finalText }) => ({ state, finalText })),
	durationMs: z.number().nonnegative(),
	usage: z.object({ inputTokens: countSchema, outputTokens: countSchema }),
	stopReason: z.enum(STOP_REASONS),
});

const reportFileSchema = z.strictObject({
	report: z.object({
		category: z.enum(EVAL_CATEGORIES),
		startedAt: z.iso.datetime(),
		tasks: listOf(taskReportSchema, MAX_MANIFEST_TASKS),
		saturated: z.boolean(),
		status: statusSchema.optional(),
	}),
	trials: listOf(trialSchema, MAX_MANIFEST_TASKS * MAX_TRIALS),
});

export interface ReportFile {
	readonly report: EvalReport & { readonly status?: RunStatus | undefined };
	readonly trials: readonly Trial<unknown>[];
}

/**
 * The JSON report of a capability run, `{ report, trials }`. A trial's tool inputs and outcome
 * state may be left out: the review sheet prints neither.
 */
export function parseReportFile(text: string): ReportFile {
	const label = "report file";
	return parseFields(label, reportFileSchema, readJson(text, label, MAX_REPORT_LENGTH));
}
