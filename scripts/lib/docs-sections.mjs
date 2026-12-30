/** Parses Markdown headings outside fenced code blocks. */
export function parseHeadings(text) {
	const lines = text.split("\n");
	const headings = [];
	let inFence = false;
	for (const [index, line] of lines.entries()) {
		if (/^\s*```/u.test(line)) inFence = !inFence;
		const match = inFence ? null : /^(#{1,6})\s+(.+?)\s*$/u.exec(line);
		if (match) headings.push({ level: match[1].length, title: match[2], line: index });
	}
	return { lines, headings };
}

/** The body of the first heading whose title contains `keyword`, with its sub-headings. */
export function sectionOf({ lines, headings }, keyword) {
	const position = headings.findIndex((heading) => heading.title.includes(keyword));
	if (position === -1) return undefined;
	const { level, line } = headings[position];
	const next = headings.slice(position + 1).find((heading) => heading.level <= level);
	return {
		body: lines.slice(line + 1, next ? next.line : lines.length).join("\n"),
		level,
		position,
	};
}
