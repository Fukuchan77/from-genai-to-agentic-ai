import type { ProviderMetadata, UIMessageChunk } from "ai";
import type { z } from "zod";
import { PlatformError } from "../errors";

/**
 * What a removal took out of a text. The vocabulary is closed so callers can log and branch on it
 * without ever handling the removed content itself.
 */
export const REMOVED_KINDS = [
	"script",
	"html-tag",
	"javascript-link",
	"data-link",
	"vbscript-link",
] as const;

export type RemovedKind = (typeof REMOVED_KINDS)[number];

export interface SanitizeResult<T> {
	readonly value: T;
	/** Distinct kinds that were removed, in `REMOVED_KINDS` order. Empty when nothing changed. */
	readonly removed: readonly RemovedKind[];
}

/**
 * One removal rule. `apply` returns the text with every match removed (or, for a sign that only
 * looks like the start of a tag, followed by an added space) and calls `report` once per
 * change. A rule must run in time linear in the text length, because the text is model output.
 */
export interface SanitizeRule {
	readonly id: string;
	readonly kinds: readonly RemovedKind[];
	readonly apply: (text: string, report: (kind: RemovedKind) => void) => string;
}

/**
 * The model output of a run is not trusted, and the value is shaped by the schema, not by us.
 * `issues` name schema paths and constraints only, never the value that broke them.
 */
export class SanitizeValidationError extends PlatformError {
	readonly issues: readonly string[];

	constructor(issues: readonly string[]) {
		super("output-invalid", "モデルの出力が期待した形式になりませんでした。", { issues });
		this.issues = issues;
	}
}

// ---------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------

/** A range to take out of a text. A range with a `replacement` must not overlap any other. */
type Cut = readonly [start: number, end: number, replacement?: string];

/** Removes the (possibly unordered) ranges from `text`; overlapping ranges are merged. */
function applyCuts(text: string, cuts: readonly Cut[]): string {
	if (cuts.length === 0) return text;
	const ordered = [...cuts].sort((a, b) => a[0] - b[0]);
	let out = "";
	let position = 0;
	for (const [start, end, replacement = ""] of ordered) {
		if (start > position) out += text.slice(position, start);
		out += replacement;
		if (end > position) position = end;
	}
	return out + text.slice(position);
}

