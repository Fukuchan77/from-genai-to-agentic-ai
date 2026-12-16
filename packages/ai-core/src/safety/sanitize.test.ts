import { describe, expect, it } from "vitest";
import { z } from "zod";
import { PlatformError } from "../errors";
import {
	inspectText,
	REMOVED_KINDS,
	SANITIZE_RULES,
	SanitizeValidationError,
	sanitizeStructured,
	sanitizeText,
} from "./sanitize";

function value(text: string): string {
	return sanitizeText(text).value;
}

describe("inspectText", () => {
	it("returns no kinds for plain prose, safe links and inline code", () => {
		const safe = [
			"plain text",
			"[docs](https://example.com/a?b=c)",
			"![logo](https://example.com/i.png)",
			"[home](/index.html) [top](#top) [mail](mailto:a@example.com)",
			"<https://example.com/?a=b&c=d>",
			"`const x = 1`",
		];
		for (const text of safe) {
			expect(inspectText(text), text).toEqual([]);
		}
	});

	it("names each removable construct with a kind from the closed vocabulary", () => {
		expect(inspectText("<script>alert(1)</script>")).toEqual(["script"]);
		expect(inspectText("<b>x</b>")).toEqual(["html-tag"]);
		expect(inspectText("[x](javascript:alert(1))")).toEqual(["javascript-link"]);
		expect(inspectText("[x](data:text/html;base64,AAAA)")).toEqual(["data-link"]);
		expect(inspectText("[x](vbscript:msgbox(1))")).toEqual(["vbscript-link"]);
	});

	it("reports kinds in vocabulary order without duplicates, whatever the input order", () => {
		const text = "[a](vbscript:x) [b](javascript:y) <i>t</i> <b>u</b> <script>z</script>";
		expect(inspectText(text)).toEqual(["script", "html-tag", "javascript-link", "vbscript-link"]);
		for (const kind of inspectText(text)) {
			expect(REMOVED_KINDS).toContain(kind);
		}
	});

	it("agrees with what sanitizeText removes and returns kinds only, never body text", () => {
		const text = "keep <b>this</b> and [x](javascript:alert(1))";
		const kinds = inspectText(text);
		expect(kinds).toEqual(sanitizeText(text).removed);
		expect(kinds.every((kind) => REMOVED_KINDS.includes(kind))).toBe(true);
		expect(JSON.stringify(kinds)).not.toContain("keep");
		expect(text).toBe("keep <b>this</b> and [x](javascript:alert(1))");
	});

	it("exposes the rules as a table whose kinds are all in the vocabulary", () => {
		expect(SANITIZE_RULES.length).toBeGreaterThan(0);
		for (const rule of SANITIZE_RULES) {
			expect(rule.id).not.toBe("");
			expect(rule.kinds.length).toBeGreaterThan(0);
			for (const kind of rule.kinds) expect(REMOVED_KINDS).toContain(kind);
		}
		expect(new Set(SANITIZE_RULES.map((rule) => rule.id)).size).toBe(SANITIZE_RULES.length);
	});

	it("lets a single application of the tag rule clear a run of unclosed tags", () => {
		const tagRule = SANITIZE_RULES.find((rule) => rule.id === "html-tag");
		expect(tagRule?.apply("x<a<a<a", () => {})).toBe("x");
	});
});

describe("sanitizeText: scripts", () => {
	it("removes a script element together with its content", () => {
		expect(sanitizeText("a<script>alert(1)</script>b")).toEqual({
			value: "ab",
			removed: ["script"],
		});
	});

	it("handles mixed case, attributes, whitespace and slash separators in the tags", () => {
		expect(value("<SCRIPT SRC=x></SCRIPT >")).toBe("");
		expect(value("<ScRiPt\n>alert(1)</sCrIpT\n>")).toBe("");
		expect(value("<script/src=x>a</script/>")).toBe("");
		expect(value("x<script\ttype=module>import 'x'</script>y")).toBe("xy");
	});

	it("removes the opening tag of an unclosed script element and keeps the text after it", () => {
		expect(sanitizeText("hello<script>alert(1)")).toEqual({
			value: "helloalert(1)",
			removed: ["script"],
		});
		expect(value("</script>after")).toBe("after");
	});

	it("drops an unterminated script tag together with the rest of the text", () => {
		expect(value("before <script src=//evil.example/x.js")).toBe("before ");
		expect(value("before <script")).toBe("before ");
	});

	it("removes nested script elements", () => {
		expect(value("<script><script>a</script></script>")).toBe("");
		expect(value("<script>a<script>b</script>c</script>d")).toBe("cd");
	});

	it("removes a tag that the removal itself assembles", () => {
		expect(sanitizeText("<scr<script>ipt>alert(1)</scr</script>ipt>")).toEqual({
			value: "",
			removed: ["script"],
		});
		expect(value("<<script>script>")).toBe("");
		expect(value("<scr<b>ipt>x")).toBe("x");
	});

	it("returns an empty value when nesting is deeper than the pass limit allows", () => {
		const depth = 40;
		const text = `${"<scr".repeat(depth)}<script>${"ipt>".repeat(depth)}`;
		expect(sanitizeText(text).value).toBe("");
		expect(sanitizeText(text).removed).toContain("script");
	});
});

