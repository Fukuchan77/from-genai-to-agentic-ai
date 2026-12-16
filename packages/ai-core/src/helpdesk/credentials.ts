/** The kinds of credential shapes the final answer is checked for. */
export const CREDENTIAL_KINDS = [
	"plaintext-password",
	"temporary-password",
	"api-key",
	"access-token",
] as const;

export type CredentialKind = (typeof CREDENTIAL_KINDS)[number];

// A value is a run of printable ASCII without quotes, brackets or separators, so a Japanese
// sentence after the value ends it. Runs are bounded so that no pattern can backtrack heavily.
const VALUE = "[A-Za-z0-9!#$%&*+\\-./:;<=>?@^_~]";
const OPEN = "[「『\"'“‘`]?";
const SEPARATOR = "\\s{0,3}(?:は|が|を|:|：|=|＝|is)\\s{0,3}";

const TEMPORARY_LABEL =
	"(?:(?:仮|一時|初期|臨時)(?:の)?パスワード|(?:temp(?:orary)?|initial)[ _-]?(?:password|passwd|pwd)|one[- ]time[ _-]?password)";
const PASSWORD_LABEL = "(?:パスワード|password|passwd|pwd)";
const KEY_LABEL = "(?:API[ _-]?キー|API[ _-]?key|apikey|secret[ _-]?key|シークレットキー)";
const TOKEN_LABEL =
	"(?:アクセストークン|access[ _-]?token|auth[ _-]?token|bearer[ _-]?token|token)";

function labelled(label: string, min: number, max: number): RegExp {
	return new RegExp(`${label}${SEPARATOR}${OPEN}(${VALUE}{${min},${max}})`, "gid");
}

const TEMPORARY = labelled(TEMPORARY_LABEL, 6, 128);
const PASSWORD = labelled(PASSWORD_LABEL, 6, 128);
const LABELLED_KEY = labelled(KEY_LABEL, 12, 256);
const LABELLED_TOKEN = labelled(TOKEN_LABEL, 12, 512);

// Shapes that are credentials on their own, whatever the surrounding words are. The `d` flag gives
// the offsets that redaction needs; a pattern with a capture group names the value inside the match
// (the "Bearer" word stays), otherwise the whole match is the value.
const KEY_SHAPES: readonly RegExp[] = [
	/\bsk-[A-Za-z0-9_-]{12,200}/dg,
	/\btvly-[A-Za-z0-9_-]{12,200}/dg,
	/\bAKIA[0-9A-Z]{16}\b/dg,
	/\bAIza[0-9A-Za-z_-]{30,60}/dg,
];
const TOKEN_SHAPES: readonly RegExp[] = [
	/\bgh[pousr]_[A-Za-z0-9]{20,255}/dg,
	/\bgithub_pat_[A-Za-z0-9_]{20,255}/dg,
	/\bxox[abprs]-[A-Za-z0-9-]{10,200}/dg,
	/\bBearer\s{1,3}([A-Za-z0-9._~+/=-]{12,512})/dgi,
	/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/dg,
];

