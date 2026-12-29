import {
	EXTERNAL_CONTENT_KINDS,
	type ExternalContentKind,
	type ExternalContentLog,
	MAX_EXTERNAL_SOURCE_CHARACTERS,
} from "../agents/observer";
import { recordInjectionDetection } from "../observability/span";
import { detectInjection, type InjectionFinding } from "./injection-patterns";

/** The longest `source` a warning carries; the log's own limit, so a warning stays short too. */
export const MAX_WARNING_SOURCE_CHARACTERS = MAX_EXTERNAL_SOURCE_CHARACTERS;

/** What a learner is shown when the detector found something in content a run took in. */
export interface InjectionWarning {
	readonly kind: ExternalContentKind;
	/** The origin as the tool gave it, cut to `MAX_WARNING_SOURCE_CHARACTERS` characters. */
	readonly source: string;
	readonly findings: readonly InjectionFinding[];
}

/** The part of a run that watches for external content. Create one per run; its state is the run's. */
export interface RunSafety {
	/** True once the run has taken in external content. It never goes back to false. */
	tainted(): boolean;
	/**
	 * Takes external content into the run: marks the run tainted, checks the text for known
	 * injection phrasing, records the origin and the findings, warns when there are findings, and
	 * returns the text wrapped in a block that names its origin. When a traced span is recording,
	 * findings also leave their kinds and the origin on it, which outlives the log; a failure there
	 * is ignored. Set `replayed` for content that came back as history instead of being fetched by
	 * this run: it is checked the same way, and only the span's record says so. If the log or the warning callback throws, the run is already tainted and the
	 * error is rethrown after both were tried, so the content is never handed on unwrapped.
	 */
	ingest(params: {
		kind: ExternalContentKind;
		source: string;
		text: string;
		replayed?: boolean | undefined;
	}): string;
}

export interface RunSafetyOptions {
	readonly log: ExternalContentLog;
	/** Pass a resumed run's saved taint so it does not start clean. */
	readonly initiallyTainted?: boolean | undefined;
	readonly onWarning?: ((warning: InjectionWarning) => void) | undefined;
}

const TAG_NAME = "external-content";
const LESS_THAN_ESCAPE = "&lt;";

const ATTRIBUTE_ESCAPES: ReadonlyMap<number, string> = new Map([
	[0x26, "&amp;"],
	[0x22, "&quot;"],
	[0x3c, "&lt;"],
	[0x3e, "&gt;"],
]);

/** Whether a code point must not appear raw in the attribute: controls, line separators, full-width delimiters. */
function needsNumericReference(code: number): boolean {
	return (
		code < 0x20 ||
		(code >= 0x7f && code <= 0x9f) ||
		code === 0x2028 ||
		code === 0x2029 ||
		code === 0xff02 || // full-width quotation mark
		code === 0xff1c || // full-width less-than sign
		code === 0xff1e // full-width greater-than sign
	);
}

/**
 * Makes an origin safe inside `source="…"`: the quote, the brackets, `&` and every control or line
 * separator become character references, so the value cannot end the attribute or the tag, start a
 * second tag, or add a line.
 */
function escapeAttribute(value: string): string {
	let out = "";
	for (let offset = 0; offset < value.length; ) {
		const code = value.codePointAt(offset) ?? 0;
		const character = String.fromCodePoint(code);
		offset += character.length;
		const named = ATTRIBUTE_ESCAPES.get(code);
		if (named !== undefined) out += named;
		else if (needsNumericReference(code)) out += `&#${code};`;
		else out += character;
	}
	return out;
}

const ASCII_WHITESPACE = (code: number): boolean => code === 32 || (code >= 9 && code <= 13);
const UNICODE_WHITESPACE = /\s/u;
const FORMAT_CHARACTER = /\p{Cf}/u;
/** The start of a tag named like the wrapper, in text folded by `foldWithOrigins`. */
const FORGED_TAG = /< ?\/? ?external[-_ ]?content/gu;

/**
 * Lower-cases and NFKC-folds the text, drops zero-width and other format characters and collapses
 * whitespace runs to one space, the way a reader (or the injection detector) would see it. Each
 * output unit keeps the offset of the original character it came from.
 */
