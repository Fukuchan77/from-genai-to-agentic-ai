/**
 * How many object keys valid JSON text spells out, a repeated key counted each time. `JSON.parse`
 * keeps only the last of two equal keys, so comparing this with the parsed value finds a repeat.
 *
 * One pass over the text. A regular expression for JSON strings starts again at every quote when a
 * string is never closed, which takes quadratic time; this scan does not depend on the caller
 * having parsed the text first.
 */
export function countJsonKeys(text: string): number {
	let keys = 0;
	let index = 0;
	while (index < text.length) {
		if (text[index] !== '"') {
			index += 1;
			continue;
		}
		index = skipWhitespace(text, endOfString(text, index));
		if (text[index] === ":") keys += 1;
	}
	return keys;
}

/** The index after the closing quote of the string that opens at `start`, or the end of the text. */
function endOfString(text: string, start: number): number {
	let index = start + 1;
	while (index < text.length && text[index] !== '"') index += text[index] === "\\" ? 2 : 1;
	return index + 1;
}

function skipWhitespace(text: string, start: number): number {
	let index = start;
	while (index < text.length && " \t\r\n".includes(text.charAt(index))) index += 1;
	return index;
}