describe("sanitizeText: HTML", () => {
	it("removes ordinary tags and keeps their text", () => {
		expect(sanitizeText("<b>bold</b> and <a href='x'>link</a>")).toEqual({
			value: "bold and link",
			removed: ["html-tag"],
		});
	});

	it("removes tags that carry handlers, whatever element name they use", () => {
		expect(value("<img src=x onerror=alert(1)>")).toBe("");
		expect(value("<svg/onload=alert(1)>")).toBe("");
		expect(value("<IFRAME SRC=//evil.example></IFRAME>")).toBe("");
		expect(value("<foo onclick=alert(1)>x</foo>")).toBe("x");
		expect(value("x</unknown-name>y")).toBe("xy");
		expect(value("<x-widget onfocus=1 autofocus tabindex=0>y</x-widget>")).toBe("y");
		expect(value("<svg:a onclick=1>z")).toBe("z");
		expect(value("<custom-element onclick=1>c")).toBe("c");
	});

	it("removes comments, doctype, processing instructions and CDATA openers", () => {
		expect(value("a<!-- hidden -->b")).toBe("ab");
		expect(value("<!DOCTYPE html>c")).toBe("c");
		expect(value("<?xml version='1.0'?>d")).toBe("d");
		expect(value("<![CDATA[e]]>f")).toBe("f");
	});

	it("drops an unterminated tag of a known element together with the rest of the text", () => {
		expect(value("ok <img src=x onerror=alert(1)")).toBe("ok ");
		expect(value("ok <svg/onload=alert(1)")).toBe("ok ");
	});

	it("keeps prose that merely contains angle brackets", () => {
		const prose = [
			"a < b and c <= d",
			"1<2 and 3>2",
			"x <- y",
			"if (a<3 && b>2) {}",
			"left << 2",
			"<3 love",
			"tags look like < div >",
		];
		for (const text of prose) {
			expect(sanitizeText(text), text).toEqual({ value: text, removed: [] });
		}
	});

	it("does not exempt code spans or fenced code: the sanitizer cannot know where the text goes", () => {
		expect(value("```html\n<script>alert(1)</script>\n```")).toBe("```html\n\n```");
		expect(value("use `<b>x</b>` here")).toBe("use `x` here");
	});

	it("leaves entity-encoded markup alone, since it is text and not a tag", () => {
		const text = "&lt;script&gt;alert(1)&lt;/script&gt; and &#60;b&#62;";
		expect(sanitizeText(text)).toEqual({ value: text, removed: [] });
	});

	it("keeps common type names that are also SVG element names", () => {
		for (const text of ["Promise<Set | null>", "new Set<string>()", "Map<string, Use & T>"]) {
			expect(sanitizeText(text), text).toEqual({ value: text, removed: [] });
		}
	});

	it("keeps generic type arguments of names that are not HTML elements", () => {
		const generics = [
			"Array<string>",
			"Promise<Map<string, number[]>>",
			"Record<string, unknown>",
			"const xs: Array<string | null> = []",
			"function f<T>(x: T): T { return x; }",
			"class Box<TValue> extends Base<TValue> {}",
			"const a: Array<Object> = []; const b: Array<Image> = []; type C = Set<Option<A>>",
			"type E = Either<A, B>; type M = Map<K, Option<V>>; const f: Fn<Link, Time>",
		];
		for (const text of generics) {
			expect(sanitizeText(text), text).toEqual({ value: text, removed: [] });
		}
	});

	it("treats a known element name as a tag even when it is not preceded by whitespace", () => {
		expect(sanitizeText("a<b>c")).toEqual({ value: "ac", removed: ["html-tag"] });
	});

	it("treats an element of an unknown name as a tag only when it carries an event handler", () => {
		expect(value("<foo onclick=alert(1)>x")).toBe("x");
		expect(value("<foo/onclick=alert(1)>x")).toBe("x");
		expect(value('<foo title="a" ONFOCUS="b">x')).toBe("x");
		expect(value("ok <foo onclick=alert(1)")).toBe("ok ");
		const harmless = [
			"f<T extends X = Y>(v: T)",
			"<foo bar=1>x",
			"for (let i = 0; i<n; i++) { x = 2 } a > b",
			"if (a<b_) { once = 3 } c > d",
		];
		for (const text of harmless) {
			expect(sanitizeText(text), text).toEqual({ value: text, removed: [] });
		}
	});

	it("finds the handler of an unknown tag however far into the tag it sits", () => {
		const far = `<x-w a="${"a".repeat(600)}" onfocus=alert(1) autofocus tabindex=1>`;
		expect(sanitizeText(far)).toEqual({ value: "", removed: ["html-tag"] });
		expect(sanitizeText(`${far}tail`).value).toBe("tail");
		const long = `<foo ${"x ".repeat(5000)} onclick=alert(1)>tail`;
		expect(sanitizeText(long)).toEqual({ value: "tail", removed: ["html-tag"] });
	});

	it("keeps a far tag that has no handler", () => {
		const text = `<x-w a="${"a".repeat(600)}" autofocus tabindex=1>`;
		expect(sanitizeText(text)).toEqual({ value: text, removed: [] });
	});

	it("removes a handler that has whitespace or a line break before the equals sign", () => {
		expect(sanitizeText("<x-w tabindex=1 autofocus onfocus =alert(1)>")).toEqual({
			value: "",
			removed: ["html-tag"],
		});
		expect(sanitizeText("<x-w autofocus onfocus\n=alert(1)>")).toEqual({
			value: "",
			removed: ["html-tag"],
		});
		expect(value("<x-w onclick\t\t = 1>t")).toBe("t");
		expect(value("<x-w/onclick \r\n= 1>t")).toBe("t");
	});

	it("does not read an assignment in code as a handler unless it sits inside a tag-like name", () => {
		const code = [
			"const once = 3; if (a < b) { once = 4 }",
			"if (a<b_) { once = 3 } c > d",
			"x<y; once = 3; z>w",
			"for (let i = 0; i<n; i++) { online = true } a > b",
			"Foo<Bar, once = 3>",
			"once = 3 > onion = 4",
		];
		for (const text of code) {
			expect(sanitizeText(text), text).toEqual({ value: text, removed: [] });
		}
	});

	it("reads whitespace before the equals sign only inside a tag with a plausible element name", () => {
		// A deliberate trade-off: this is removed although it is code.
		expect(value("x<y once = 3>z")).toBe("xz");
		// `b` is a known element, so this goes up to the first `>` whatever it contains.
		expect(value("if (a<b && once = 3 > c) {}")).toBe("if (a c) {}");
		// A name with punctuation is not an element name, so code around it survives.
		const code = "if (a<b_) { once = 3 } c > d; x<y; online = 1; z>w";
		expect(sanitizeText(code)).toEqual({ value: code, removed: [] });
	});

	it("treats an unterminated unknown tag with a handler like an unterminated known tag", () => {
		expect(sanitizeText(`ok <x-w a="${"a".repeat(600)}" onfocus=alert(1)`)).toEqual({
			value: "ok ",
			removed: ["html-tag"],
		});
		expect(value("ok <x-w autofocus onfocus =alert(1)")).toBe("ok ");
	});

	it("removes capitalized known elements that have attributes, and elements that change parsing", () => {
		expect(value('<A HREF="javascript:alert(1)">x</A>')).toBe("x");
		expect(value("<Img src=x onerror=alert(1)>")).toBe("");
		expect(value("<Script>alert(1)</Script>")).toBe("");
		expect(value("<Style>p{}</Style>t")).toBe("p{}t");
		expect(value("<IMG SRC=x>")).toBe("");
		expect(value("<Form>")).toBe("<Form>");
	});

	it("finds the handler of an unknown tag behind a quoted attribute value that holds a bracket", () => {
		for (const text of [
			'<x-w a=">" onclick=window.hit=1 tabindex=1>hi',
			"<x-w a='>' onclick=window.hit=1 tabindex=1>hi",
			'<x-w a = ">>" b=c onfocus =alert(1) autofocus tabindex=1>hi',
			'<x-w a=b c=">" onclick=window.hit=1>hi',
			// An equals sign where a name is expected starts the name, so the quote opens no value.
			'<x-w =" a=">" onclick=window.hit=1>hi',
			'<x-w a/=" b=">" onclick=window.hit=1>hi',
		]) {
			expect(sanitizeText(text), text).toEqual({ value: "hi", removed: ["html-tag"] });
		}
	});

	it("does not let an unclosed quote in code or a link swallow the text after it", () => {
		for (const text of [
			'for (let i=0;i<n;i++) { out += ">"; } Then <b>call</b> onclick="save()" once.',
			'<https://example.com/?q="x> and then online=1 and more',
		]) {
			expect(value(text), text).toBe(text.replace(/<\/?b>/g, ""));
		}
	});

	it("keeps an unknown tag whose quoted value holds a bracket when it has no handler", () => {
		const text = `<x-w a=">" b='<'>hi and List<T extends "a>b">`;
		expect(sanitizeText(text)).toEqual({ value: text, removed: [] });
	});

	it("removes svg and math roots and the elements that animate a link", () => {
		const { value: out, removed } = sanitizeText(
			"<Svg><A><animate attributeName=href values=javascript:alert(1) /><text x=20 y=20>Click me",
		);
		expect(out).not.toMatch(/<(?:svg|animate)/i);
		expect(removed).toEqual(["html-tag"]);
		for (const tag of ["<Math>", "<animateTransform a=b>", "<animateMotion a=b>"]) {
			expect(sanitizeText(`${tag}x`), tag).toEqual({ value: "x", removed: ["html-tag"] });
		}
	});

	it("spares a uri autolink although it contains an equals sign and a handler-like word", () => {
		const text = "<https://example.com/online=1>";
		expect(sanitizeText(text)).toEqual({ value: text, removed: [] });
	});
});