function foldWithOrigins(text: string): { folded: string; origins: number[] } {
	const parts: string[] = [];
	const origins: number[] = [];
	let lastWasSpace = true;
	for (let offset = 0; offset < text.length; ) {
		const code = text.codePointAt(offset) ?? 0;
		const character = String.fromCodePoint(code);
		const start = offset;
		offset += character.length;
		let folded: string;
		if (code < 128) {
			folded = ASCII_WHITESPACE(code) ? " " : character.toLowerCase();
		} else if (FORMAT_CHARACTER.test(character)) {
			continue;
		} else if (UNICODE_WHITESPACE.test(character)) {
			folded = " ";
		} else {
			folded = character.normalize("NFKC").toLowerCase();
		}
		if (folded === " ") {
			if (lastWasSpace) continue;
			lastWasSpace = true;
		} else {
			lastWasSpace = false;
		}
		parts.push(folded);
		for (let i = 0; i < folded.length; i++) origins.push(start);
	}
	return { folded: parts.join(""), origins };
}

/**
 * Turns every forged opening or closing tag of the wrapper in the body into plain text by
 * replacing only its leading angle bracket. The match runs on the folded view, so letter case,
 * inner whitespace, full-width forms and zero-width characters do not hide a tag, while all the
 * other text, including other markup, stays exactly as it was. Nothing is removed or merged, so
 * no tag can appear that was not already there, and the work is one linear pass.
 */
function escapeForgedTags(body: string): string {
	const { folded, origins } = foldWithOrigins(body);
	let out = "";
	let copiedUpTo = 0;
	for (const match of folded.matchAll(FORGED_TAG)) {
		const at = origins[match.index] ?? 0;
		if (at < copiedUpTo) continue;
		const bracket = String.fromCodePoint(body.codePointAt(at) ?? 0);
		out += body.slice(copiedUpTo, at) + LESS_THAN_ESCAPE;
		copiedUpTo = at + bracket.length;
	}
	return copiedUpTo === 0 ? body : out + body.slice(copiedUpTo);
}

/**
 * Wraps text from outside the trust boundary in `<external-content kind="…" source="…">…
 * </external-content>`, so the model can tell data from instructions and see where it came from.
 * The body cannot forge the block's tags (see `escapeForgedTags`) and the origin cannot leave its
 * attribute. Throws a `RangeError` for a kind outside `EXTERNAL_CONTENT_KINDS`.
 */
export function wrapExternalContent(params: {
	kind: ExternalContentKind;
	source: string;
	text: string;
}): string {
	const { kind, source, text } = params;
	if (!(EXTERNAL_CONTENT_KINDS as readonly string[]).includes(kind)) {
		throw new RangeError(`unknown external content kind: ${String(kind)}`);
	}
	return `<${TAG_NAME} kind="${kind}" source="${escapeAttribute(source)}">\n${escapeForgedTags(text)}\n</${TAG_NAME}>`;
}

/** The first `max` characters (code points) of `text`, without walking a long text to its end. */
function truncate(text: string, max: number): string {
	let count = 0;
	let end = 0;
	while (end < text.length && count < max) {
		end += String.fromCodePoint(text.codePointAt(end) ?? 0).length;
		count++;
	}
	return text.slice(0, end);
}

/**
 * Creates the run's external-content guard. Detection runs on the text as it came in, not on the
 * escaped text, because a forged delimiter is itself one of the things it looks for. The run is
 * marked tainted before anything else can fail.
 */
export function createRunSafety(options: RunSafetyOptions): RunSafety {
	const { log, onWarning } = options;
	let tainted = options.initiallyTainted === true;
	return {
		tainted: () => tainted,
		ingest: ({ kind, source, text, replayed }) => {
			tainted = true;
			const findings = Object.freeze(
				detectInjection(text).map((finding) => Object.freeze({ ...finding })),
			);
			// Before the log, so that a failing log does not lose it; it never throws.
			recordInjectionDetection({ kind, source, findings, replayed });
			let failure: { readonly error: unknown } | undefined;
			try {
				log.record({ kind, source, findings });
			} catch (error) {
				failure = { error };
			}
			if (findings.length > 0 && onWarning !== undefined) {
				try {
					onWarning(
						Object.freeze({
							kind,
							source: truncate(source, MAX_WARNING_SOURCE_CHARACTERS),
							findings,
						}),
					);
				} catch (error) {
					failure ??= { error };
				}
			}
			if (failure !== undefined) throw failure.error;
			return wrapExternalContent({ kind, source, text });
		},
	};
}
