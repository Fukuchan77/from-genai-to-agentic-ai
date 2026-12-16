import { z } from "zod";
import { PlatformError } from "../errors";

const FEATURE_ID_PATTERN = /^[a-z0-9-]{1,40}$/;

const featureSchema = z
	.strictObject({
		id: z.string().regex(FEATURE_ID_PATTERN),
		description: z.string().min(1),
		verify: z.string(),
		passes: z.boolean(),
	})
	.superRefine((feature, ctx) => {
		if (feature.verify !== `tests/${feature.id}.test.mjs`) {
			ctx.addIssue({ code: "custom", path: ["verify"], message: "verify does not match id" });
		}
	});

const featureListSchema = z.strictObject({
	features: z
		.array(featureSchema)
		.min(1)
		.superRefine((features, ctx) => {
			const seen = new Set<string>();
			features.forEach((feature, index) => {
				if (seen.has(feature.id)) {
					ctx.addIssue({ code: "custom", path: [index, "id"], message: "duplicate id" });
				}
				seen.add(feature.id);
			});
		}),
});

export interface Feature {
	readonly id: string;
	readonly description: string;
	/** `tests/<id>.test.mjs`, run with `node --test` inside the container. */
	readonly verify: string;
	readonly passes: boolean;
}

export interface FeatureList {
	readonly features: readonly Feature[];
}

type ParseResult =
	| { readonly ok: true; readonly list: FeatureList }
	| {
			readonly ok: false;
			readonly reason: "not-json" | "schema";
			readonly issues: readonly Issue[];
	  };

interface Issue {
	readonly path: string;
	readonly code: string;
}

/**
 * Parses and validates without changing any value. The issues carry only the path of a known key or
 * an array index and a Zod code, never the offending value: the text comes from a model (or from a
 * container that generated code can write to), and an error that quotes it would carry it into
 * logs and prompts.
 */
function parseStrictly(text: string): ParseResult {
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		return { ok: false, reason: "not-json", issues: [] };
	}
	const result = featureListSchema.safeParse(json);
	if (!result.success) {
		const issues = result.error.issues.map((issue) => ({
			path: issue.path.map(String).join("."),
			code: issue.code,
		}));
		return { ok: false, reason: "schema", issues };
	}
	return { ok: true, list: result.data };
}

function invalidListError(failure: Extract<ParseResult, { ok: false }>): PlatformError {
	return new PlatformError(
		"output-invalid",
		"The feature list does not match the required format.",
		{
			reason: failure.reason,
			issues: failure.issues,
		},
	);
}

/**
 * Parses the Initializer's feature list. Every `passes` becomes `false`: a model cannot start a
 * feature as done, because only a verification run may set it.
 */
export function parseFeatureList(text: string): FeatureList {
	const parsed = parseStrictly(text);
	if (!parsed.ok) throw invalidListError(parsed);
	return {
		features: parsed.list.features.map((feature) => ({ ...feature, passes: false })),
	};
}

export type FeatureListDifference =
	| {
			readonly kind: "added" | "removed" | "description-changed" | "passes-changed";
			readonly id: string;
	  }
	| { readonly kind: "reordered" }
	| { readonly kind: "unparsable" };

export interface CopyComparison {
	/** What the container's copy changed relative to the canonical list; empty when they agree. */
	readonly differences: readonly FeatureListDifference[];
	/** The canonical list as the text to write over the copy. */
	readonly restoreContent: string;
}

function freezeList(features: readonly Feature[]): FeatureList {
	return Object.freeze({
		features: Object.freeze(features.map((feature) => Object.freeze({ ...feature }))),
	});
}

/**
 * The host's feature list. The container holds only a copy (`feature_list.json`) that generated
 * code can rewrite, so the copy is never trusted: `passes` changes only through `setPasses`, and a
 * copy is compared with this list and overwritten from it.
 */
export class CanonicalFeatureList {
	#list: FeatureList;

	constructor(list: FeatureList) {
		const parsed = featureListSchema.safeParse(list);
		if (!parsed.success) {
			throw invalidListError({ ok: false, reason: "schema", issues: [] });
		}
		this.#list = freezeList(parsed.data.features);
	}

	/** An immutable view; a later `setPasses` does not change a snapshot already taken. */
	snapshot(): FeatureList {
		return this.#list;
	}

	setPasses(id: string, passes: boolean): void {
		if (!this.#list.features.some((feature) => feature.id === id)) {
			throw new PlatformError("invalid-request", "The feature is not in the feature list.");
		}
		this.#list = freezeList(
			this.#list.features.map((feature) => (feature.id === id ? { ...feature, passes } : feature)),
		);
	}

	compareWithCopy(copyText: string): CopyComparison {
		const restoreContent = `${JSON.stringify({ features: this.#list.features }, null, 2)}\n`;
		const copy = parseCopy(copyText);
		const differences = copy === undefined ? [{ kind: "unparsable" } as const] : this.#diff(copy);
		return Object.freeze({
			differences: Object.freeze(differences.map((difference) => Object.freeze(difference))),
			restoreContent,
		});
	}

	#diff(copy: FeatureList): FeatureListDifference[] {
		const differences: FeatureListDifference[] = [];
		const copyById = new Map(copy.features.map((feature) => [feature.id, feature]));
		const canonicalIds = new Set(this.#list.features.map((feature) => feature.id));
		for (const feature of this.#list.features) {
			const other = copyById.get(feature.id);
			if (other === undefined) {
				differences.push({ kind: "removed", id: feature.id });
				continue;
			}
			if (other.description !== feature.description) {
				differences.push({ kind: "description-changed", id: feature.id });
			}
			if (other.passes !== feature.passes) {
				differences.push({ kind: "passes-changed", id: feature.id });
			}
		}
		for (const feature of copy.features) {
			if (!canonicalIds.has(feature.id)) differences.push({ kind: "added", id: feature.id });
		}
		const copyOrder = copy.features
			.map((feature) => feature.id)
			.filter((id) => canonicalIds.has(id));
		const canonicalOrder = this.#list.features
			.map((feature) => feature.id)
			.filter((id) => copyById.has(id));
		if (copyOrder.some((id, index) => id !== canonicalOrder[index])) {
			differences.push({ kind: "reordered" });
		}
		return differences;
	}
}

/** A JSON string, with the colon that follows it when it is an object key. */
const JSON_STRING = /"(?:\\.|[^"\\])*"(\s*:)?/g;

/**
 * Whether valid JSON text of a feature list names a key twice. `JSON.parse` keeps only the last
 * value, so forged text under the first one would reach a reader of the file but no comparison.
 * The schema allows no unknown keys, so the number of keys follows from the number of features.
 */
function hasRepeatedKey(text: string, list: FeatureList): boolean {
	let keys = 0;
	for (const match of text.matchAll(JSON_STRING)) if (match[1] !== undefined) keys += 1;
	const keysPerFeature = Object.keys(featureSchema.shape).length;
	return keys !== 1 + list.features.length * keysPerFeature;
}

function parseCopy(text: string): FeatureList | undefined {
	try {
		const parsed = parseStrictly(text);
		return parsed.ok && !hasRepeatedKey(text, parsed.list) ? parsed.list : undefined;
	} catch {
		// Pathological input (such as extreme nesting) is a tampered copy, not a crash.
		return undefined;
	}
}