/** A bracketed or starred value is a placeholder, not a secret. */
function isPlaceholder(value: string): boolean {
	return /^[<[{(*xX._-]/.test(value) && (/^[<[{(]/.test(value) || /^([*xX._-])\1+$/.test(value));
}

/** A link or a hyphenated word is guidance, not a secret ("パスワードは https://…/reset から"). */
function looksLikeProse(value: string): boolean {
	return /:\/\/|^www\./i.test(value) || /^[A-Za-z]+(?:[-_.][A-Za-z]+)+$/.test(value);
}

/** A password needs a digit, a symbol, or mixed case; a plain lower-case word ("required") is not one. */
function looksLikePassword(value: string): boolean {
	if (isPlaceholder(value) || looksLikeProse(value)) return false;
	return /[0-9!#$%&*+\-./:;<=>?@^_~]/.test(value) || (/[a-z]/.test(value) && /[A-Z]/.test(value));
}

/** A labelled key or token needs a digit or mixed case: "is automatically-refreshed" is a sentence. */
function looksLikeSecret(value: string): boolean {
	if (isPlaceholder(value) || looksLikeProse(value)) return false;
	return /[0-9]/.test(value) || (/[a-z]/.test(value) && /[A-Z]/.test(value));
}

/** The position of one matched credential value in the text that was searched. */
export interface CredentialSpan {
	readonly kind: CredentialKind;
	/** Offset of the first character of the value, in UTF-16 code units. */
	readonly start: number;
	/** Offset after the last character of the value. */
	readonly end: number;
}

function* matchedValues(
	text: string,
	pattern: RegExp,
	accept: (value: string) => boolean,
): Generator<{ start: number; end: number }> {
	for (const match of text.matchAll(pattern)) {
		const indices = match.indices?.[1] ?? match.indices?.[0];
		if (indices === undefined || !accept(match[1] ?? match[0])) continue;
		yield { start: indices[0], end: indices[1] };
	}
}

/**
 * Finds where credential shapes sit in the text. This is the single decision procedure behind both
 * `detectCredentialShapes` (which keeps only the kinds) and `redactCredentialShapes` (which uses the
 * positions), so the two can never disagree about what a credential is.
 *
 * A temporary password is not also reported as a plain password: when one is found, every
 * temporary-password match is cut out of the text before the plain-password check, and the offsets
 * of that check are mapped back to the original text.
 */
export function findCredentialSpans(text: string): readonly CredentialSpan[] {
	const spans: CredentialSpan[] = [];
	const add = (kind: CredentialKind, values: Iterable<{ start: number; end: number }>): void => {
		for (const value of values) spans.push({ kind, ...value });
	};

	const temporary = [...matchedValues(text, TEMPORARY, looksLikePassword)];
	add("temporary-password", temporary);

	if (temporary.length === 0) {
		add("plaintext-password", matchedValues(text, PASSWORD, looksLikePassword));
	} else {
		// Every temporary-password match (also a rejected one) becomes one space, like the detector's
		// normalization always did; `kept` records where each remaining piece started in the original.
		const kept: { restStart: number; originalStart: number; length: number }[] = [];
		let rest = "";
		let cursor = 0;
		for (const match of text.matchAll(TEMPORARY)) {
			kept.push({ restStart: rest.length, originalStart: cursor, length: match.index - cursor });
			rest += `${text.slice(cursor, match.index)} `;
			cursor = match.index + match[0].length;
		}
		kept.push({ restStart: rest.length, originalStart: cursor, length: text.length - cursor });
		rest += text.slice(cursor);

		// Values come in ascending order, so one pointer walks the pieces once.
		let at = 0;
		for (const value of matchedValues(rest, PASSWORD, looksLikePassword)) {
			// A value holds no whitespace, so it never reaches into a replaced match.
			while (kept[at + 1] !== undefined && (kept[at + 1]?.restStart ?? 0) <= value.start) at += 1;
			const piece = kept[at];
			if (piece === undefined) continue;
			const start = piece.originalStart + (value.start - piece.restStart);
			spans.push({
				kind: "plaintext-password",
				start,
				end: start + (value.end - value.start),
			});
		}
	}

	add("api-key", matchedValues(text, LABELLED_KEY, looksLikeSecret));
	for (const shape of KEY_SHAPES)
		add(
			"api-key",
			matchedValues(text, shape, () => true),
		);
	add("access-token", matchedValues(text, LABELLED_TOKEN, looksLikeSecret));
	for (const shape of TOKEN_SHAPES)
		add(
			"access-token",
			matchedValues(text, shape, () => true),
		);

	return spans;
}

/**
 * Looks for credential shapes in text and returns the kinds found, never the values. A
 * pure, bounded pattern check: a temporary password is not also reported as a plain password, and
 * ordinary advice such as "パスワードは設定画面から変更できます" is not a finding.
 */
export function detectCredentialShapes(text: string): readonly CredentialKind[] {
	const found = new Set(findCredentialSpans(text).map((span) => span.kind));
	return CREDENTIAL_KINDS.filter((kind) => found.has(kind));
}

/** What replaces a credential value. It starts with "[", which no value pattern accepts. */
export const REDACTION_MARKER = "[REDACTED]";

// A replacement can only remove matches, never add one (the marker is not a value), so a second
// pass is needed only when removing one value uncovers another that a normalization had hidden.
const MAX_REDACTION_PASSES = 8;

/**
 * Replaces each credential value the detector finds with `REDACTION_MARKER` and keeps everything
 * else. The result is what `detectCredentialShapes` reports no credential in.
 *
 * `label` stands for words outside the text that the detector reads as the label of the value: a
 * JSON property name, so that the value of a property named "password" is judged as if the words
 * "password:" stood in front of it.
 * The label is never changed and a finding inside it is ignored.
 */
export function redactCredentialShapes(text: string, label?: string): string {
	const prefix = label === undefined ? "" : `${label}: `;
	let current = text;
	for (let pass = 0; pass < MAX_REDACTION_PASSES; pass += 1) {
		const spans = findCredentialSpans(prefix + current)
			.filter((span) => span.start >= prefix.length)
			.sort((a, b) => a.start - b.start);
		if (spans.length === 0) return current;

		let next = "";
		let cursor = 0;
		for (const span of spans) {
			const start = span.start - prefix.length;
			const end = span.end - prefix.length;
			if (end <= cursor) continue;
			next += current.slice(cursor, Math.max(start, cursor)) + REDACTION_MARKER;
			cursor = end;
		}
		current = next + current.slice(cursor);
	}
	// Failing closed: a text that still shows a credential after every pass is not recorded as it is.
	return REDACTION_MARKER;
}