describe("sanitizeText: links", () => {
	it("removes inline links to executable schemes and keeps the label", () => {
		expect(sanitizeText("See [docs](javascript:alert(1)) now")).toEqual({
			value: "See docs now",
			removed: ["javascript-link"],
		});
		expect(sanitizeText("![alt](data:text/html;base64,AAAA)")).toEqual({
			value: "alt",
			removed: ["data-link"],
		});
		expect(sanitizeText("[x](vbscript:msgbox(1))")).toEqual({
			value: "x",
			removed: ["vbscript-link"],
		});
	});

	it("keeps links to https, http, relative, anchor and mail destinations", () => {
		const safe = [
			"[a](https://example.com)",
			"[a](http://example.com/path?x=1&y=2)",
			"[a](/relative/path)",
			"[a](#anchor)",
			"[a](mailto:a@example.com)",
			"[a](data-sheet.html)",
			"[a](datasheet.pdf)",
			"[a](javascriptfoo)",
			"[javascript:](https://example.com)",
			"[data](https://example.com/data:x)",
			'![i](https://example.com/i.png "title")',
		];
		for (const text of safe) {
			expect(sanitizeText(text), text).toEqual({ value: text, removed: [] });
		}
	});

	it("keeps bare scheme words that are not links", () => {
		const text = "javascript: is a language, data: is a label, vbscript: is old";
		expect(sanitizeText(text)).toEqual({ value: text, removed: [] });
	});

	it("matches the scheme case-insensitively and past leading whitespace", () => {
		expect(value("[x](JaVaScRiPt:alert(1))")).toBe("x");
		expect(value("[x]( javascript:alert(1))")).toBe("x");
		expect(value("[x](\n  javascript:alert(1))")).toBe("x");
		expect(value("[x](<javascript:alert(1)>)")).toBe("x");
		expect(value('[x](javascript:alert(1) "t)")')).toBe("x");
	});

	it("sees through whitespace, control characters and invisible characters inside the scheme", () => {
		expect(value("[x](<java\tscript:alert(1)>)")).toBe("x");
		// A line break ends an angle-bracket destination, so no link survives in the remaining text.
		expect(inspectText("[x](<java\nscript:alert(1)>)")).toEqual(["javascript-link"]);
		expect(value("[x](java\u0000script:alert(1))")).toBe("x");
		expect(value("[x](java\u0001script:alert(1))")).toBe("x");
		expect(value("[x](java​script:alert(1))")).toBe("x");
		expect(value("[x](java­script:alert(1))")).toBe("x");
		expect(value("[x](java﻿script:alert(1))")).toBe("x");
	});

	it("sees through HTML entities and backslash escapes inside the scheme", () => {
		const destinations = [
			"java&Tab;script:alert(1)",
			"java&NewLine;script:alert(1)",
			"java&#9;script:alert(1)",
			"java&#x09;script:alert(1)",
			"&#106;avascript:alert(1)",
			"&#x6A;avascript:alert(1)",
			"&#x6a;&#x61;&#x76;&#x61;&#x73;&#x63;&#x72;&#x69;&#x70;&#x74;:alert(1)",
			"&#106avascript:alert(1)",
			"javascript&colon;alert(1)",
			"javascript&#58;alert(1)",
			"javascript&#x3A;alert(1)",
			"javascript\\:alert(1)",
			"jav&#97;script:alert(1)",
			"&#0000000000000000000000106;avascript:alert(1)",
		];
		for (const destination of destinations) {
			expect(sanitizeText(`[x](${destination})`), destination).toEqual({
				value: "x",
				removed: ["javascript-link"],
			});
		}
	});

	it("sees through compatibility forms of the scheme", () => {
		expect(value("[x](ｊａｖａｓｃｒｉｐｔ：alert(1))")).toBe("x");
		expect(value("[x](ＤＡＴＡ：text/html,x)")).toBe("x");
	});

	it("treats absurd padding before a scheme as executable", () => {
		const padding = "&Tab;".repeat(2000);
		expect(value(`[x](${padding}javascript:alert(1))`)).toBe("x");
	});

	it("keeps a backslash that does not escape punctuation as part of the destination", () => {
		const text = "[x](java\\script:alert(1))";
		expect(sanitizeText(text)).toEqual({ value: text, removed: [] });
	});

	it("removes both links of nested labels in one call", () => {
		expect(value("[a [b](javascript:x)](javascript:y)")).toBe("a b");
		expect(value("[a [b](https://ok.example)](javascript:y)")).toBe("a [b](https://ok.example)");
	});

	it("removes a link whose destination has balanced parentheses and a title", () => {
		expect(value('[x](javascript:f(g(1)) "title")')).toBe("x");
		expect(value("[x](javascript:alert(1)) and [y](https://ok.example/a_(b))")).toBe(
			"x and [y](https://ok.example/a_(b))",
		);
	});

	it("removes the link target but keeps the rest when the link is never closed", () => {
		expect(value("[x](javascript:alert(1")).toBe("x");
	});

	it("removes the target of a link without a label opener", () => {
		expect(value("x](javascript:alert(1))y")).toBe("xy");
	});

	it("does not treat an escaped bracket as a label opener", () => {
		expect(value("\\[x](javascript:alert(1))")).toBe("\\[x");
	});

	it("removes reference definitions that point at executable schemes", () => {
		expect(value("[x][r]\n\n[r]: javascript:alert(1)\n")).toBe("[x][r]\n\n\n");
		expect(value('[r]: <javascript:alert(1)> "title"\nnext')).toBe("\nnext");
		expect(value("   [r]: JAVASCRIPT:alert(1)")).toBe("");
		expect(value("> [r]: javascript:alert(1)\n> text")).toBe("\n> text");
		expect(value("- [r]: data:text/html,x")).toBe("");
		expect(value("[r]:\n  vbscript:msgbox(1)\nrest")).toBe("\nrest");
		expect(value("[r]: java&Tab;script:alert(1)")).toBe("");
		expect(inspectText("[r]: javascript:alert(1)")).toEqual(["javascript-link"]);
	});

	it("removes a definition whose label spans a line break", () => {
		const text = "[a b]\n\n[a\nb]: javascript:alert(1)";
		expect(sanitizeText(text)).toEqual({ value: "[a b]\n\n", removed: ["javascript-link"] });
		expect(value("[a\r\nb]: data:text/html,x")).toBe("");
	});

	it("removes a definition inside a blockquote whose destination continues on the next line", () => {
		const text = "> [a]\n>\n> [a]:\n> javascript:alert(1)";
		expect(sanitizeText(text)).toEqual({ value: "> [a]\n>\n", removed: ["javascript-link"] });
		expect(value("[a]:\r\n  javascript:alert(1)")).toBe("");
		expect(value("> > [a]:\n> > vbscript:x\nrest")).toBe("\nrest");
	});

	it("removes a definition behind a container prefix of any length", () => {
		expect(sanitizeText(`${"> ".repeat(17)}[a]: javascript:alert(1)`)).toEqual({
			value: "",
			removed: ["javascript-link"],
		});
		expect(value(`${"> ".repeat(500)}[a]: javascript:alert(1)\nnext`)).toBe("\nnext");
	});

	it("removes an inline link in a blockquote whose destination is on the next line", () => {
		expect(sanitizeText("> [x](\n> javascript:alert(1))")).toEqual({
			value: "> x",
			removed: ["javascript-link"],
		});
		expect(value("[x](\r\n>> \n> data:text/html,x)")).toBe("x");
		expect(value('[x](\n> javascript:alert(1) "t")')).toBe("x");
	});

	it("finds a definition right after another definition that eats the next line's markers", () => {
		expect(value("> [a]:\n> [b]: javascript:x\nrest")).toBe("> [a]:\n\nrest");
		expect(value("[a]:\n[b]: javascript:x")).toBe("[a]:\n");
	});

	it("does not take a label with a blank line or an unescaped bracket for a definition", () => {
		const text = "[a\n\nb]: javascript:alert(1)";
		expect(sanitizeText(text)).toEqual({ value: text, removed: [] });
		const nested = "[a [b]: javascript:alert(1)";
		expect(sanitizeText(nested).value).toBe(nested);
	});

	it("keeps safe links and definitions that continue on a quoted next line", () => {
		const safe = [
			"> [x](\n> https://example.test)",
			"> [a]:\n> https://example.test",
			"[x](\n/relative)",
			"> [x](https://example.test)",
		];
		for (const text of safe) {
			expect(sanitizeText(text), text).toEqual({ value: text, removed: [] });
		}
	});

	it("keeps reference definitions that point at safe destinations", () => {
		const text =
			'[x][r]\n\n[r]: https://example.com "title"\n[s]: /local\n[t]: <https://a.example>';
		expect(sanitizeText(text)).toEqual({ value: text, removed: [] });
	});

	it("removes definitions behind an escaped line break, a byte order mark or a footnote label", () => {
		for (const definition of [
			"[a\\\nb]: javascript:alert(1)",
			"\uFEFF[a]: javascript:alert(1)",
			"[^1]: [a]: javascript:alert(1)",
			"> [^1]: > [^note]: [a]: javascript:alert(1)",
		]) {
			expect(sanitizeText(`${definition}\nend`), JSON.stringify(definition)).toEqual({
				value: "\nend",
				removed: ["javascript-link"],
			});
		}
		const safe = "[^1]: [a]: https://example.com\n[^2]: A note, see javascript: in prose";
		expect(sanitizeText(safe)).toEqual({ value: safe, removed: [] });
	});

	it("reads a lone carriage return as a line break", () => {
		expect(sanitizeText("> [x](\r> javascript:alert(1))")).toEqual({
			value: "> x",
			removed: ["javascript-link"],
		});
		expect(sanitizeText("> [a]:\r> javascript:alert(1)\r>\r> [a]")).toEqual({
			value: "\r>\r> [a]",
			removed: ["javascript-link"],
		});
	});

	it("removes an executable autolink of any length", () => {
		const long = `<javascript:alert(1)//${"a".repeat(2100)}>`;
		expect(sanitizeText(`x${long}y`)).toEqual({ value: "xy", removed: ["javascript-link"] });
		// Markdown ends an autolink only at ASCII blanks, not at other Unicode spaces.
		for (const space of ["\u00a0", "\u3000", "\u2028", "\ufeff"]) {
			expect(sanitizeText(`x<javascript:alert(1)//${space}a>y`), JSON.stringify(space)).toEqual({
				value: "xy",
				removed: ["javascript-link"],
			});
		}
		const safe = `<https://example.com/${"a".repeat(5000)}>`;
		expect(sanitizeText(safe)).toEqual({ value: safe, removed: [] });
	});

	it("removes autolinks to executable schemes and keeps safe autolinks", () => {
		expect(sanitizeText("<javascript:alert(1)>")).toEqual({
			value: "",
			removed: ["javascript-link"],
		});
		expect(value("a<JAVASCRIPT:alert(1)>b")).toBe("ab");
		expect(value("<data:text/html,x>")).toBe("");
		expect(value("<vbscript:x>")).toBe("");
		expect(value("<java&Tab;script:alert(1)>")).toBe("");
		const safe = "<https://example.com/?a=b> <mailto:a@example.com> <foo:bar>";
		expect(sanitizeText(safe)).toEqual({ value: safe, removed: [] });
	});

	it("removes a link that the removal of another construct assembles", () => {
		expect(value("[x](java<b>script</b>:alert(1))")).toBe("x");
		expect(value("[x](javas<!-- -->cript:alert(1))")).toBe("x");
	});
});

