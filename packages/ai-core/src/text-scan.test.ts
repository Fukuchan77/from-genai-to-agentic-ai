import { describe, expect, it } from "vitest";
import { ollamaServerUrl } from "./models/providers";
import { resolveCitations } from "./rag/answer/citations";
import { buildAnswerPrompt } from "./rag/answer/prompt";
import { splitMarkdown } from "./rag/ingest/markdown";
import type { ScoredChunk } from "./rag/store";
import type { ArxivPaper } from "./research/arxiv/types";
import { checkCitations } from "./research/citations";
import { buildSummaryPrompt } from "./summarize/prompts";
import { isBlockedHostname } from "./summarize/url-guard";
import { escapeSourceTags, trimEndCharacters } from "./text-scan";

function chunkOf(body: string): ScoredChunk {
	return {
		chunk: {
			id: "doc#0",
			documentId: "doc",
			documentTitle: "Doc",
			ordinal: 0,
			headingPath: [],
			page: null,
			body,
		},
		score: 1,
	};
}

function paperWithLink(href: string): ArxivPaper {
	return {
		arxivId: "2401.01234",
		title: "A title of a paper",
		authors: [],
		publishedAt: "2024-01-01T00:00:00.000Z",
		summary: "",
		links: [{ href }],
	};
}

describe("trimEndCharacters", () => {
	it.each([
		["nothing to trim", "abc", "./", "abc"],
		["an empty text", "", ".", ""],
		["one character", "abc.", ".", "abc"],
		["a run of different characters", "abc./.", "./", "abc"],
		["only trimmed characters", "...", ".", ""],
		["a run that is not at the end", "a...b", ".", "a...b"],
	])("handles %s", (_name, text, characters, expected) => {
		expect(trimEndCharacters(text, characters)).toBe(expected);
	});
});

describe("escapeSourceTags", () => {
	it.each([
		["an opening tag", "a<source>b", "a&lt;source&gt;b"],
		["a closing tag", "a</source>b", "a&lt;/source&gt;b"],
		["another case", "</SoUrCe>", "&lt;/SoUrCe&gt;"],
		["blanks, tabs and line breaks", "< \n/\t source \n>", "&lt; \n/\t source \n&gt;"],
		["attributes", '<source label="1">', '&lt;source label="1"&gt;'],
		["a tag right after an unfinished sign", "<<source>", "<&lt;source&gt;"],
		["a tag inside an unfinished tag", "<source <source>x", "&lt;source <source&gt;x"],
		["several tags", "<source></source>", "&lt;source&gt;&lt;/source&gt;"],
	])("escapes %s", (_name, text, expected) => {
		expect(escapeSourceTags(text)).toBe(expected);
	});

	it.each([
		["plain text", "a < b and c > d"],
		["another tag", "<b>bold</b>"],
		["a longer tag name", "<sources>"],
		["a tag that never closes", "<source and more"],
		["two slashes", "<//source>"],
	])("leaves %s as it is", (_name, text) => {
		expect(escapeSourceTags(text)).toBe(text);
	});
});

describe("text from outside is scanned in linear time", () => {
	const N = 50_000;
	/** Quadratic work on this length takes over a second, one pass a few milliseconds. */
	const BUDGET_MS = 500;

	/** CPU time in ms, the better of two runs. */
	function cpuMs(run: () => unknown): number {
		const runs = [0, 1].map(() => {
			const started = process.cpuUsage();
			run();
			const { user, system } = process.cpuUsage(started);
			return (user + system) / 1000;
		});
		return Math.min(...runs);
	}

	const summary = (text: string) =>
		buildSummaryPrompt({ text, withChapters: false }, { cachePolicy: {} as never });

	it.each<[string, () => unknown]>([
		["dots inside a host name", () => isBlockedHostname(`a${".".repeat(N)}x`)],
		["slashes inside a base URL", () => ollamaServerUrl(`http://a${"/".repeat(N)}x`)],
		["blanks after < in an article", () => summary(`<${" ".repeat(N)}x`)],
		["source tags that never close in an article", () => summary("<source".repeat(N / 2))],
		["blanks after < in a chunk", () => buildAnswerPrompt("q", [chunkOf(`<${" ".repeat(N)}x`)])],
		[
			"source tags that never close in a chunk",
			() => buildAnswerPrompt("q", [chunkOf("<source".repeat(N / 2))]),
		],
		[
			"blanks before the dash of a footnote",
			() => resolveCitations(`x [1${" ".repeat(N)}-1]`, [chunkOf("b")]),
		],
		[
			"blanks before a removed footnote",
			() => resolveCitations(`x${" ".repeat(N)}y [9]`, [chunkOf("b")]),
		],
		[
			"blanks between a removed footnote and a full stop",
			() => resolveCitations(`x${" ".repeat(N)}y [9].`, [chunkOf("b")]),
		],
		["punctuation inside a link", () => checkCitations(`https://doi.org/${".".repeat(N)}x`, [])],
		[
			"hashes before a line break in the link of a paper",
			() =>
				checkCitations("arXiv:2401.01234", [paperWithLink(`https://a.test/${"#".repeat(N)}\n`)]),
		],
		["blanks inside a heading", () => splitMarkdown(`# a${" ".repeat(N)}x`)],
	])("%s", (_name, run) => {
		expect(cpuMs(run)).toBeLessThan(BUDGET_MS);
	});
});
