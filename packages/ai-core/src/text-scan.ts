// Scans over text from outside (articles, uploads, model output, URLs) that take one pass. A regular
// expression that looks for a run up to the end of the text starts again at every character of a run
// that ends earlier, which takes quadratic time.

/** `text` without the characters of `characters` at its end. */
export function trimEndCharacters(text: string, characters: string): string {
	let end = text.length;
	while (end > 0 && characters.includes(text.charAt(end - 1))) end -= 1;
	return text.slice(0, end);
}

const WHITESPACE = /\s/u;
const SOURCE_NAME = /source\b/iuy;

function skipWhitespace(text: string, start: number): number {
	let index = start;
	while (index < text.length && WHITESPACE.test(text.charAt(index))) index += 1;
	return index;
}

/**
 * Escapes every opening or closing `source` tag, whatever its case, spacing or attributes, so that
 * untrusted text cannot open or close the data block of a prompt.
 */
export function escapeSourceTags(text: string): string {
	let escaped = "";
	let copied = 0;
	let open = text.indexOf("<");
	while (open !== -1) {
		let name = skipWhitespace(text, open + 1);
		if (text[name] === "/") name = skipWhitespace(text, name + 1);
		SOURCE_NAME.lastIndex = name;
		let next = open + 1;
		if (SOURCE_NAME.test(text)) {
			const close = text.indexOf(">", name);
			// Nothing after this point can close a tag either.
			if (close === -1) break;
			escaped += `${text.slice(copied, open)}&lt;${text.slice(open + 1, close)}&gt;`;
			next = close + 1;
			copied = next;
		}
		open = text.indexOf("<", next);
	}
	return escaped + text.slice(copied);
}