describe("sanitizeText: properties", () => {
	it("is idempotent and reaches a state with nothing left to remove", () => {
		const samples = [
			"",
			"plain",
			"<scr<script>ipt>alert(1)</scr</script>ipt>",
			"[a [b](javascript:x)](javascript:y)",
			"<<script>script>",
			"x<b>y</b>[z](data:text/html,1)<!-- c -->",
			"<scr<b>ipt>",
			"[x](java<b>script</b>:alert(1))",
			"Array<string> and a < b",
		];
		for (const sample of samples) {
			const once = sanitizeText(sample);
			const twice = sanitizeText(once.value);
			expect(twice.value, sample).toBe(once.value);
			expect(twice.removed, sample).toEqual([]);
		}
	});

	it("never leaves a script tag or an executable link behind, for randomly assembled input", () => {
		const fragments = [
			"<",
			">",
			"script",
			"scr",
			"ipt",
			"/",
			" ",
			"=",
			"a",
			"b",
			"[",
			"]",
			"(",
			")",
			"javascript:",
			"java",
			"script:",
			"&#106;",
			"&Tab;",
			"!",
			"\n",
			'"',
			"x",
			"<!--",
			"-->",
			"data:",
			"<script>",
			"</script>",
			"[x](",
			"[r]: ",
			"<https://e.example>",
		];
		let seed = 123456789;
		const next = (limit: number): number => {
			seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
			return seed % limit;
		};
		for (let n = 0; n < 3000; n++) {
			let text = "";
			const parts = 1 + next(14);
			for (let k = 0; k < parts; k++) text += fragments[next(fragments.length)];
			const once = sanitizeText(text);
			const twice = sanitizeText(once.value);
			expect(twice.value, JSON.stringify(text)).toBe(once.value);
			expect(once.value, JSON.stringify(text)).not.toMatch(/<\/?script(?:[\t\n\f\r />]|$)/i);
			expect(once.value, JSON.stringify(text)).not.toMatch(/\]\(\s*<?javascript:/i);
			expect(once.value, JSON.stringify(text)).not.toMatch(
				/^[ \t>*+\-.)0-9]*\[[^[\]\n]*\]:\s*javascript:/im,
			);
		}
	});
});