function isAsciiLetter(char: string | undefined): boolean {
	if (char === undefined) return false;
	const code = char.charCodeAt(0);
	return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isHtmlSpace(char: string | undefined): boolean {
	return char === " " || char === "\t" || char === "\n" || char === "\f" || char === "\r";
}

/** Space, tab, line feed and carriage return: what Markdown allows around a link destination. */
function isBlank(char: string | undefined): boolean {
	return char === " " || char === "\t" || char === "\n" || char === "\r";
}

/**
 * Skips blanks and line breaks. A `>` that opens a continuation line (only blanks and `>` since the
 * last line break) is a blockquote marker and is skipped too, so a link destination that continues
 * on the next quoted line is still read.
 */
function skipBlank(text: string, from: number): number {
	let position = from;
	let lineStart = false;
	while (position < text.length) {
		const char = text[position];
		if (char === "\n" || char === "\r") lineStart = true;
		else if (!(char === ">" && lineStart) && !isBlank(char)) break;
		position++;
	}
	return position;
}

// ---------------------------------------------------------------------------------------------
// HTML: script elements, tags, comments
// ---------------------------------------------------------------------------------------------

/** Elements a browser gives meaning to; see `removeHtmlTags` for how a tag name is judged. */
const KNOWN_ELEMENTS: ReadonlySet<string> = new Set(
	(
		"a abbr acronym address animate animatemotion animatetransform applet area article aside audio b base basefont bdi bdo bgsound big " +
		"blink blockquote body br button canvas caption center cite code col colgroup command data " +
		"datalist dd del details dfn dialog dir div dl dt em embed fencedframe fieldset figcaption " +
		"figure font footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html i " +
		"iframe image img input ins isindex kbd keygen label legend li link listing main map mark " +
		"marquee math menu menuitem meta meter nav nobr noembed noframes noscript object ol " +
		"optgroup option output p param picture plaintext portal pre progress q rb rp rt rtc ruby " +
		"s samp script search section select selectedcontent slot small source span strike strong " +
		"style sub summary sup svg table tbody td template textarea tfoot th thead time title tr " +
		"track tt u ul var video wbr xmp"
	).split(" "),
);

/**
 * Elements whose opening tag changes how the rest of the text is parsed or whose content runs, so
 * even a bare, capitalized `<Script>` or `<Style>` is removed.
 */
const ALWAYS_REMOVED_ELEMENTS: ReadonlySet<string> = new Set([
	"script",
	"style",
	"iframe",
	"plaintext",
	"xmp",
	"listing",
	"noembed",
	"noframes",
	"noscript",
	"svg",
	"math",
]);

/** A tag name is read at most this far; no known element is longer than 15 characters. */
const MAX_TAG_NAME = 64;
const SAFE_AUTOLINK = /^<[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*>$/;
/**
 * `onclick=`, `onfocus=` and the like, preceded by whitespace, a slash or a quote. Only tags of
 * unknown names are judged by these; every known element is removed whatever its attributes.
 * `SPACED_HANDLER` is the form with whitespace or a line break before `=` (`onfocus =alert(1)`).
 * It is the one that also matches `once = 3` in code, so it counts only inside a tag whose name
 * is a plausible element name (`VALID_TAG_NAME`): `i<n; once = 3` is not read as a tag.
 */
const STRICT_HANDLER = /[\s/"'`]on[a-z]+=/gi;
const SPACED_HANDLER = /[\s/"'`]on[a-z]+\s+=/gi;
const VALID_TAG_NAME = /^[A-Za-z][A-Za-z0-9:._-]*$/;
/**
 * Something written as an attribute with a value: a name after whitespace, a slash or a quote,
 * then `=`. It is what tells a tag that was cut off from a less-than sign in a sentence. A
 * comparison (`c == 1`) is not one.
 */
const ATTRIBUTE_WITH_VALUE = /(?<=[\t\n\f\r /"'`])[A-Za-z_:@#][A-Za-z0-9_.:-]*[\t\n\f\r ]*=(?!=)/g;
/** What a tag holds when its attributes have no values: ASCII names, whitespace and slashes. */
const BARE_ATTRIBUTE_CHAR = /[\t\n\f\r /A-Za-z0-9_.:-]/;
/** Prose and code after a blank line are not read as part of a tag with attributes before it. */
const BLANK_LINE = /\r?\n[\t\f\r ]*\n/g;
/**
 * A `<` that starts no tag: HTML and Markdown read `<` before a space as text. The views show text as
 * it is, so a character reference would reach the learner as `&lt;`, and code would not run.
 */
const PLAIN_LESS_THAN = "< ";

/**
 * Where the attributes that `pattern` finds start and end, found in one pass and read through a
 * cursor: tags are visited in increasing order, so a lookup never rescans text, however many
 * candidate tags share one far closing bracket.
 */
class AttributeIndex {
	private readonly starts: number[] = [];
	private readonly ends: number[] = [];
	private cursor = 0;

	constructor(pattern: RegExp, text: string) {
		for (const match of text.matchAll(pattern)) {
			this.starts.push(match.index);
			this.ends.push(match.index + match[0].length);
		}
	}

	get empty(): boolean {
		return this.starts.length === 0;
	}

	/** Whether a match starts after `open` and its `=` lies before `limit`. */
	within(open: number, limit: number): boolean {
		while (this.starts[this.cursor] !== undefined && (this.starts[this.cursor] as number) <= open) {
			this.cursor++;
		}
		const end = this.ends[this.cursor];
		return end !== undefined && end <= limit;
	}
}

/**
 * For each position, where a tag whose attributes start there ends: the index of its `>`, or -1.
 * A `>` inside a quoted attribute value does not end the tag. Computed once from the end of the
 * text backwards, so many candidate tags before one far bracket cost no rescans.
 */
function attributeEnds(text: string): Int32Array {
	const ends = new Int32Array(text.length + 1).fill(-1);
	// Where the tag ends when the parser reaches the next position in each of its states.
	let beforeName = -1;
	let inName = -1;
	let afterName = -1;
	let beforeValue = -1;
	let unquoted = -1;
	let doubleQuoted = -1;
	let singleQuoted = -1;
	for (let index = text.length - 1; index >= 0; index--) {
		const char = text[index];
		if (char === ">") {
			beforeName = index;
			inName = index;
			afterName = index;
			beforeValue = index;
			unquoted = index;
		} else if (isHtmlSpace(char)) {
			inName = afterName;
			unquoted = beforeName;
		} else if (char === "/") {
			inName = beforeName;
			afterName = beforeName;
			beforeValue = unquoted;
		} else if (char === "=") {
			// Where a name is expected, an equals sign is the first character of that name.
			beforeName = inName;
			inName = beforeValue;
			afterName = beforeValue;
			beforeValue = unquoted;
		} else {
			if (char === '"') {
				beforeValue = doubleQuoted;
				doubleQuoted = beforeName;
			} else if (char === "'") {
				beforeValue = singleQuoted;
				singleQuoted = beforeName;
			} else {
				beforeValue = unquoted;
			}
			beforeName = inName;
			afterName = inName;
		}
		ends[index] = beforeName;
	}
	return ends;
}

/** Where the name of the tag that starts at `nameStart` ends. */
function tagNameEnd(text: string, nameStart: number): number {
	// `<` ends a name too (a browser would not): `<a<a` then reads as the known tag `<a`.
	const nameLimit = Math.min(text.length, nameStart + MAX_TAG_NAME);
	let nameEnd = nameStart;
	while (
		nameEnd < nameLimit &&
		!isHtmlSpace(text[nameEnd]) &&
		!"/><".includes(text[nameEnd] ?? "")
	) {
		nameEnd++;
	}
	return nameEnd;
}

/**
 * Finds the first character from a position on that a list of attributes without values cannot
 * hold. Positions are asked for in increasing order, so each stretch of text is read once.
 */
class BareAttributeScan {
	private stop = -1;
	private readonly text: string;

	constructor(text: string) {
		this.text = text;
	}

	/** Whether nothing but such attributes lies between `from` and `to`. */
	covers(from: number, to: number): boolean {
		if (this.stop < from) {
			this.stop = from;
			while (BARE_ATTRIBUTE_CHAR.test(this.text[this.stop] ?? "")) this.stop++;
		}
		return this.stop >= to;
	}
}

/**
 * Whether an opening tag with this name is a tag whether or not it has an event handler: a known
 * element, unless it is a bare type-like name (`<Map<K, V>>`, `<A>`) that does not change how the
 * rest is parsed. Such a tag ends at the first `>`.
 */
function isCertainElement(rawName: string, terminator: string | undefined): boolean {
	const name = rawName.toLowerCase();
	const bareTypeName =
		!ALWAYS_REMOVED_ELEMENTS.has(name) &&
		(terminator === ">" || terminator === "<") &&
		/^[A-Z]/.test(rawName) &&
		(rawName.length === 1 || /[a-z]/.test(rawName));
	return ALWAYS_REMOVED_ELEMENTS.has(name) || (KNOWN_ELEMENTS.has(name) && !bareTypeName);
}

const SCRIPT_OPEN = /<script(?=[\t\n\f\r />]|$)/gi;
const SCRIPT_CLOSE = /<\/script(?=[\t\n\f\r />]|$)/gi;
/** A closing script tag with something after its name: at the end of the text it may still grow. */
const SEEN_SCRIPT_CLOSE = /<\/script(?=[\t\n\f\r />])/gi;

/** Removes `<script …>…</script>` together with its content. */
function removeScriptElements(text: string, report: (kind: RemovedKind) => void): string {
	const cuts: Cut[] = [];
	SCRIPT_OPEN.lastIndex = 0;
	let cachedGt = 0;
	for (let open = SCRIPT_OPEN.exec(text); open !== null; open = SCRIPT_OPEN.exec(text)) {
		if (cachedGt !== -1 && cachedGt <= open.index) cachedGt = text.indexOf(">", open.index);
		if (cachedGt === -1) break;
		SCRIPT_CLOSE.lastIndex = cachedGt + 1;
		const close = SCRIPT_CLOSE.exec(text);
		// No closing tag after this opening one means none after any later one either.
		if (close === null) break;
		const closeGt = text.indexOf(">", close.index);
		const end = closeGt === -1 ? text.length : closeGt + 1;
		cuts.push([open.index, end]);
		report("script");
		SCRIPT_OPEN.lastIndex = end;
	}
	SCRIPT_OPEN.lastIndex = 0;
	SCRIPT_CLOSE.lastIndex = 0;
	return applyCuts(text, cuts);
}

/**
 * Removes tags, comments, doctypes and processing instructions; keeps the text between them.
 *
 * What counts as a tag is a deliberate trade between safety and keeping code readable:
 * - declarations (`<!…>`, `<?…>`) and closing tags of unknown names (`</name>`) always go;
 * - an opening tag of a known HTML element goes, with or without attributes, unless it is a bare
 *   type-like name (`<Map<K, V>>`, `<A>`, `Array<Object>`): capitalized, nothing but `>` or `<`
 *   after the name, and not an element that changes how the rest of the text is parsed;
 * - a known element name is also how a comparison reads (`n<p`, `a<b and more`). Unless the
 *   element changes how the rest is parsed, its tag goes only when it has an attribute with a
 *   value before the next blank line, or is closed by a `>` with nothing but bare attribute names
 *   before it (for a closing tag, closed at all). With an attribute it goes up to that blank line
 *   at most, so later paragraphs stay. Otherwise only a space is added after the `<`: the text
 *   stays, and without a `<` there is no tag left, whatever follows;
 * - a tag of any other name goes only when it carries an event-handler attribute, wherever in the
 *   tag it sits, also behind a quoted value that holds a `>`; with whitespace before `=` the name
 *   must also look like an element name.
 * So `Array<string>`, `Promise<Map<K, V>>` and `<T extends X = Y>` survive, while `<b>`, `<img …>`
 * and `<x-widget onfocus=1>` do not. The price: `a<b>c` loses `<b>`, so does JSX, and `a<b and c>d`
 * reads as a `<b>` with two attributes.
 */
function removeHtmlTags(text: string, report: (kind: RemovedKind) => void): string {
	const cuts: Cut[] = [];
	// `>` is looked up through a cursor so a run of candidates that are kept scans each stretch of
	// text once: a cached position is still the nearest one while it lies ahead.
	let gt = 0;
	let strictHandlers: AttributeIndex | undefined;
	let spacedHandlers: AttributeIndex | undefined;
	let attributes: AttributeIndex | undefined;
	const bare = new BareAttributeScan(text);
	let blankLine = -1;
	let tagEnds: Int32Array | undefined;
	let open = text.indexOf("<");
	while (open !== -1) {
		const after = text[open + 1];
		const declaration = after === "!" || after === "?";
		const closing = after === "/";
		const nameStart = closing ? open + 2 : open + 1;
		if (!declaration && !isAsciiLetter(text[nameStart])) {
			open = text.indexOf("<", open + 1);
			continue;
		}
		let rawName = "";
		let nameEnd = nameStart;
		if (!declaration) {
			nameEnd = tagNameEnd(text, nameStart);
			rawName = text.slice(nameStart, nameEnd);
		}
		const name = rawName.toLowerCase();
		const kind: RemovedKind = name === "script" ? "script" : "html-tag";
		const certain = declaration || closing || isCertainElement(rawName, text[nameEnd]);

		if (gt !== -1 && gt <= open) gt = text.indexOf(">", open + 1);
		let close = gt;
		let remove = certain;
		let limitEnd = text.length;
		if (certain && KNOWN_ELEMENTS.has(name) && !ALWAYS_REMOVED_ELEMENTS.has(name)) {
			attributes ??= new AttributeIndex(ATTRIBUTE_WITH_VALUE, text);
			if (blankLine <= open) {
				BLANK_LINE.lastIndex = open;
				blankLine = BLANK_LINE.exec(text)?.index ?? text.length;
			}
			const hasAttribute = attributes.within(
				open,
				close === -1 ? blankLine : Math.min(close, blankLine),
			);
			if (hasAttribute) limitEnd = blankLine;
			const isTag = hasAttribute || (close !== -1 && (closing || bare.covers(nameEnd, close)));
			if (!isTag) {
				cuts.push([open, open + 1, PLAIN_LESS_THAN]);
				report(kind);
				open = text.indexOf("<", open + 1);
				continue;
			}
		}
		if (!remove) {
			strictHandlers ??= new AttributeIndex(STRICT_HANDLER, text);
			spacedHandlers ??= new AttributeIndex(SPACED_HANDLER, text);
			if (!strictHandlers.empty || !spacedHandlers.empty) {
				const plausibleName = VALID_TAG_NAME.test(rawName);
				// Only a plausible tag is read past its first bracket: in code such as
				// `i<n; s += ">"` the quotes belong to the code, and what follows must stay.
				if (plausibleName) {
					tagEnds ??= attributeEnds(text);
					close = tagEnds[nameEnd] as number;
				}
				const limit = close === -1 ? text.length : close;
				remove =
					strictHandlers.within(open, limit) ||
					(plausibleName && spacedHandlers.within(open, limit));
			}
			if (remove && gt !== -1 && SAFE_AUTOLINK.test(text.slice(open, gt + 1))) remove = false;
		}
		if (remove) {
			const end = Math.min(close === -1 ? text.length : close + 1, limitEnd);
			cuts.push([open, end]);
			report(kind);
			if (end === text.length) break; // never closed: a browser drops it, but later text could close it
			open = text.indexOf("<", end);
		} else {
			open = text.indexOf("<", open + 1);
		}
	}
	return applyCuts(text, cuts);
}

// ---------------------------------------------------------------------------------------------
// Links: scheme detection
// ---------------------------------------------------------------------------------------------

const EXECUTABLE_SCHEMES: ReadonlyMap<string, RemovedKind> = new Map([
	["javascript", "javascript-link"],
	["vbscript", "vbscript-link"],
	["data", "data-link"],
]);

const MAX_SCHEME_LENGTH = 10; // "javascript"
/** A destination is read at most this far before its scheme is decided; see `schemeKindAt`. */
const MAX_PROBE = 4096;
/** Digits of a numeric character reference that are read before the reference counts as padding. */
const MAX_REFERENCE_DIGITS = 16;

const NAMED_REFERENCES: Readonly<Record<string, string>> = {
	Tab: "\t",
	NewLine: "\n",
	colon: ":",
};

/** Characters a URL consumer drops or ignores around and inside a scheme. */
function isIgnorable(code: number): boolean {
	return (
		code <= 0x20 ||
		(code >= 0x7f && code <= 0x9f) ||
		code === 0xad ||
		(code >= 0x200b && code <= 0x200f) ||
		(code >= 0x2028 && code <= 0x202e) ||
		(code >= 0x2060 && code <= 0x2064) ||
		code === 0xfeff
	);
}

type Reference = { readonly value: string; readonly next: number } | "overflow" | undefined;

/** Reads an HTML character reference at `position` (which holds `&`). */
function readReference(text: string, position: number): Reference {
	if (text[position + 1] === "#") {
		const hex = text[position + 2] === "x" || text[position + 2] === "X";
		let cursor = position + (hex ? 3 : 2);
		const digitsStart = cursor;
		const isDigit = (char: string | undefined): boolean =>
			char !== undefined && (hex ? /^[0-9a-fA-F]$/ : /^[0-9]$/).test(char);
		while (isDigit(text[cursor])) {
			cursor++;
			if (cursor - digitsStart > MAX_REFERENCE_DIGITS) return "overflow";
		}
		if (cursor === digitsStart) return undefined;
		const code = Number.parseInt(text.slice(digitsStart, cursor), hex ? 16 : 10);
		const next = text[cursor] === ";" ? cursor + 1 : cursor;
		const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
		return { value: valid ? String.fromCodePoint(code) : "�", next };
	}
	const named = /^&([A-Za-z]{3,7});/.exec(text.slice(position, position + 10));
	const decoded = named?.[1] === undefined ? undefined : NAMED_REFERENCES[named[1]];
	if (named === null || decoded === undefined) return undefined;
	return { value: decoded, next: position + named[0].length };
}

/**
 * Decides whether the link destination starting at `start` names an executable scheme. The
 * destination is read the way a Markdown renderer and then a browser read it: character
 * references and backslash escapes are decoded, invisible and control characters are ignored,
 * compatibility forms are folded (`ｊａｖａ…：`), and the comparison ignores case. A destination
 * padded with so many ignorable characters that the scheme cannot be read within `MAX_PROBE`
 * characters is treated as executable: no honest link looks like that.
 */
function schemeKindAt(text: string, start: number): RemovedKind | undefined {
	return scanScheme(text, start).kind;
}

/** The longest character reference: `&#x`, 16 digits and `;`. */
const MAX_REFERENCE_LENGTH = 24;

interface SchemeScan {
	readonly kind: RemovedKind | undefined;
	/**
	 * False when the text ends before the scheme is settled: more characters could still spell an
	 * executable one (`java`, a half character reference, an escape cut off, half a surrogate pair).
	 */
	readonly decided: boolean;
}

const UNDECIDED: SchemeScan = { kind: undefined, decided: false };

/** `schemeKindAt`, and whether the text read so far settles the answer. */
function scanScheme(text: string, start: number): SchemeScan {
	const limit = start + MAX_PROBE;
	let position = start;
	let scheme = "";
	let angle = false;
	while (position < text.length) {
		if (position >= limit) return { kind: "javascript-link", decided: true };
		let decoded: string;
		const char = text[position] as string;
		if (char === "\\" && position + 1 >= text.length) return UNDECIDED;
		if (
			char === "&" &&
			text.length - position < MAX_REFERENCE_LENGTH &&
			!text.includes(";", position)
		) {
			return UNDECIDED;
		}
		if (char === "\\" && /^[!-/:-@[-`{-~]$/.test(text[position + 1] ?? "")) {
			decoded = text[position + 1] as string;
			position += 2;
		} else if (char === "&") {
			const reference = readReference(text, position);
			if (reference === "overflow") return { kind: "javascript-link", decided: true };
			decoded = reference === undefined ? "&" : reference.value;
			position = reference === undefined ? position + 1 : reference.next;
		} else {
			const code = text.charCodeAt(position);
			if (code >= 0xd800 && code <= 0xdbff && position + 1 >= text.length) return UNDECIDED;
			decoded = String.fromCodePoint(text.codePointAt(position) as number);
			position += decoded.length;
		}
		for (const folded of decoded.normalize("NFKC")) {
			if (isIgnorable(folded.codePointAt(0) as number)) continue;
			if (folded === "<" && scheme === "" && !angle) {
				angle = true;
				continue;
			}
			if (folded === ":") {
				return { kind: EXECUTABLE_SCHEMES.get(scheme.toLowerCase()), decided: true };
			}
			if (!isAsciiLetter(folded)) return { kind: undefined, decided: true };
			scheme += folded;
			if (scheme.length > MAX_SCHEME_LENGTH) return { kind: undefined, decided: true };
		}
	}
	return UNDECIDED;
}

/** End of the destination token that starts at `start` (after any blanks): `<…>` or raw. */
function destinationEnd(text: string, start: number): number {
	const first = skipBlank(text, start);
	if (text[first] === "<") {
		for (let cursor = first + 1; cursor < text.length; cursor++) {
			const char = text[cursor];
			if (char === ">") return cursor + 1;
			if (char === "\n" || char === "\r" || char === "<") break;
		}
	}
	let depth = 0;
	let cursor = first;
	while (cursor < text.length) {
		const char = text[cursor];
		if (isBlank(char)) break;
		if (char === "\\") {
			cursor += 2;
			continue;
		}
		if (char === "(") depth++;
		else if (char === ")") {
			if (depth === 0) break;
			depth--;
		}
		cursor++;
	}
	return Math.min(cursor, text.length);
}

/**
 * Finds the closing character of link titles. Links are visited in increasing order, so the last
 * result for a character (a position, or that there is none left) also answers every later search
 * up to it; titles that share one far closing character, or never close, cost no rescans.
 */
class TitleCloser {
	private readonly found = new Map<string, number>();
	private readonly text: string;

	constructor(text: string) {
		this.text = text;
	}

	/** The first unescaped `closer` at or after `from`, or `text.length`. */
	after(closer: string, from: number): number {
		const known = this.found.get(closer);
		if (known !== undefined && known >= from) return known;
		let scan = from;
		while (scan < this.text.length && this.text[scan] !== closer) {
			scan += this.text[scan] === "\\" ? 2 : 1;
		}
		const position = Math.min(scan, this.text.length);
		this.found.set(closer, position);
		return position;
	}
}

/**
 * Where an inline link's `(destination "title")` part ends, whether its closing parenthesis was
 * found, and whether that end is final: more text after the part cannot move it. Without a closing
 * parenthesis the part ends with the destination.
 */
function inlineLinkExtent(
	text: string,
	destinationStart: number,
	titles: TitleCloser,
): { readonly end: number; readonly closed: boolean; readonly final: boolean } {
	const destination = destinationEnd(text, destinationStart);
	let cursor = skipBlank(text, destination);
	let reachedEnd = cursor >= text.length;
	const opener = text[cursor];
	if (opener === '"' || opener === "'" || opener === "(") {
		const scan = titles.after(opener === "(" ? ")" : opener, cursor + 1);
		if (scan < text.length) {
			cursor = skipBlank(text, scan + 1);
			reachedEnd = cursor >= text.length;
		} else {
			cursor = destination;
			reachedEnd = true;
		}
	}
	const closed = text[cursor] === ")";
	return { end: closed ? cursor + 1 : destination, closed, final: closed || !reachedEnd };
}

/** End of an inline link's `(destination "title")` part, closing parenthesis included if present. */
function inlineLinkEnd(text: string, destinationStart: number, titles: TitleCloser): number {
	return inlineLinkExtent(text, destinationStart, titles).end;
}

// ---------------------------------------------------------------------------------------------
// Links: rules
// ---------------------------------------------------------------------------------------------

/** What ends an autolink in Markdown: ASCII blanks only, so other Unicode spaces hide nothing. */
const AUTOLINK_END = /[<> \t\n\f\r]/;

/** `<scheme:…>` with an executable scheme; safe autolinks are kept (and spared by the tag rule). */
function removeExecutableAutolinks(text: string, report: (kind: RemovedKind) => void): string {
	const cuts: Cut[] = [];
	let open = text.indexOf("<");
	while (open !== -1) {
		// The search for the end has no length limit, or padding would hide the link. It stops at the
		// next `<`, so no stretch of text is read twice.
		let close = open + 1;
		while (close < text.length && !AUTOLINK_END.test(text[close] as string)) close++;
		if (text[close] === ">") {
			const kind = schemeKindAt(text.slice(open + 1, close), 0);
			if (kind !== undefined) {
				cuts.push([open, close + 1]);
				report(kind);
			}
		}
		open = text.indexOf("<", close);
	}
	return applyCuts(text, cuts);
}

/**
 * `[label](destination)` and `![alt](destination)` with an executable destination. The link is
 * replaced by its label. Brackets are matched with one stack in a single pass, so nested labels
 * work and no input makes the scan quadratic.
 */
function removeExecutableInlineLinks(text: string, report: (kind: RemovedKind) => void): string {
	const cuts: Cut[] = [];
	const openers: number[] = [];
	const titles = new TitleCloser(text);
	let cursor = 0;
	while (cursor < text.length) {
		const char = text[cursor];
		if (char === "\\") {
			cursor += 2;
			continue;
		}
		if (char === "[") {
			openers.push(cursor);
		} else if (char === "]") {
			const opener = openers.pop();
			if (text[cursor + 1] === "(") {
				const kind = schemeKindAt(text, skipBlank(text, cursor + 2));
				if (kind !== undefined) {
					const end = inlineLinkEnd(text, cursor + 2, titles);
					cuts.push([cursor, end]);
					if (opener !== undefined) {
						cuts.push([text[opener - 1] === "!" ? opener - 1 : opener, opener + 1]);
					}
					report(kind);
					cursor = end;
					continue;
				}
			}
		}
		cursor++;
	}
	return applyCuts(text, cuts);
}

/**
 * `[label]: destination` definitions that make `[text][label]` an executable link. Block
 * containers (`>`, list markers) may precede the definition, however many, and the destination
 * may sit on the next line behind the same markers. The label may span lines but not a blank line,
 * and holds no unescaped bracket, so a failed attempt ends at the next `[` and the scan stays
 * linear. The whole definition is removed, so the reference no longer resolves and renders as
 * plain text. A byte order mark and the label of a footnote (`[^1]: [a]: …`) count as containers.
 */
const CONTAINERS = "[ \\t>*+\\-.)0-9\\uFEFF]*";
const FOOTNOTE_LABEL = "\\[\\^(?:\\\\\\S|[^[\\]\\\\\\s])+\\]:";
const LABEL_TEXT = "(?:\\\\[^\\n]|[^[\\]\\\\\\n]|\\\\?\\n(?![ \\t>\\r]*\\n))*";
const REFERENCE_DEFINITION = new RegExp(
	`^${CONTAINERS}(?:${FOOTNOTE_LABEL}${CONTAINERS})*\\[${LABEL_TEXT}\\]:[ \\t]*(?:(?:\\r\\n?|\\n)[ \\t>]*)?`,
	"gm",
);
/** The end of a line: a line feed, or a carriage return that is not part of a CRLF pair. */
const LINE_END = /\n|\r(?!\n)/g;

function removeExecutableReferenceDefinitions(
	text: string,
	report: (kind: RemovedKind) => void,
): string {
	const cuts: Cut[] = [];
	REFERENCE_DEFINITION.lastIndex = 0;
	for (
		let match = REFERENCE_DEFINITION.exec(text);
		match !== null;
		match = REFERENCE_DEFINITION.exec(text)
	) {
		const start = match.index + match[0].length;
		const kind = schemeKindAt(text, start);
		if (kind === undefined) {
			// The match may have eaten the next line's markers: look for a definition from the next
			// character on, or `> [a]:\n> [b]: javascript:x` would hide the second one.
			REFERENCE_DEFINITION.lastIndex = match.index + 1;
			continue;
		}
		LINE_END.lastIndex = destinationEnd(text, start);
		const end = LINE_END.exec(text)?.index ?? text.length;
		cuts.push([match.index, end]);
		report(kind);
		REFERENCE_DEFINITION.lastIndex = Math.max(end, match.index + 1);
	}
	REFERENCE_DEFINITION.lastIndex = 0;
	return applyCuts(text, cuts);
}

// ---------------------------------------------------------------------------------------------
// The rule table and the text API
// ---------------------------------------------------------------------------------------------

/**
 * Every removal rule, in the order one pass applies them: elements and tags first, because
 * removing them can join the text around them into a link, then the links. Definitions and inline
 * links come before autolinks so that `[x](<javascript:…>)` is removed as a link, not left as `[x]()`.
 */
export const SANITIZE_RULES: readonly SanitizeRule[] = [
	{ id: "script-element", kinds: ["script"], apply: removeScriptElements },
	{ id: "html-tag", kinds: ["script", "html-tag"], apply: removeHtmlTags },
	{
		id: "executable-reference-definition",
		kinds: ["javascript-link", "data-link", "vbscript-link"],
		apply: removeExecutableReferenceDefinitions,
	},
	{
		id: "executable-inline-link",
		kinds: ["javascript-link", "data-link", "vbscript-link"],
		apply: removeExecutableInlineLinks,
	},
	{
		id: "executable-autolink",
		kinds: ["javascript-link", "data-link", "vbscript-link"],
		apply: removeExecutableAutolinks,
	},
];

/**
 * Passes made before the text is given up on. Removing a construct can assemble another one
 * (`<scr<script>ipt>`), so passes repeat until one changes nothing; each level of such nesting
 * costs one pass. Text still changing after this many passes is nested on purpose, and its value
 * is dropped rather than returned half-cleaned.
 */
const MAX_PASSES = 12;

function orderedKinds(found: ReadonlySet<RemovedKind>): readonly RemovedKind[] {
	return REMOVED_KINDS.filter((kind) => found.has(kind));
}

/**
 * Removes scripts, HTML tags and executable links (`javascript:`, `data:`, `vbscript:`) from model
 * text. Ordinary Markdown links (`https:`, relative, anchors, `mailto:`) stay, and a `<` that only
 * looks like the start of a tag gets a space after it (`n<p` becomes `n< p`). The result is a
 * fixed point: sanitizing it again changes nothing and removes nothing.
 */
export function sanitizeText(text: string): SanitizeResult<string> {
	const found = new Set<RemovedKind>();
	const report = (kind: RemovedKind): void => {
		found.add(kind);
	};
	let current = text;
	for (let pass = 0; pass < MAX_PASSES; pass++) {
		let next = current;
		for (const rule of SANITIZE_RULES) next = rule.apply(next, report);
		if (next === current) return { value: current, removed: orderedKinds(found) };
		current = next;
	}
	return { value: "", removed: orderedKinds(found) };
}

/**
 * Detects what `sanitizeText` would remove and reports only the kinds; the text is left alone.
 * Used to check text a tool is about to send out.
 */
export function inspectText(text: string): readonly RemovedKind[] {
	return sanitizeText(text).removed;
}

// ---------------------------------------------------------------------------------------------
// UI message stream
// ---------------------------------------------------------------------------------------------

/**
 * Text is sent when a line break arrives, when this many characters have come in since the last
 * time, and when its part ends. It is also the most a part ever holds back: see `neutralize`.
 */
const STREAM_LIMIT = 512;

/** What follows a line start in Markdown before a definition: blockquote, list and number marks. */
const CONTAINER_CHAR = /[ \t>*+\-.)0-9\uFEFF]/;
const PLAIN_CHAR = /[^ \t>*+\-.)0-9\uFEFF\n\r\u2028\u2029]/;
const LINE_BREAK = /[\n\r\u2028\u2029]/;
const LINE_BREAK_CHARS = new Set(["\n", "\r", "\u2028", "\u2029"]);
const FOOTNOTE_LABEL_AT = /\[\^(?:\\\S|[^[\]\\\s])+\]:/y;

/**
 * Where, in `text`, the earliest construct starts whose fate the next characters can still change:
 * a tag whose `>` has not come, a `]` or `](` whose destination is not read to its scheme, a
 * definition whose destination is missing or unfinished, an unclosed `[` that opens a line, half a
 * surrogate pair. Everything before that index can be sent: no continuation can turn it, or the
 * text around it, into something the rules above would remove. Returns `text.length` when nothing
 * is open. The text is read as it stands (it may still hold constructs the rules would remove) and
 * in one pass per kind of construct.
 */
function unresolvedStart(text: string): number {
	let hold = text.length;
	const last = text.charCodeAt(text.length - 1);
	if (last >= 0xd800 && last <= 0xdbff) hold = text.length - 1;
	hold = Math.min(hold, unresolvedTag(text, hold));
	hold = Math.min(hold, unresolvedLink(text));
	return Math.min(hold, unresolvedDefinition(text));
}

/**
 * The first `<` that may start a tag but whose end is not in the text yet. A tag the rules judge by
 * its name ends at the first `>`; any other tag ends at the first `>` outside quotes, because the
 * handler that makes it removable can sit behind a quoted `>`. A known name with no `>` yet is
 * held even while it reads as a comparison: an attribute can still arrive.
 */
function unresolvedTag(text: string, limit: number): number {
	const lastGt = text.lastIndexOf(">");
	let tagEnds: Int32Array | undefined;
	// Where the first closing script tag after the last opening one that asked is.
	let closerAt = -1;
	for (
		let open = text.indexOf("<");
		open !== -1 && open < limit;
		open = text.indexOf("<", open + 1)
	) {
		const after = text[open + 1];
		if (after === undefined) return open;
		const declaration = after === "!" || after === "?";
		const nameStart = after === "/" ? open + 2 : open + 1;
		let nameEnd = nameStart;
		let rawName = "";
		if (!declaration) {
			const first = text[nameStart];
			if (first === undefined) return open;
			if (!isAsciiLetter(first)) continue;
			nameEnd = tagNameEnd(text, nameStart);
			// The name may go on in the next characters.
			if (nameEnd === text.length) return open;
			rawName = text.slice(nameStart, nameEnd);
		}
		const certain = declaration || after === "/" || isCertainElement(rawName, text[nameEnd]);
		let closed: boolean;
		if (certain || !VALID_TAG_NAME.test(rawName)) {
			closed = lastGt > open;
		} else {
			tagEnds ??= attributeEnds(text);
			closed = tagEnds[nameEnd] !== -1;
		}
		if (!closed) return open;
		// A script element goes with its content: until its closing tag is in, the content is open too.
		if (rawName.toLowerCase() === "script" && after !== "/") {
			if (closerAt < open) {
				SEEN_SCRIPT_CLOSE.lastIndex = open;
				closerAt = SEEN_SCRIPT_CLOSE.exec(text)?.index ?? Number.POSITIVE_INFINITY;
			}
			if (!(lastGt > closerAt)) return open;
		}
	}
	return limit;
}

/** `[label](destination)` links: the earliest `[` (or `]`) of one that is not settled yet. */
function unresolvedLink(text: string): number {
	const openers: number[] = [];
	// Whether the line holds nothing but container marks before each opener: a definition can start.
	const startsLine: boolean[] = [];
	const titles = new TitleCloser(text);
	let hold = text.length;
	let containersOnly = true;
	let lineBlank = true;
	// No label spans a blank line, so openers before the last one cannot start a definition.
	let barrier = -1;
	let cursor = 0;
	while (cursor < text.length) {
		const char = text[cursor] as string;
		if (LINE_BREAK_CHARS.has(char)) {
			if (char === "\n" && lineBlank) barrier = cursor;
			containersOnly = true;
			lineBlank = true;
			cursor++;
			continue;
		}
		if (!(char === " " || char === "\t" || char === ">" || char === "\r")) lineBlank = false;
		if (char === "\\") {
			containersOnly = false;
			cursor += LINE_BREAK_CHARS.has(text[cursor + 1] ?? "") ? 1 : 2;
			continue;
		}
		if (char === "[") {
			// A footnote label counts as a container: `[^1]: [a]: …` is a definition behind it.
			if (containersOnly && text[cursor + 1] === "^") {
				FOOTNOTE_LABEL_AT.lastIndex = cursor;
				const footnote = FOOTNOTE_LABEL_AT.exec(text);
				if (footnote !== null) {
					cursor += footnote[0].length;
					continue;
				}
			}
			openers.push(cursor);
			startsLine.push(containersOnly);
			containersOnly = false;
		} else if (char === "]") {
			containersOnly = false;
			const opener = openers.pop();
			startsLine.pop();
			const from = opener === undefined ? cursor : text[opener - 1] === "!" ? opener - 1 : opener;
			const next = text[cursor + 1];
			if (next === undefined) {
				hold = from;
				break;
			}
			if (next === "(") {
				const scan = scanScheme(text, skipBlank(text, cursor + 2));
				if (!scan.decided) {
					hold = from;
					break;
				}
				if (scan.kind !== undefined) {
					const extent = inlineLinkExtent(text, cursor + 2, titles);
					// An executable link is removed up to its `)`; until then, more text can extend it.
					if (!extent.final) {
						hold = from;
						break;
					}
					cursor = extent.end;
					continue;
				}
			}
		} else if (containersOnly && !CONTAINER_CHAR.test(char)) {
			containersOnly = false;
		}
		cursor++;
	}
	for (let index = 0; index < openers.length; index++) {
		const opener = openers[index] as number;
		if (startsLine[index] && opener > barrier) return Math.min(hold, opener);
	}
	return hold;
}

/** The first `[label]:` whose destination is missing, unfinished, or executable and unfinished. */
function unresolvedDefinition(text: string): number {
	let hold = text.length;
	REFERENCE_DEFINITION.lastIndex = 0;
	for (
		let match = REFERENCE_DEFINITION.exec(text);
		match !== null;
		match = REFERENCE_DEFINITION.exec(text)
	) {
		const start = match.index + match[0].length;
		const scan = scanScheme(text, start);
		if (!scan.decided) {
			hold = match.index;
			break;
		}
		if (scan.kind === undefined) {
			REFERENCE_DEFINITION.lastIndex = match.index + 1;
			continue;
		}
		// An executable definition is removed to the end of its line.
		LINE_END.lastIndex = destinationEnd(text, start);
		const lineEnd = LINE_END.exec(text);
		if (lineEnd === null) {
			hold = match.index;
			break;
		}
		REFERENCE_DEFINITION.lastIndex = Math.max(lineEnd.index, match.index + 1);
	}
	REFERENCE_DEFINITION.lastIndex = 0;
	return hold;
}

/**
 * How much of a part is sent. `partial`: what is settled, holding back what could still change.
 * `boundary`: also what is unfinished, neutralized, at a step boundary, where the part may go on.
 * `ending`: the same at the end of the message or when a part is let go; nothing stays buffered.
 * `final`: the part ends, so the rest is sanitized as a whole.
 */
type SettleMode = "partial" | "boundary" | "ending" | "final";

function hasHalfPair(text: string): boolean {
	const last = text.charCodeAt(text.length - 1);
	return last >= 0xd800 && last <= 0xdbff;
}

/** A high surrogate that ends a text can no longer be completed: send U+FFFD, as a decoder would. */
function replaceHalfPair(text: string): string {
	return hasHalfPair(text) ? `${text.slice(0, -1)}\ufffd` : text;
}

const NEUTRAL_ENTITY: Readonly<Record<string, string>> = {
	"<": PLAIN_LESS_THAN,
	"[": "&#91;",
	"]": "&#93;",
};

/**
 * What to send when an unfinished construct has outgrown `STREAM_LIMIT`. Holding more would let a
 * long prefix grow without bound, and sending it as it is would let the rest finish a tag or link
 * that the text sent already contains. Every character a construct needs to start is made plain: a
 * space goes after `<` (tags and autolinks), and `[` (definitions) and `]` (links, including a `](`
 * cut in two) become character references. Nothing in the text sent can then start a construct with
 * the text that follows. The cost is that a very long stretch of code after an unclosed `<` or `[`
 * shows these references.
 */
function neutralize(text: string): string {
	return text.replace(/<(?! )|[[\]]/g, (char) => NEUTRAL_ENTITY[char] as string);
}

const TAG_RULES = SANITIZE_RULES.filter(
	(rule) => rule.id === "script-element" || rule.id === "html-tag",
);

/** Applies the script and tag rules until they change nothing (bounded like `sanitizeText`). */
function stripTags(text: string): string {
	let current = text;
	for (let pass = 0; pass < MAX_PASSES; pass++) {
		let next = current;
		for (const rule of TAG_RULES) next = rule.apply(next, () => undefined);
		if (next === current) return current;
		current = next;
	}
	return current;
}

/**
 * One text or reasoning part being sanitized. `held` is the end of what was settled last time, kept
 * because it may still change; `fresh` is what has come in since.
 */
class PartBuffer {
	held = "";
	fresh = "";
	/** Whether the line the sent text ends on has something other than container marks before it. */
	plainBefore = false;
	metadata: ProviderMetadata | undefined;
	readonly type: "text-delta" | "reasoning-delta";
	readonly id: string;

	constructor(type: "text-delta" | "reasoning-delta", id: string) {
		this.type = type;
		this.id = id;
	}

	/**
	 * The text that is safe to send, given what has come in. A definition at the start of a line is
	 * only one when nothing but container marks precedes it on the line, so a marker that stands
	 * for a plain prefix already sent is put in front of the text read.
	 */
	settle(mode: SettleMode): string {
		const final = mode === "final";
		const input = this.held + this.fresh;
		this.fresh = "";
		const context = this.plainBefore ? "x" : "";
		const clean = (text: string): string => {
			const value = sanitizeText(context + text).value;
			return value.startsWith(context) ? value.slice(context.length) : value;
		};
		const indexIn = (text: string): number =>
			Math.max(0, unresolvedStart(context + text) - context.length);
		let send: string;
		if (final) {
			send = replaceHalfPair(clean(input));
			this.held = "";
		} else {
			// Removing a tag can assemble a link or definition (`[x](java<b>script:`), so tags go first
			// and the unfinished links are looked for in what is left. What a cut-off tag would swallow
			// stays out of that pass. Removal can also leave an unfinished construct behind, so the
			// cleaned text is judged once more.
			const tagHold = indexIn(input);
			const text = stripTags(input.slice(0, tagHold)) + input.slice(tagHold);
			const rawHold = indexIn(text);
			const cleaned = clean(text.slice(0, rawHold));
			const hold = indexIn(cleaned);
			send = cleaned.slice(0, hold);
			this.held = cleaned.slice(hold) + text.slice(rawHold);
			if (mode !== "partial" || this.held.length >= STREAM_LIMIT) {
				// Half a surrogate pair cannot start a construct, and sent alone it would be a malformed
				// delta. It stays buffered only while the part can really continue: at the 512-character
				// limit and at a step boundary, where the next delta may start with the other half. At
				// the end of the message nothing can follow, so it is sent as a replacement character.
				const half = hasHalfPair(this.held) ? 1 : 0;
				send += neutralize(this.held.slice(0, this.held.length - half));
				if (half === 1 && mode === "ending") send += "\ufffd";
				this.held = mode === "ending" ? "" : this.held.slice(this.held.length - half);
			}
		}
		if (send !== "") this.plainBefore = this.endsInPlainLine(send);
		return send;
	}

	private endsInPlainLine(sent: string): boolean {
		let lineStart = 0;
		for (let index = sent.length - 1; index >= 0; index--) {
			if (LINE_BREAK_CHARS.has(sent[index] as string)) {
				lineStart = index + 1;
				break;
			}
		}
		const plain = PLAIN_CHAR.test(sent.slice(lineStart));
		return plain || (lineStart === 0 && this.plainBefore);
	}

	/** Whether the text is due to be settled, given the delta that just arrived. */
	due(delta: string): boolean {
		if (this.fresh.length >= STREAM_LIMIT) return true;
		if (!LINE_BREAK.test(delta)) return false;
		// Settling reads everything held again. While a construct is held, nothing after it can be
		// sent anyway, so wait until the new text is a quarter of what is held: each character then
		// pays for a bounded number of reads, and many short lines stay linear.
		return this.fresh.length >= this.held.length >> 2;
	}
}

/** Parts buffered at once; a source that opens more lets the oldest go (see `open`). */
const MAX_OPEN_PARTS = 64;
/**
 * Chunks that close a step or the message. Everything a part holds is sent before them, and what is
 * still unfinished goes out neutralized (see `neutralize`), as at the 512-character limit: a delta
 * of the same part can still follow, and it must not be able to finish a construct whose start was
 * already sent. After `finish` and `abort` nothing is sent for any part (see `SettleMode`).
 */
const STEP_CHUNKS: ReadonlySet<string> = new Set(["finish-step", "reset-step"]);
const MESSAGE_END_CHUNKS: ReadonlySet<string> = new Set(["finish", "abort"]);
const TEXT_DELTA_KINDS: Readonly<Record<string, PartBuffer["type"] | undefined>> = {
	"text-start": "text-delta",
	"text-delta": "text-delta",
	"text-end": "text-delta",
	"reasoning-start": "reasoning-delta",
	"reasoning-delta": "reasoning-delta",
	"reasoning-end": "reasoning-delta",
};

class UIStreamSanitizer<CHUNK extends UIMessageChunk> {
	private readonly parts = new Map<string, PartBuffer>();

	/** Handles one chunk of the source and appends what to send to `out`. */
	push(chunk: CHUNK, out: CHUNK[]): void {
		const type = (chunk as { type?: unknown } | null)?.type;
		const deltaType = typeof type === "string" ? TEXT_DELTA_KINDS[type] : undefined;
		if (typeof type !== "string" || deltaType === undefined) {
			this.passThrough(chunk, type, out);
			return;
		}
		const id = (chunk as unknown as { id: string }).id;
		const key = `${deltaType}:${id}`;
		if (type.endsWith("-start")) {
			const previous = this.parts.get(key);
			if (previous !== undefined) {
				this.send(previous, "final", out);
				this.parts.delete(key);
			}
			this.open(key, deltaType, id, out);
			out.push(chunk);
		} else if (type.endsWith("-delta")) {
			const { delta, providerMetadata } = chunk as unknown as {
				delta: unknown;
				providerMetadata?: ProviderMetadata;
			};
			if (typeof delta !== "string") return;
			const part = this.parts.get(key) ?? this.open(key, deltaType, id, out);
			part.fresh += delta;
			// The last metadata wins, as it does when a client reads the unsanitized stream.
			if (providerMetadata !== undefined) part.metadata = providerMetadata;
			if (part.due(delta)) this.send(part, "partial", out);
		} else {
			const part = this.parts.get(key);
			if (part !== undefined) {
				this.send(part, "final", out);
				this.parts.delete(key);
			}
			out.push(chunk);
		}
	}

	/**
	 * Starts buffering a part. With `MAX_OPEN_PARTS` already open, the oldest is let go first: its
	 * text is sent as at a step boundary, so nothing it sent can be finished by later text, and a
	 * later delta of it starts a new buffer that reads its text as the start of a line (the safe
	 * reading). Memory then stays bounded however many parts a source opens and never ends.
	 */
	private open(key: string, type: PartBuffer["type"], id: string, out: CHUNK[]): PartBuffer {
		if (this.parts.size >= MAX_OPEN_PARTS) {
			const [oldestKey, oldest] = this.parts.entries().next().value as [string, PartBuffer];
			this.send(oldest, "ending", out);
			this.parts.delete(oldestKey);
		}
		const part = new PartBuffer(type, id);
		this.parts.set(key, part);
		return part;
	}

	/** The source ended or failed: everything still buffered is sanitized and sent. */
	finish(out: CHUNK[]): void {
		for (const part of this.parts.values()) this.send(part, "final", out);
		this.parts.clear();
	}

	private passThrough(chunk: CHUNK, type: unknown, out: CHUNK[]): void {
		const mode: SettleMode | undefined =
			typeof type !== "string"
				? undefined
				: MESSAGE_END_CHUNKS.has(type)
					? "ending"
					: STEP_CHUNKS.has(type)
						? "boundary"
						: undefined;
		for (const part of this.parts.values()) {
			if (mode !== undefined) this.send(part, mode, out);
			else if (part.fresh !== "") this.send(part, "partial", out);
		}
		out.push(chunk);
	}

	private send(part: PartBuffer, mode: SettleMode, out: CHUNK[]): void {
		const delta = part.settle(mode);
		// Metadata that has no text to ride on goes out when the part is done, never after it.
		const flushMetadata = mode === "final" || mode === "ending";
		if (delta === "" && !(flushMetadata && part.metadata !== undefined)) return;
		const sent: Record<string, unknown> = { type: part.type, id: part.id, delta };
		if (part.metadata !== undefined) sent.providerMetadata = part.metadata;
		part.metadata = undefined;
		out.push(sent as unknown as CHUNK);
	}
}

/**
 * Sanitizes the text of a UI message stream while it streams. Text and reasoning deltas are
 * gathered per part and sent through `sanitizeText` when a line break arrives, when 512 characters
 * have come in, when the part ends, and before any other chunk; every other chunk passes through
 * as it is, in order. Whatever is cut off at one of those points and could still become something
 * `sanitizeText` removes (`<scr`, `[x](java`, a tag with a line break inside, a definition waiting
 * for its destination) is held back to the next time, so the text sent never contains a construct
 * the whole text would have lost. A construct unfinished past 512 characters, or unfinished when
 * a step or the message ends (`finish-step`, `reset-step`, `finish`, `abort`), is sent with its
 * markup characters made plain (see `neutralize`): memory stays bounded, and
 * a later delta of the same part cannot finish what was sent. At most 64 parts are buffered at
 * once; opening another lets the oldest go the same way.
 *
 * A script element whose closing tag arrives after a flush loses its tags but not its content:
 * the text between is sent as plain text, which cannot run.
 *
 * When the source ends or fails, what is buffered is sanitized and sent first; then the stream
 * ends or fails with the source's error. Cancelling the result cancels the source.
 */
export function createSanitizingUIStream<CHUNK extends UIMessageChunk>(
	stream: ReadableStream<CHUNK>,
): ReadableStream<CHUNK> {
	const reader = stream.getReader();
	const sanitizer = new UIStreamSanitizer<CHUNK>();
	let cancelled = false;
	let finished = false;
	let failure: { readonly error: unknown } | undefined;
	return new ReadableStream<CHUNK>({
		async pull(controller) {
			while (!cancelled) {
				if (failure !== undefined) {
					controller.error(failure.error);
					return;
				}
				if (finished) {
					controller.close();
					return;
				}
				const out: CHUNK[] = [];
				let result: ReadableStreamReadResult<CHUNK>;
				try {
					result = await reader.read();
				} catch (error) {
					failure = { error };
					try {
						sanitizer.finish(out);
					} catch {
						out.length = 0;
					}
					for (const chunk of out) controller.enqueue(chunk);
					if (out.length > 0) return;
					continue;
				}
				if (cancelled) return;
				try {
					if (result.done) {
						finished = true;
						sanitizer.finish(out);
					} else {
						sanitizer.push(result.value, out);
					}
				} catch (error) {
					// Nothing unsanitized is sent: stop the source and fail.
					failure = { error };
					reader.cancel(error).catch(() => undefined);
					out.length = 0;
				}
				for (const chunk of out) controller.enqueue(chunk);
				if (out.length > 0) return;
			}
		},
		cancel(reason) {
			cancelled = true;
			return reader.cancel(reason);
		},
	});
}

// ---------------------------------------------------------------------------------------------
// Structured output
// ---------------------------------------------------------------------------------------------

/** Containers nested deeper than this are rejected rather than walked. */
const MAX_DEPTH = 64;
const SAFE_PATH_SEGMENT = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** Keys that come from the model (record keys) are not echoed unless they look like identifiers. */
function describeIssues(error: z.ZodError): string[] {
	return error.issues.map((issue) => {
		const path = issue.path
			.map((segment) =>
				typeof segment === "number" || SAFE_PATH_SEGMENT.test(String(segment))
					? String(segment)
					: "*",
			)
			.join(".");
		// Zod names the unexpected keys in this message, and those keys come from the model.
		const message =
			issue.code === "unrecognized_keys" ? "定義にないキーが含まれています。" : issue.message;
		return `${path || "(root)"}: ${message}`;
	});
}

const SCRIPT_URL = /^(javascript|vbscript):(.*)$/i;
/** A `data:` URL: an optional media type and parameters, then the comma before the content. */
const DATA_URL = /^data:(?:[\w.+-]+\/[\w.+-]+)?(?:;[^,]*)?,/i;
/** Text after the scheme that could run: all ASCII, or with a call, assignment or escape in it. */
const RUNNABLE = /^[\x21-\x7e]+$|[(`=%[]/;

/**
 * The kind of a value that is an executable URL and nothing else, so a UI could use it as a link
 * as it stands. It is read as a URL parser reads it: ASCII only, without tabs and line breaks. A
 * value with a space inside, or a scheme word followed by plain Japanese, is a title or a sentence
 * (`JavaScript: The Good Parts`, `JavaScript:入門`). A field that holds a URL should also restrict
 * the protocol in its schema, which is the only complete check.
 */
function executableUrlKind(input: string): RemovedKind | undefined {
	const url = input.trim().replace(/[\t\n\r]/g, "");
	if (/\s/.test(url)) return undefined;
	if (DATA_URL.test(url)) return "data-link";
	const [, scheme, code] = SCRIPT_URL.exec(url) ?? [];
	if (scheme === undefined || code === undefined || !RUNNABLE.test(code)) return undefined;
	return EXECUTABLE_SCHEMES.get(scheme.toLowerCase());
}

function sanitizeValue(
	input: unknown,
	depth: number,
	report: (kind: RemovedKind) => void,
): unknown {
	if (typeof input === "string") {
		const result = sanitizeText(input);
		for (const kind of result.removed) report(kind);
		// Checked last, because removing a tag can leave a bare URL behind.
		const urlKind = executableUrlKind(result.value);
		if (urlKind === undefined) return result.value;
		report(urlKind);
		return "";
	}
	if (typeof input !== "object" || input === null) return input;
	if (depth >= MAX_DEPTH) {
		throw new SanitizeValidationError(["(root): 値の入れ子が深すぎます。"]);
	}
	if (Array.isArray(input)) return input.map((item) => sanitizeValue(item, depth + 1, report));
	const prototype = Object.getPrototypeOf(input);
	if (prototype !== Object.prototype && prototype !== null) return input;
	// `fromEntries` defines own properties, so a `__proto__` key cannot reach a prototype.
	return Object.fromEntries(
		Object.entries(input).map(([key, item]) => [key, sanitizeValue(item, depth + 1, report)]),
	);
}

/**
 * Validates `value` against `schema` and sanitizes every string in the result. Keys the schema does
 * not name are dropped by the schema's own parse (`z.object` strips them; use an object schema that
 * is neither `passthrough` nor `loose` to get that). A value that does not fit the schema throws
 * `SanitizeValidationError`, whose issues never contain the value. A string that is nothing but an
 * executable URL becomes the empty string. Sanitizing runs after parsing,
 * so a constraint such as `min(1)` is checked against the text before removal.
 */
export function sanitizeStructured<T>(schema: z.ZodType<T>, value: unknown): SanitizeResult<T> {
	let parsed: ReturnType<z.ZodType<T>["safeParse"]>;
	try {
		parsed = schema.safeParse(value);
	} catch {
		// A transform or refinement that throws may carry the value in its message.
		throw new SanitizeValidationError(["(root): 検証中にエラーが発生しました。"]);
	}
	if (!parsed.success) throw new SanitizeValidationError(describeIssues(parsed.error));
	const found = new Set<RemovedKind>();
	const sanitized = sanitizeValue(parsed.data, 0, (kind) => found.add(kind)) as T;
	return { value: sanitized, removed: orderedKinds(found) };
}
