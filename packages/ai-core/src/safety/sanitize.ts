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
 * One removal rule. `apply` returns the text with every match removed and calls `report` once per
 * removal. A rule must run in time linear in the text length, because the text is model output.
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

type Cut = readonly [start: number, end: number];

/** Removes the (possibly unordered) ranges from `text`; overlapping ranges are merged. */
function applyCuts(text: string, cuts: readonly Cut[]): string {
	if (cuts.length === 0) return text;
	const ordered = [...cuts].sort((a, b) => a[0] - b[0]);
	let out = "";
	let position = 0;
	for (const [start, end] of ordered) {
		if (start > position) out += text.slice(position, start);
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
 * Where the handler attributes of a text start and end, found in one pass and read through a
 * cursor: tags are visited in increasing order, so a lookup never rescans text, however many
 * candidate tags share one far closing bracket.
 */
class HandlerIndex {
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

	/** Whether a handler starts after `open` and its `=` lies before `limit`. */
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

const SCRIPT_OPEN = /<script(?=[\t\n\f\r />]|$)/gi;
const SCRIPT_CLOSE = /<\/script(?=[\t\n\f\r />]|$)/gi;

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
 * - declarations (`<!…>`, `<?…>`) and closing tags (`</name>`) always go;
 * - an opening tag of a known HTML element goes, with or without attributes, unless it is a bare
 *   type-like name (`<Map<K, V>>`, `<A>`, `Array<Object>`): capitalized, nothing but `>` or `<`
 *   after the name, and not an element that changes how the rest of the text is parsed;
 * - a tag of any other name goes only when it carries an event-handler attribute, wherever in the
 *   tag it sits, also behind a quoted value that holds a `>`; with whitespace before `=` the name
 *   must also look like an element name.
 * So `Array<string>`, `Promise<Map<K, V>>` and `<T extends X = Y>` survive, while `<b>`, `<img …>`
 * and `<x-widget onfocus=1>` do not. The price: `a<b>c` loses `<b>`, and so does JSX.
 */
function removeHtmlTags(text: string, report: (kind: RemovedKind) => void): string {
	const cuts: Cut[] = [];
	// `>` is looked up through a cursor so a run of candidates that are kept scans each stretch of
	// text once: a cached position is still the nearest one while it lies ahead.
	let gt = 0;
	let strictHandlers: HandlerIndex | undefined;
	let spacedHandlers: HandlerIndex | undefined;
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
			// `<` ends a name too (a browser would not): `<a<a` then reads as the known tag `<a`.
			const nameLimit = Math.min(text.length, nameStart + MAX_TAG_NAME);
			while (
				nameEnd < nameLimit &&
				!isHtmlSpace(text[nameEnd]) &&
				!"/><".includes(text[nameEnd] ?? "")
			) {
				nameEnd++;
			}
			rawName = text.slice(nameStart, nameEnd);
		}
		const name = rawName.toLowerCase();
		const kind: RemovedKind = name === "script" ? "script" : "html-tag";
		const terminator = text[nameEnd];
		const bareTypeName =
			!ALWAYS_REMOVED_ELEMENTS.has(name) &&
			(terminator === ">" || terminator === "<") &&
			/^[A-Z]/.test(rawName) &&
			(rawName.length === 1 || /[a-z]/.test(rawName));
		const certain =
			declaration ||
			closing ||
			ALWAYS_REMOVED_ELEMENTS.has(name) ||
			(KNOWN_ELEMENTS.has(name) && !bareTypeName);

		if (gt !== -1 && gt <= open) gt = text.indexOf(">", open + 1);
		let close = gt;
		let remove = certain;
		if (!remove) {
			strictHandlers ??= new HandlerIndex(STRICT_HANDLER, text);
			spacedHandlers ??= new HandlerIndex(SPACED_HANDLER, text);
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
			const end = close === -1 ? text.length : close + 1;
			cuts.push([open, end]);
			report(kind);
			if (close === -1) break; // never closed: a browser drops it, but later text could close it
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
	const limit = start + MAX_PROBE;
	let position = start;
	let scheme = "";
	let angle = false;
	while (position < text.length) {
		if (position >= limit) return "javascript-link";
		let decoded: string;
		const char = text[position] as string;
		if (char === "\\" && /^[!-/:-@[-`{-~]$/.test(text[position + 1] ?? "")) {
			decoded = text[position + 1] as string;
			position += 2;
		} else if (char === "&") {
			const reference = readReference(text, position);
			if (reference === "overflow") return "javascript-link";
			decoded = reference === undefined ? "&" : reference.value;
			position = reference === undefined ? position + 1 : reference.next;
		} else {
			decoded = String.fromCodePoint(text.codePointAt(position) as number);
			position += decoded.length;
		}
		for (const folded of decoded.normalize("NFKC")) {
			if (isIgnorable(folded.codePointAt(0) as number)) continue;
			if (folded === "<" && scheme === "" && !angle) {
				angle = true;
				continue;
			}
			if (folded === ":") return EXECUTABLE_SCHEMES.get(scheme.toLowerCase());
			if (!isAsciiLetter(folded)) return undefined;
			scheme += folded;
			if (scheme.length > MAX_SCHEME_LENGTH) return undefined;
		}
	}
	return undefined;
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

/** End of an inline link's `(destination "title")` part, closing parenthesis included if present. */
function inlineLinkEnd(text: string, destinationStart: number, titles: TitleCloser): number {
	const destination = destinationEnd(text, destinationStart);
	let cursor = skipBlank(text, destination);
	const opener = text[cursor];
	if (opener === '"' || opener === "'" || opener === "(") {
		const scan = titles.after(opener === "(" ? ")" : opener, cursor + 1);
		if (scan < text.length) cursor = skipBlank(text, scan + 1);
		else cursor = destination;
	}
	return text[cursor] === ")" ? cursor + 1 : destination;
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
 * text. Ordinary Markdown links (`https:`, relative, anchors, `mailto:`) stay. The result is a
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