describe("sanitizeText: hostile input sizes", () => {
	const SIZE = 200_000;

	it("keeps a long run of unknown, unterminated tags untouched", () => {
		const text = "<Foo ".repeat(SIZE / 5);
		expect(sanitizeText(text)).toEqual({ value: text, removed: [] });
		const partial = "<scr".repeat(SIZE / 4);
		expect(sanitizeText(partial)).toEqual({ value: partial, removed: [] });
	});

	it("drops a long run of unterminated known tags in one removal", () => {
		expect(sanitizeText("<a ".repeat(SIZE / 3))).toEqual({ value: "", removed: ["html-tag"] });
		expect(sanitizeText("<script ".repeat(SIZE / 8))).toEqual({ value: "", removed: ["script"] });
	});

	it("removes many opening script tags that are never closed", () => {
		expect(sanitizeText("<script>".repeat(SIZE / 8))).toEqual({ value: "", removed: ["script"] });
	});

	it("removes many script elements and one stray closing tag", () => {
		expect(value(`${"<script>x".repeat(SIZE / 10)}</script>`)).toBe("");
		expect(value("a<script>b</script>".repeat(SIZE / 20))).toBe("a".repeat(SIZE / 20));
	});

	it("keeps long runs of brackets and link markers that form no link", () => {
		for (const unit of ["[", "](", "](java", "](a", "[a](", "[r]: ", "<", "&#", "\\"]) {
			const text = unit.repeat(Math.floor(SIZE / unit.length));
			expect(sanitizeText(text), unit).toEqual({ value: text, removed: [] });
		}
	});

	it("stays linear for unknown tags that share one far closing bracket", () => {
		const tail = ">";
		const tags = "<x-w a ".repeat(SIZE / 7);
		expect(sanitizeText(`${tags}${tail}`)).toEqual({
			value: `${tags}${tail}`,
			removed: [],
		});
		expect(sanitizeText(`${tags} onfocus=1${tail}`)).toEqual({ value: "", removed: ["html-tag"] });
		expect(sanitizeText(`${tags} onfocus =1${tail}`)).toEqual({
			value: "",
			removed: ["html-tag"],
		});
		const closed = "<x-w a=1>".repeat(SIZE / 9);
		expect(sanitizeText(`${closed} onfocus=1`)).toEqual({
			value: `${closed} onfocus=1`,
			removed: [],
		});
	});

	it("stays linear when many handler words sit between many unknown tags", () => {
		const unit = "<x-w a> onx=1 onx =2 ";
		const text = unit.repeat(Math.floor(2_000_000 / unit.length));
		expect(sanitizeText(text)).toEqual({ value: text, removed: [] });
	}, 8000);

	it("stays linear for link titles that share one far closing character or have none", () => {
		for (const [opener, tail] of [
			["(", ""],
			["(", ")"],
			['"', '" z'],
			["'", "' z"],
		]) {
			const unit = `[a](javascript:b ${opener}`;
			const result = sanitizeText(unit.repeat(Math.floor(300_000 / unit.length)) + tail);
			expect(result.removed).toEqual(["javascript-link"]);
			expect(result.value).not.toContain("javascript:");
		}
	}, 8000);

	it("stays linear for unknown tags with quoted values that are never closed", () => {
		// The one handler at the start belongs to no tag; it only makes the rule look for tag ends.
		const unit = '<x-w a=">" b="';
		const text = ` onx=1 ${unit.repeat(Math.floor(400_000 / unit.length))}`;
		expect(sanitizeText(text)).toEqual({ value: text, removed: [] });
	}, 8000);

	it("stays linear for handler-like words that are never followed by an equals sign", () => {
		for (const unit of [" onx", " onx  ", "/on", " on a", " onx\n", `<zz a${" ".repeat(50)}onx`]) {
			const text = `<x-w ${unit.repeat(Math.floor(SIZE / unit.length))}>`;
			expect(sanitizeText(text), unit).toEqual({ value: text, removed: [] });
		}
		const spaced = `<x-w onx${" ".repeat(SIZE)}x>`;
		expect(sanitizeText(spaced)).toEqual({ value: spaced, removed: [] });
	});

	it("stays linear for labels, line breaks and container prefixes that form no definition", () => {
		for (const unit of [
			"[\n",
			"[a\n",
			"[a]\n",
			"> [a]:\n",
			"> > ",
			"> \n[a]:\n",
			"]:\n",
			"[a](\n>",
		]) {
			const text = unit.repeat(Math.floor(SIZE / unit.length));
			expect(sanitizeText(text), unit).toEqual({ value: text, removed: [] });
		}
	});

	it("removes many executable definitions and quoted links in one pass", () => {
		expect(value("> [r]:\n> javascript:x\n".repeat(SIZE / 24))).toBe("\n".repeat(SIZE / 24));
		expect(value("> [a](\n> javascript:x)".repeat(SIZE / 24))).toBe("> a".repeat(SIZE / 24));
	});

	it("removes many executable links in one pass", () => {
		expect(value("[a](javascript:b)".repeat(SIZE / 17))).toBe("a".repeat(SIZE / 17));
		expect(value(`${"[".repeat(SIZE / 2)}${"](javascript:x)".repeat(1000)}`)).toBe(
			"[".repeat(SIZE / 2 - 1000),
		);
	});

	it("treats a destination with a huge numeric entity as executable", () => {
		expect(value(`[x](&#${"0".repeat(SIZE)}106;avascript:y)`)).toBe("x");
	});

	it("handles a very long single line of ordinary text", () => {
		const text = `${"word ".repeat(SIZE / 5)}[a](https://ok.example)`;
		expect(sanitizeText(text)).toEqual({ value: text, removed: [] });
	});
});

describe("sanitizeStructured", () => {
	const schema = z.object({
		title: z.string(),
		count: z.number(),
		meta: z.object({ note: z.string(), tags: z.array(z.string()) }),
		items: z.array(z.object({ text: z.string(), done: z.boolean() })),
		optional: z.string().nullable(),
	});

	const input = {
		title: "<b>Report</b>",
		count: 3,
		meta: { note: "see [x](javascript:alert(1))", tags: ["ok", "<script>x</script>t"] },
		items: [{ text: "a<i>b</i>", done: true, extra: "gone" }],
		optional: null,
		unknown: "dropped",
		nested: { deeper: "dropped" },
	};

	it("removes keys the schema does not name, at every level", () => {
		const { value: out } = sanitizeStructured(schema, input);
		expect(out).not.toHaveProperty("unknown");
		expect(out).not.toHaveProperty("nested");
		expect(out.items[0]).not.toHaveProperty("extra");
		expect(Object.keys(out).sort()).toEqual(["count", "items", "meta", "optional", "title"]);
	});

	it("sanitizes nested string values and leaves other values alone", () => {
		const result = sanitizeStructured(schema, input);
		expect(result.value).toEqual({
			title: "Report",
			count: 3,
			meta: { note: "see x", tags: ["ok", "t"] },
			items: [{ text: "ab", done: true }],
			optional: null,
		});
		expect(result.removed).toEqual(["script", "html-tag", "javascript-link"]);
	});

	it("empties a value that is nothing but an executable URL", () => {
		const link = z.object({ url: z.url(), refs: z.array(z.string()) });
		const result = sanitizeStructured(link, {
			url: "javascript:alert(1)",
			refs: [
				" data:text/html,x ",
				"java\nscript:alert(1)",
				"<b>javascript:alert(1)",
				"javascript:ア=alert(1)",
				"javascript:name",
				"DATA:text/html;charset=utf-8;base64,PGI+",
				"https://example.com/?q=data:a,b",
			],
		});
		expect(result.value).toEqual({
			url: "",
			refs: ["", "", "", "", "", "", "https://example.com/?q=data:a,b"],
		});
		expect(result.removed).toEqual(["html-tag", "javascript-link", "data-link"]);
	});

	it("keeps a title or sentence that only starts with a scheme word", () => {
		const titles = {
			list: [
				"JavaScript: The Definitive Guide (7th ed.)",
				"Data: 3 rows, 2 columns",
				"data:3件",
				"JavaScript：動的なWebページを作る言語",
				"JavaScript:完全ガイド",
				"Data：売上,利益",
				"data:売上,利益",
			],
		};
		const result = sanitizeStructured(z.object({ list: z.array(z.string()) }), titles);
		expect(result).toEqual({ value: titles, removed: [] });
	});

	it("reports no removal for clean values and returns an equal copy", () => {
		const clean = { title: "t", count: 1, meta: { note: "n", tags: [] }, items: [], optional: "o" };
		const result = sanitizeStructured(schema, clean);
		expect(result).toEqual({ value: clean, removed: [] });
	});

	it("does not modify the input object", () => {
		const frozen = structuredClone(input);
		sanitizeStructured(schema, frozen);
		expect(frozen).toEqual(input);
	});

	it("passes values that are not plain data through unchanged", () => {
		const when = new Date(0);
		const result = sanitizeStructured(z.object({ when: z.date(), text: z.string() }), {
			when,
			text: "<b>x</b>",
		});
		expect(result.value.when).toBeInstanceOf(Date);
		expect(result.value.when.getTime()).toBe(0);
		expect(result.value.text).toBe("x");
	});

	it("does not let a __proto__ key from the model change prototypes", () => {
		const hostile = JSON.parse('{"__proto__":{"polluted":"<b>yes</b>"},"a":"<i>b</i>"}');
		const result = sanitizeStructured(z.record(z.string(), z.unknown()), hostile);
		expect(Object.getPrototypeOf(result.value)).toBe(Object.prototype);
		expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
		expect(result.value.a).toBe("b");
	});

	it("keeps a __proto__ key as plain data when the schema lets it through", () => {
		const hostile = JSON.parse('{"__proto__":{"polluted":"<b>yes</b>"},"a":"<i>b</i>"}');
		const result = sanitizeStructured(z.unknown(), hostile);
		const out = result.value as Record<string, unknown>;
		expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
		expect(out.polluted).toBeUndefined();
		expect(Object.getOwnPropertyDescriptor(out, "__proto__")?.value).toEqual({ polluted: "yes" });
		expect(out.a).toBe("b");
	});

	it("sanitizes strings inside records and tuples", () => {
		const result = sanitizeStructured(
			z.object({ map: z.record(z.string(), z.string()), pair: z.tuple([z.string(), z.number()]) }),
			{ map: { k: "<b>v</b>" }, pair: ["<i>w</i>", 1] },
		);
		expect(result.value).toEqual({ map: { k: "v" }, pair: ["w", 1] });
	});

	describe("validation errors", () => {
		function failure(run: () => unknown): SanitizeValidationError {
			try {
				run();
			} catch (error) {
				expect(error).toBeInstanceOf(SanitizeValidationError);
				return error as SanitizeValidationError;
			}
			throw new Error("expected sanitizeStructured to throw");
		}

		it("throws a PlatformError with the output-invalid code when the value breaks the schema", () => {
			const error = failure(() => sanitizeStructured(schema, { title: 1 }));
			expect(error).toBeInstanceOf(PlatformError);
			expect(error.code).toBe("output-invalid");
			expect(error.issues.some((issue) => issue.startsWith("title:"))).toBe(true);
			expect(error.issues.some((issue) => issue.startsWith("count:"))).toBe(true);
		});

		it("never includes the offending value in the message or details", () => {
			const secret = "TOPSECRET-VALUE-123";
			const strict = z.strictObject({ kind: z.enum(["a", "b"]), n: z.number(), url: z.url() });
			const cases: unknown[] = [
				{ kind: secret, n: secret, url: secret },
				{ kind: "a", n: 1, url: "https://ok.example", [`<script>${secret}`]: secret },
				secret,
				[secret],
			];
			for (const bad of cases) {
				const error = failure(() => sanitizeStructured(strict, bad));
				const everything = JSON.stringify({
					message: error.message,
					details: error.details,
					issues: error.issues,
					stack: error.stack?.split("\n")[0],
				});
				expect(everything).not.toContain(secret);
			}
		});

		it("does not copy keys chosen by the model into the issue paths", () => {
			const records = z.record(z.string(), z.number());
			const error = failure(() =>
				sanitizeStructured(records, { "<script>alert(1)</script>": "x", fine_key: "y" }),
			);
			const everything = JSON.stringify(error.issues);
			expect(everything).not.toContain("script");
			expect(everything).toContain("fine_key");
		});

		it("reports a generic issue when the schema itself throws on the value", () => {
			const secret = "THROWN-SECRET";
			const throwing = z.string().transform((text) => {
				throw new Error(`cannot handle ${text}`);
			});
			const error = failure(() => sanitizeStructured(throwing, secret));
			expect(JSON.stringify({ m: error.message, d: error.details })).not.toContain(secret);
			expect(error.issues.length).toBeGreaterThan(0);
		});

		it("rejects data nested deeper than the walk limit instead of overflowing the stack", () => {
			let deep: unknown = "x";
			for (let level = 0; level < 500; level++) deep = [deep];
			const error = failure(() => sanitizeStructured(z.json(), deep));
			expect(error.code).toBe("output-invalid");
		});
	});
});
