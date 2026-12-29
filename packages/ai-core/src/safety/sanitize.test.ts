import type { UIMessageChunk } from "ai";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { PlatformError } from "../errors";
import {
	createSanitizingUIStream,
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
		expect(tagRule?.apply("x<a<a<a", () => {})).toBe("x< a< a< a");
		expect(tagRule?.apply("x<a x=1<a x=1", () => {})).toBe("x");
		expect(tagRule?.apply("x<a x=1\n\ny<a x=1\n\nz<a x=1", () => {})).toBe("x\n\ny\n\nz");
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
		// `b` is a known element and `once = 3` reads as its attribute: removed up to the first `>`.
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

describe("sanitizeText: a less-than sign before a known element name", () => {
	it("keeps the text after it and only adds a space after the sign", () => {
		const cases: [input: string, output: string][] = [
			["n<p のとき、続き。", "n< p のとき、続き。"],
			["a<b かつ c", "a< b かつ c"],
			["a<b かつ c>d", "a< b かつ c>d"],
			["i<s かつ j<u のとき>終わり", "i< s かつ j< u のとき>終わり"],
			["x<a\n次の行\nも残る", "x< a\n次の行\nも残る"],
			["a<B かつ c", "a< B かつ c"],
			["if (a<b && c == 1) { return d; }", "if (a< b && c == 1) { return d; }"],
			["a<b かつ c >= d", "a< b かつ c >= d"],
			['a<q "引用" の後', 'a< q "引用" の後'],
			["a </p のとき、続き。", "a < /p のとき、続き。"],
			["a </b かつ c>d", "a </b かつ c>d".replace("</b かつ c>", "")],
			["before <img", "before < img"],
			["a<b", "a< b"],
		];
		for (const [input, output] of cases) {
			expect(value(input), JSON.stringify(input)).toBe(output);
		}
		expect(sanitizeText("n<p のとき").removed).toEqual(["html-tag"]);
		expect(inspectText("a<b かつ c>d")).toEqual(["html-tag"]);
	});

	it("does not read an assignment in a later paragraph as an attribute of the tag", () => {
		const later = [
			"\n\n正則化は alpha = 0.1 とした。\n\n結論は三つある。",
			"\r\n\r\n正則化は alpha = 0.1 とした。",
			"\n \t\n```\nx = 1\n```\n続き。",
			"\n\n正則化は alpha = 0.1 で、a > b とした。続き。",
		];
		for (const rest of later) {
			expect(value(`n<p の場合。${rest}`), JSON.stringify(rest)).toBe(`n< p の場合。${rest}`);
			// No live tag is left, wherever the blank line stands.
			expect(sanitizeText(value(`x <img ${rest} onerror=alert(1)>`)).removed).toEqual([]);
			expect(value(`x <img ${rest} onerror=alert(1)>`)).not.toContain("<img");
		}
		expect(value("n<p\nalpha = 0.1")).toBe("n");
	});

	it("removes a tag with attributes only up to the next blank line", () => {
		const rest = "\n\n結論は三つある。\n\n以上。";
		const cases: [input: string, output: string][] = [
			[`n<p の場合は alpha = 0.1 を使う。${rest}`, `n${rest}`],
			[`if (a<b && c) {\n  x = 1;\n}${rest}`, `if (a${rest}`],
			[`n<p の場合は alpha = 0.1 を使う。\n\na > b である。`, "n\n\na > b である。"],
			[`n<p alpha = 0.1\r\n\r\n続き。`, "n\r\n\r\n続き。"],
			// What follows the blank line is still checked for tags of its own.
			[`n<p x=1\n\n<img src=x onerror=alert(1)>後<b y=2`, "n\n\n後"],
			[`<img src=x\n\nonerror=alert(1)>後`, "\n\nonerror=alert(1)>後"],
		];
		for (const [input, output] of cases) {
			expect(value(input), JSON.stringify(input)).toBe(output);
			expect(sanitizeText(output).removed, JSON.stringify(output)).toEqual([]);
		}
		// Elements that change how the rest is parsed still take it all.
		expect(value("x<iframe src=y\n\n後")).toBe("x");
	});

	it("handles nested and repeated less-than signs", () => {
		expect(value("a<<b かつ c")).toBe("a<< b かつ c");
		expect(value("a<<<<p のとき")).toBe("a<<<< p のとき");
		expect(value("a<b<i<u かつ")).toBe("a< b< i< u かつ");
		expect(value("<<b>p のとき")).toBe("< p のとき");
		expect(value("a<b かつ <i>斜体</i> の後")).toBe("a< b かつ 斜体 の後");
	});

	it("keeps the text in every string of a structured value", () => {
		const schema = z.object({ note: z.string(), list: z.array(z.string()) });
		expect(
			sanitizeStructured(schema, { note: "n<p のとき、続き。", list: ["a<b かつ c>d"] }),
		).toEqual({
			value: { note: "n< p のとき、続き。", list: ["a< b かつ c>d"] },
			removed: ["html-tag"],
		});
	});

	it("still removes an unfinished tag that has an attribute, however it is separated", () => {
		const tags = [
			"<img src=x onerror=alert(1)",
			"<img/src=x",
			"<img//onerror=alert(1)",
			"<img\nsrc=x",
			"<img\tonerror\t=\talert(1)",
			"<img\r\nonerror\r\n=\r\nalert(1)",
			"<img\fsrc\f=x",
			'<img alt="x"onerror=alert(1)',
			"<img alt='x'onerror=alert(1)",
			"<img alt=`x`onerror=alert(1)",
			// The only attribute with a value here follows a quote with nothing between.
			'<img "x"onerror=alert(1)',
			"<img かつ'x'onerror=alert(1)",
			"<img `x`onerror=alert(1)",
			"<a href =x",
			"<p onclick= x",
			"<b かつ onclick=alert(1)",
			"<a xlink:href=x",
			"<a data-on.x:y_z=1",
		];
		for (const tag of tags) {
			expect(sanitizeText(`ok ${tag}`), JSON.stringify(tag)).toEqual({
				value: "ok ",
				removed: ["html-tag"],
			});
		}
	});

	it("still removes a closed tag, with or without attributes", () => {
		const tags = [
			"<b>",
			"<b >",
			"<br/>",
			"<br />",
			"<hr\n/>",
			"<input disabled>",
			"<details\nopen>",
			"<video autoplay muted playsinline>",
			"<p data-x>",
			'<a title="かつ">',
			"<a title=かつ>",
			"</b >",
			"</p かつ x=1>",
		];
		for (const tag of tags) {
			expect(sanitizeText(`x${tag}y`), JSON.stringify(tag)).toEqual({
				value: "xy",
				removed: ["html-tag"],
			});
		}
		// The price of reading boolean attributes: English words between the signs look like them.
		expect(value("a<b and c>d")).toBe("ad");
	});

	it("leaves the rule for elements that change how the rest is parsed as strict as before", () => {
		expect(value("before <script かつ")).toBe("before ");
		expect(value("before <iframe かつ")).toBe("before ");
		expect(value("before <plaintext")).toBe("before ");
		expect(value("a<style かつ c>d")).toBe("ad");
		expect(value("a<svg かつ c>d")).toBe("ad");
	});

	it("still cleans what follows the neutralized sign", () => {
		expect(value("a<b かつ [x](javascript:alert(1))")).toBe("a< b かつ x");
		expect(value("a<b かつ <script>alert(1)</script>後")).toBe("a< b かつ 後");
		expect(value("a<b かつ\n[r]: javascript:alert(1)")).toBe("a< b かつ\n");
		expect(value("a<b かつ <foo onclick=alert(1)")).toBe("a");
		expect(value("a<p かつ <x-w onfocus=1>後")).toBe("a後");
	});

	it("does not turn a link destination that held the sign into one that runs", () => {
		for (const text of [
			"[x](<a javascript:alert(1)>)",
			"[x](<s javascript:alert(1)>)",
			"[x](<a/javascript:alert(1)>)",
			"[x](<data\t:text/html,x>)",
			'[x](<data\t"t">)',
			"[r]: <data\t:text/html,x>",
			"[x](java<b かつ>script:alert(1))",
		]) {
			const once = value(text);
			expect(once, text).not.toMatch(/(?:\]\(|\]:\s*)<(?:a|s|b|data)\b/);
			expect(sanitizeText(once), text).toEqual({ value: once, removed: [] });
		}
	});

	it("stays linear for long runs of signs and attribute-like text", () => {
		const SIZE = 300_000;
		const fill = (unit: string) => unit.repeat(Math.ceil(SIZE / unit.length));
		const inputs = [
			fill("<a かつ "),
			`${fill("<a かつ ")}x=1`,
			`${fill("<a かつ ")}>`,
			fill("<a x "),
			`${fill("<b c>d")}`,
			fill("<b == "),
			`<b ${fill("c ")}>`,
			`<b ${fill("c ")}かつ>`,
			`<b ${fill("c")}`,
			`<b x${fill(" ")}y`,
			`<b x${fill("\n")}y>`,
			`<b ${fill("/")}x`,
			`<b ${fill('"')}x`,
			fill("<<<<b "),
			fill("</b かつ "),
		];
		for (const text of inputs) {
			const once = sanitizeText(text);
			expect(sanitizeText(once.value).removed, text.slice(0, 20)).toEqual([]);
		}
	}, 15_000);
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

	it("handles a long run of unterminated known tags in one pass", () => {
		expect(sanitizeText("<a ".repeat(SIZE / 3))).toEqual({
			value: "< a ".repeat(Math.floor(SIZE / 3)),
			removed: ["html-tag"],
		});
		expect(sanitizeText("<a x=1 ".repeat(SIZE / 7))).toEqual({
			value: "",
			removed: ["html-tag"],
		});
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

// ---------------------------------------------------------------------------------------------
// createSanitizingUIStream
// ---------------------------------------------------------------------------------------------

describe("createSanitizingUIStream", () => {
	const PING = { type: "data-ping", data: 1 } as UIMessageChunk;

	function sourceOf(chunks: readonly UIMessageChunk[]): ReadableStream<UIMessageChunk> {
		return new ReadableStream<UIMessageChunk>({
			start(controller) {
				for (const chunk of chunks) controller.enqueue(chunk);
				controller.close();
			},
		});
	}

	async function drain(stream: ReadableStream<UIMessageChunk>): Promise<UIMessageChunk[]> {
		const out: UIMessageChunk[] = [];
		const reader = stream.getReader();
		for (let result = await reader.read(); !result.done; result = await reader.read()) {
			out.push(result.value);
		}
		return out;
	}

	function run(chunks: readonly UIMessageChunk[]): Promise<UIMessageChunk[]> {
		return drain(createSanitizingUIStream(sourceOf(chunks)));
	}

	/** The text of one part, in the order it was sent. */
	function textOf(chunks: readonly UIMessageChunk[], id = "t", type = "text-delta"): string {
		let text = "";
		for (const chunk of chunks) {
			if (chunk.type === type && "id" in chunk && chunk.id === id && "delta" in chunk) {
				text += chunk.delta;
			}
		}
		return text;
	}

	/** One text part. `ping` puts a non-text chunk after every delta, which makes each one settle. */
	function part(deltas: readonly string[], options: { id?: string; ping?: boolean } = {}) {
		const id = options.id ?? "t";
		const chunks: UIMessageChunk[] = [{ type: "text-start", id }];
		for (const delta of deltas) {
			chunks.push({ type: "text-delta", id, delta });
			if (options.ping) chunks.push(PING);
		}
		chunks.push({ type: "text-end", id });
		return chunks;
	}

	/** Every way to cut a text into two deltas. */
	function twoWayCuts(text: string): string[][] {
		const cuts: string[][] = [];
		for (let index = 0; index <= text.length; index++) {
			cuts.push([text.slice(0, index), text.slice(index)]);
		}
		return cuts;
	}

	/** Output that sanitizing again would still change: the property that must never hold. */
	function expectNothingLeftToRemove(output: string, context: string): void {
		const again = sanitizeText(output);
		expect(again.removed, `${context}: ${JSON.stringify(output)}`).toEqual([]);
		expect(again.value, context).toBe(output);
	}

	const HOSTILE = [
		"<script>alert(1)</script>",
		"a<scr<script>ipt>alert(1)</script>b",
		"<img src=x onerror=alert(1)>",
		'<x title=">" onclick=alert(1)>t',
		"<b\nclass=a\n>bold</b>",
		"<img\nsrc=x onerror=alert(1)>ok",
		"<x/onfocus=1>",
		"<x\nonfocus =1>t",
		"<svg onload=alert(1)>",
		"<a href=\"x\" onclick='a>b'>c</a>",
		"<!-- c --><?php x ?>text",
		"</script>x",
		"a<<b>script>alert(1)</script>",
		"<iframe src=x",
		"<img src=x onerror=alert(1)",
		"<javascript:alert(1)>",
		"<JaVaScRiPt:alert(1)>",
		"[x](javascript:alert(1))",
		"[x]( javascript:alert(1))",
		"[x](&#106;avascript:alert(1))",
		"[x](java&#x73;cript&colon;alert(1))",
		"[x](javascript\\:alert(1))",
		"[a](<javascript:alert(1)>)",
		'[x](javascript:alert(1) "t\nitle")',
		"![i](data:text/html;base64,AAAA)",
		"[x](java<b>script:alert(1))",
		"[<b>x</b>](javascript:1)",
		"x ](javascript:alert(1)) y",
		"[x](vbscript:msgbox(1)) [y](JAVASCRIPT:1)",
		"[a]: javascript:alert(1)\n\n[a]",
		"> [a]:\n> javascript:alert(1)\n",
		"- [a]:\n  javascript:alert(1)\nkeep",
		"[^1]: [a]: javascript:alert(1)",
		"[a\nb]: javascript:alert(1)",
		"a\r> [a]:\r> javascript:alert(1)",
		"[x]\n(javascript:1) [y](javascript:2)",
	];

	describe("safety under every way of cutting the text", () => {
		it("leaves nothing to remove when the text is cut in two at any position", async () => {
			for (const text of HOSTILE) {
				for (const deltas of twoWayCuts(text)) {
					const output = textOf(await run(part(deltas, { ping: true })));
					expectNothingLeftToRemove(output, `${JSON.stringify(deltas)}`);
				}
			}
		}, 60_000);

		it("leaves nothing to remove when the text arrives one character at a time", async () => {
			for (const text of HOSTILE) {
				const output = textOf(await run(part(text.split(""), { ping: true })));
				expectNothingLeftToRemove(output, JSON.stringify(text));
			}
		}, 60_000);

		it("leaves nothing to remove when the 512-character cut falls inside the construct", async () => {
			for (const text of HOSTILE) {
				for (let inside = 0; inside <= text.length; inside++) {
					const padded = `${"a".repeat(512 - inside)}${text} end`;
					const output = textOf(await run(part(padded.split(""))));
					expectNothingLeftToRemove(output, `${inside} chars into ${JSON.stringify(text)}`);
				}
			}
		}, 60_000);

		it("leaves nothing to remove when the text arrives line by line", async () => {
			for (const text of HOSTILE) {
				const lines = text.split(/(?<=[\n\r])/);
				const output = textOf(await run(part(lines)));
				expectNothingLeftToRemove(output, JSON.stringify(text));
			}
		});

		it("removes the same constructs whole-text sanitizing removes for these texts", async () => {
			// A `[` sent before its `]` is in stays (a label can be long): those links are compared from
			// the `]` on. Container marks (`>`, `-`) sent before a definition stay too, so those cases
			// are compared without marks. What stays is harmless: the property above checks it.
			const equal: [text: string, after?: string][] = [
				["<script>alert(1)</script>after"],
				["<script>\nalert(1)\nfetch(2)\n</script>after"],
				["a<scr<script>ipt>alert(1)</script>b"],
				["<img src=x onerror=alert(1)>ok"],
				['<x title=">" onclick=alert(1)>t'],
				["<b\nclass=a\n>bold</b>"],
				["<img\nsrc=x onerror=alert(1)>ok"],
				["<x\nonfocus =1>t"],
				["<svg onload=alert(1)>t"],
				["hello [x](javascript:alert(1)) world", "]"],
				["[x](&#106;avascript:alert(1))z", "]"],
				["[x](java&#x73;cript&colon;alert(1))z", "]"],
				["[x](javascript\\:alert(1))z", "]"],
				["[a](<javascript:alert(1)>)z", "]"],
				['[x](javascript:alert(1) "t\nitle")z', "]"],
				["![i](data:text/html;base64,AAAA)z", "]"],
				["[x](java<b>script:alert(1))z", "]"],
				["keep\n[a]: javascript:alert(1)\nkeep"],
				["> [a]:\n> javascript:alert(1)\nkeep", "marks"],
				["- [a]:\n  javascript:alert(1)\nkeep", "marks"],
				["[^1]: [a]: javascript:alert(1)\nkeep", "marks"],
				["a\r> [a]:\r> javascript:alert(1)\rkeep", "marks"],
			];
			for (const [text, after] of equal) {
				const marks = after === "marks";
				const firstCut = after === undefined || marks ? 0 : text.indexOf(after) + after.length;
				const normal = (value: string): string =>
					marks ? value.replace(/[>*+\-\t ]/g, "") : value;
				const whole = normal(sanitizeText(text).value);
				for (const deltas of twoWayCuts(text).slice(firstCut)) {
					expect(
						normal(textOf(await run(part(deltas, { ping: true })))),
						JSON.stringify(deltas),
					).toBe(whole);
				}
				const rest = text.slice(firstCut).split("");
				const output = textOf(await run(part([text.slice(0, firstCut), ...rest], { ping: true })));
				expect(normal(output), text).toBe(whole);
			}
		}, 60_000);
	});

	describe("harmless text", () => {
		const HARMLESS = [
			"これは日本語の文章です。[注1] を参照してください。\n次の行です。",
			"if (a < b && c > d) { return arr[i]; }",
			"const m: Map<string, number> = new Map(); const x = a[0] + b[1];",
			"for (let i = 0; i < n; i++) { total += xs[i]; }\n",
			"Array<string> and Promise<Map<K, V>> and <T extends X = Y>",
			"| a | b |\n|---|---|\n| [x](https://e.com) | 1 < 2 |\n",
			"[docs](https://example.com/a?b=c) ![logo](/i.png) [m](mailto:a@b.c) [t](#top)",
			"1 < 2 and 3 > 2, x<-1, a <= b, a[0](1)",
			"> quote\n> [link](https://e.com)\n- item [a]\n",
			"[1] first\n[2] second: text\n",
			"\u{1f600} emoji \u{1f468}‍\u{1f469} [x](https://e.com/\u{1f600})",
			"see [a]: not a definition and [b](#c)",
		];

		it("comes out byte for byte the same under every cut, line split and character split", async () => {
			for (const text of HARMLESS) {
				expect(sanitizeText(text).value, `fixture is harmless: ${text}`).toBe(text);
				for (const deltas of twoWayCuts(text)) {
					const output = textOf(await run(part(deltas, { ping: true })));
					expect(output, JSON.stringify(deltas)).toBe(text);
				}
				expect(textOf(await run(part(text.split(""), { ping: true }))), text).toBe(text);
				expect(textOf(await run(part(text.split(/(?<=\n)/)))), text).toBe(text);
				expect(textOf(await run(part([text]))), text).toBe(text);
			}
		}, 60_000);

		it("passes a long harmless text through unchanged, whatever the delta sizes", async () => {
			const text = "日本語の文章。[注] a < b。\n".repeat(200);
			for (const size of [1, 7, 100, 511, 512, 513, 5000]) {
				const deltas: string[] = [];
				for (let index = 0; index < text.length; index += size) {
					deltas.push(text.slice(index, index + size));
				}
				expect(textOf(await run(part(deltas))), `size ${size}`).toBe(text);
			}
		});
	});

	describe("when text is sent", () => {
		function manual() {
			let controller!: ReadableStreamDefaultController<UIMessageChunk>;
			let cancelled: { reason: unknown } | undefined;
			const stream = new ReadableStream<UIMessageChunk>({
				start(c) {
					controller = c;
				},
				cancel(reason) {
					cancelled = { reason };
				},
			});
			return {
				stream,
				push: (chunk: UIMessageChunk) => controller.enqueue(chunk),
				close: () => controller.close(),
				cancelled: () => cancelled,
			};
		}

		const settle = (ms: number) =>
			new Promise<"quiet">((resolve) => setTimeout(resolve, ms, "quiet"));

		async function nextChunk(
			pending: Promise<ReadableStreamReadResult<UIMessageChunk>>,
		): Promise<UIMessageChunk> {
			const result = await Promise.race([pending, settle(1500)]);
			if (result === "quiet") throw new Error("no chunk was sent");
			if (result.done) throw new Error("the stream ended");
			return result.value;
		}

		async function expectQuiet(
			pending: Promise<ReadableStreamReadResult<UIMessageChunk>>,
		): Promise<void> {
			expect(await Promise.race([pending, settle(60)])).toBe("quiet");
		}

		it("holds text until a line break, the 512-character mark or the end of the part", async () => {
			const source = manual();
			const reader = createSanitizingUIStream(source.stream).getReader();
			let pending = reader.read();
			source.push({ type: "text-start", id: "t" });
			expect(await nextChunk(pending)).toEqual({ type: "text-start", id: "t" });

			pending = reader.read();
			source.push({ type: "text-delta", id: "t", delta: "abc " });
			source.push({ type: "text-delta", id: "t", delta: "def" });
			await expectQuiet(pending);

			source.push({ type: "text-delta", id: "t", delta: " ghi\njk" });
			expect(await nextChunk(pending)).toEqual({
				type: "text-delta",
				id: "t",
				delta: "abc def ghi\njk",
			});

			pending = reader.read();
			for (let index = 0; index < 5; index++) {
				source.push({ type: "text-delta", id: "t", delta: "x".repeat(100) });
			}
			await expectQuiet(pending);
			source.push({ type: "text-delta", id: "t", delta: "y".repeat(100) });
			const sent = await nextChunk(pending);
			expect(sent).toMatchObject({ type: "text-delta", id: "t" });
			expect((sent as { delta: string }).delta).toBe("x".repeat(500) + "y".repeat(100));

			pending = reader.read();
			source.push({ type: "text-delta", id: "t", delta: "tail" });
			await expectQuiet(pending);
			source.push({ type: "text-end", id: "t" });
			expect(await nextChunk(pending)).toEqual({ type: "text-delta", id: "t", delta: "tail" });
			expect(await nextChunk(reader.read())).toEqual({ type: "text-end", id: "t" });
			source.close();
			expect((await reader.read()).done).toBe(true);
		});

		it("sends the text before an unfinished tag at a line break and holds the tag over it", async () => {
			const source = manual();
			const reader = createSanitizingUIStream(source.stream).getReader();
			let pending = reader.read();
			source.push({ type: "text-start", id: "t" });
			await nextChunk(pending);

			pending = reader.read();
			source.push({ type: "text-delta", id: "t", delta: "hello <img\n" });
			expect(await nextChunk(pending)).toEqual({ type: "text-delta", id: "t", delta: "hello " });

			pending = reader.read();
			source.push({ type: "text-delta", id: "t", delta: "src=x onerror=alert(1)\n" });
			await expectQuiet(pending);
			source.push({ type: "text-delta", id: "t", delta: ">ok\nnext" });
			expect(await nextChunk(pending)).toEqual({ type: "text-delta", id: "t", delta: "ok\nnext" });
		});

		it("holds an unfinished link over a line break and sends it removed", async () => {
			const source = manual();
			const reader = createSanitizingUIStream(source.stream).getReader();
			let pending = reader.read();
			source.push({ type: "text-start", id: "t" });
			await nextChunk(pending);

			pending = reader.read();
			source.push({ type: "text-delta", id: "t", delta: "see [click](javascript:alert(1)\n" });
			expect(await nextChunk(pending)).toEqual({ type: "text-delta", id: "t", delta: "see " });

			pending = reader.read();
			source.push({ type: "text-delta", id: "t", delta: ")\nafter" });
			expect(await nextChunk(pending)).toEqual({
				type: "text-delta",
				id: "t",
				delta: "click\nafter",
			});
		});

		it("holds a definition over the line break between its label and its destination", async () => {
			const source = manual();
			const reader = createSanitizingUIStream(source.stream).getReader();
			let pending = reader.read();
			source.push({ type: "text-start", id: "t" });
			await nextChunk(pending);

			pending = reader.read();
			source.push({ type: "text-delta", id: "t", delta: "intro\n> [a]:\n" });
			expect(await nextChunk(pending)).toEqual({ type: "text-delta", id: "t", delta: "intro\n" });

			pending = reader.read();
			source.push({ type: "text-delta", id: "t", delta: "> javascript:alert(1)\nafter" });
			expect(await nextChunk(pending)).toEqual({ type: "text-delta", id: "t", delta: "\nafter" });
		});

		it("sends what it has before a chunk that is not text, and holds only what is unfinished", async () => {
			const toolInput = {
				type: "tool-input-start",
				toolCallId: "c1",
				toolName: "lookup",
			} as UIMessageChunk;
			const output = await run([
				{ type: "text-start", id: "t" },
				{ type: "text-delta", id: "t", delta: "abc" },
				PING,
				toolInput,
				{ type: "text-delta", id: "t", delta: " <b" },
				PING,
				{ type: "text-delta", id: "t", delta: ">bold" },
				{ type: "text-end", id: "t" },
			]);
			expect(output.map((chunk) => chunk.type)).toEqual([
				"text-start",
				"text-delta",
				"data-ping",
				"tool-input-start",
				"text-delta",
				"data-ping",
				"text-delta",
				"text-end",
			]);
			expect(textOf(output)).toBe("abc bold");
			expect((output[1] as { delta: string }).delta).toBe("abc");
			expect(output[2]).toBe(PING);
			expect(output[3]).toBe(toolInput);
			expect((output[4] as { delta: string }).delta).toBe(" ");
		});
	});

	describe("chunks that are not text", () => {
		it("passes tool parts, data parts and step markers through in order, untouched", async () => {
			const others: UIMessageChunk[] = [
				{ type: "start", messageId: "m1" },
				{ type: "start-step" },
				{ type: "tool-input-start", toolCallId: "c1", toolName: "lookup" },
				{ type: "tool-input-delta", toolCallId: "c1", inputTextDelta: '{"q":"<script>"}' },
				{ type: "tool-input-available", toolCallId: "c1", toolName: "lookup", input: { q: "<b>" } },
				{ type: "tool-output-available", toolCallId: "c1", output: "<script>x</script>" },
				{ type: "data-progress", data: { note: "<b>x</b>" } } as UIMessageChunk,
				{ type: "source-url", sourceId: "s1", url: "javascript:alert(1)" },
				{ type: "error", errorText: "<b>boom</b>" },
				{ type: "message-metadata", messageMetadata: { a: 1 } },
				{ type: "finish-step" },
				{ type: "finish" },
			];
			const output = await run(others);
			expect(output).toHaveLength(others.length);
			others.forEach((chunk, index) => {
				expect(output[index], `chunk ${index}`).toBe(chunk);
			});
		});

		it("keeps the order of parts that interleave with text", async () => {
			const output = await run([
				{ type: "text-start", id: "t" },
				{ type: "text-delta", id: "t", delta: "abc" },
				{ type: "data-x", data: 1 } as UIMessageChunk,
				{ type: "text-end", id: "t" },
				{ type: "tool-output-available", toolCallId: "c", output: 1 },
			]);
			expect(output.map((chunk) => chunk.type)).toEqual([
				"text-start",
				"text-delta",
				"data-x",
				"text-end",
				"tool-output-available",
			]);
		});

		it("keeps provider metadata, citations and ids on the text markers", async () => {
			const start = {
				type: "text-start",
				id: "t",
				providerMetadata: { openai: { itemId: "i1" } },
			} as UIMessageChunk;
			const end = {
				type: "text-end",
				id: "t",
				providerMetadata: { openai: { done: true } },
				citations: [{ type: "url", url: "https://e.com" }],
			} as unknown as UIMessageChunk;
			const output = await run([start, { type: "text-delta", id: "t", delta: "x" }, end]);
			expect(output[0]).toEqual(start);
			expect(output.at(-1)).toEqual(end);
		});

		it("keeps the provider metadata of a delta on the text it sends", async () => {
			const output = await run([
				{ type: "text-start", id: "t" },
				{
					type: "text-delta",
					id: "t",
					delta: "hello\n",
					providerMetadata: { anthropic: { index: 3 } },
				},
				{ type: "text-end", id: "t" },
			]);
			expect(output[1]).toEqual({
				type: "text-delta",
				id: "t",
				delta: "hello\n",
				providerMetadata: { anthropic: { index: 3 } },
			});
		});

		it("keeps the last metadata of the deltas it merges, as a client reading the stream would", async () => {
			const output = await run([
				{ type: "text-start", id: "t" },
				{ type: "text-delta", id: "t", delta: "a", providerMetadata: { p: { n: 1 } } },
				{ type: "text-delta", id: "t", delta: "b", providerMetadata: { p: { n: 2 } } },
				{ type: "text-delta", id: "t", delta: "c" },
				{ type: "text-end", id: "t" },
			]);
			const deltas = output.filter((chunk) => chunk.type === "text-delta");
			expect(textOf(output)).toBe("abc");
			expect(deltas).toHaveLength(1);
			expect(deltas[0]).toMatchObject({ providerMetadata: { p: { n: 2 } } });
		});

		it("sends metadata that has no text to ride on as an empty delta at the end of the part", async () => {
			const output = await run([
				{ type: "text-start", id: "t" },
				{ type: "text-delta", id: "t", delta: "", providerMetadata: { p: { k: 1 } } },
				{ type: "text-end", id: "t" },
			]);
			expect(output.map((chunk) => chunk.type)).toEqual(["text-start", "text-delta", "text-end"]);
			expect(output[1]).toEqual({
				type: "text-delta",
				id: "t",
				delta: "",
				providerMetadata: { p: { k: 1 } },
			});
		});

		it("sends a part that has no deltas as its two markers only", async () => {
			const output = await run(part([]));
			expect(output).toEqual([
				{ type: "text-start", id: "t" },
				{ type: "text-end", id: "t" },
			]);
		});

		it("sends a delta whose part never started, and drops one that carries no text", async () => {
			const output = await run([
				{ type: "text-delta", id: "orphan", delta: "<b>x</b>" },
				{ type: "text-delta", id: "orphan", delta: 5 } as unknown as UIMessageChunk,
				{ type: "text-end", id: "orphan" },
			]);
			expect(textOf(output, "orphan")).toBe("x");
			expect(output.map((chunk) => chunk.type)).toEqual(["text-delta", "text-end"]);
		});
	});

	describe("several parts", () => {
		it("sanitizes text parts that interleave, each in its own buffer", async () => {
			const output = await run([
				{ type: "text-start", id: "a" },
				{ type: "text-start", id: "b" },
				{ type: "text-delta", id: "a", delta: "1<scr" },
				{ type: "text-delta", id: "b", delta: "2[x](javas" },
				{ type: "text-delta", id: "a", delta: "ipt>evil()</script>3\n" },
				PING,
				{ type: "text-delta", id: "b", delta: "cript:alert(1))4\n" },
				{ type: "text-end", id: "a" },
				{ type: "text-end", id: "b" },
			]);
			expect(textOf(output, "a")).toBe("13\n");
			expect(textOf(output, "b")).toBe("2x4\n");
		});

		it("keeps a reasoning part and a text part with the same id apart, and sanitizes both", async () => {
			const output = await run([
				{ type: "reasoning-start", id: "x" },
				{ type: "text-start", id: "x" },
				{ type: "reasoning-delta", id: "x", delta: "think <scr" },
				{ type: "text-delta", id: "x", delta: "say [a](javas" },
				{ type: "reasoning-delta", id: "x", delta: "ipt>1</script>done" },
				{ type: "text-delta", id: "x", delta: "cript:alert(1))done" },
				{ type: "reasoning-end", id: "x" },
				{ type: "text-end", id: "x" },
			]);
			expect(textOf(output, "x", "reasoning-delta")).toBe("think done");
			expect(textOf(output, "x", "text-delta")).toBe("say adone");
			expect(output.filter((chunk) => chunk.type === "reasoning-end")).toHaveLength(1);
		});

		it("starts a part over when the same id starts again, sending what was left of the first", async () => {
			const output = await run([
				{ type: "text-start", id: "t" },
				{ type: "text-delta", id: "t", delta: "one <b" },
				{ type: "text-start", id: "t" },
				{ type: "text-delta", id: "t", delta: "two" },
				{ type: "text-end", id: "t" },
			]);
			expect(textOf(output)).toBe("one < btwo");
		});
	});

	describe("a limit on what is held back", () => {
		it("sends a tag that stays unfinished past 512 characters with its markup neutralized", async () => {
			const source = [
				{ type: "text-start", id: "t" },
				...Array.from({ length: 6 }, (_, index) =>
					index === 0
						? { type: "text-delta", id: "t", delta: `ok <x${"a".repeat(98)}` }
						: { type: "text-delta", id: "t", delta: "a".repeat(100) },
				),
			] as UIMessageChunk[];
			let controller!: ReadableStreamDefaultController<UIMessageChunk>;
			const stream = new ReadableStream<UIMessageChunk>({
				start(c) {
					controller = c;
					for (const chunk of source) c.enqueue(chunk);
				},
			});
			const reader = createSanitizingUIStream(stream).getReader();
			const first = await reader.read();
			expect(first.value).toEqual({ type: "text-start", id: "t" });
			const second = await reader.read();
			const text = (second.value as { delta: string }).delta;
			expect(text.startsWith("ok ")).toBe(true);
			expect(text).toContain("< x");
			expect(text).not.toMatch(/<\S/u);
			expect(text).toContain("a".repeat(98));
			controller.close();
		});

		it("cannot be used to smuggle a tag, a link or a definition behind a long unfinished prefix", async () => {
			const prefixes = ["<x ", "<x onclick", "[", "[a](java", "> [a]:", "<scr", "x](java"];
			const tails = [
				" onclick=alert(1)>t",
				"=alert(1)>t",
				"](javascript:alert(1))",
				"script:alert(1))",
				"]: javascript:alert(1)",
				"ipt>alert(1)</script>",
				" ",
			];
			for (const prefix of prefixes) {
				for (const tail of tails) {
					for (const pad of [0, 300, 600, 1100]) {
						const text = prefix + " ".repeat(pad) + tail;
						const output = textOf(await run(part(text.split(""))));
						expectNothingLeftToRemove(output, JSON.stringify(text).slice(0, 80));
						const cut = textOf(
							await run(part([text.slice(0, 10), text.slice(10)], { ping: true })),
						);
						expectNothingLeftToRemove(cut, JSON.stringify(text).slice(0, 80));
					}
				}
			}
		}, 60_000);

		it("never holds more than the limit while waiting for a construct to finish", async () => {
			let controller!: ReadableStreamDefaultController<UIMessageChunk>;
			const stream = new ReadableStream<UIMessageChunk>({
				start(c) {
					controller = c;
					c.enqueue({ type: "text-start", id: "t" });
					c.enqueue({ type: "text-delta", id: "t", delta: "<x" });
					for (let index = 0; index < 20; index++) {
						c.enqueue({ type: "text-delta", id: "t", delta: "b".repeat(100) });
					}
				},
			});
			const reader = createSanitizingUIStream(stream).getReader();
			await reader.read();
			let sent = 0;
			// 2,002 characters are in; with at most 512 held, more than 1,400 must already be out.
			while (sent < 1400) {
				const result = await reader.read();
				sent += (result.value as { delta: string }).delta.length;
			}
			expect(sent).toBeGreaterThanOrEqual(1400);
			controller.close();
		});
	});

	describe("surrogate pairs", () => {
		const wellFormed = (text: string): boolean =>
			!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text);

		it("never cuts a pair in two, at the 512-character mark or at a line break", async () => {
			for (const inside of [510, 511, 512]) {
				const text = `${"a".repeat(inside)}\u{1f600}${"b".repeat(20)}\n\u{1f600}\u{1f468}`;
				const output = await run(part(text.split("")));
				for (const chunk of output) {
					if (chunk.type === "text-delta") {
						expect(wellFormed(chunk.delta), `delta of ${chunk.delta.length} chars`).toBe(true);
					}
				}
				expect(textOf(output)).toBe(text);
			}
		});

		it("never cuts a pair in two when a line break or another chunk comes between the halves", async () => {
			const output = await run([
				{ type: "text-start", id: "t" },
				{ type: "text-delta", id: "t", delta: "x\n\ud83d" },
				PING,
				{ type: "text-delta", id: "t", delta: "\ude00y" },
				{ type: "text-end", id: "t" },
			]);
			for (const chunk of output) {
				if (chunk.type === "text-delta") expect(wellFormed(chunk.delta)).toBe(true);
			}
			expect(textOf(output)).toBe("x\n\u{1f600}y");
		});
	});

	describe("step boundaries", () => {
		const BOUNDARIES = ["finish-step", "reset-step", "finish", "abort"] as const;

		/** One part of `type` whose deltas are separated by a boundary chunk. */
		function across(
			boundary: (typeof BOUNDARIES)[number],
			deltas: readonly string[],
			kind: "text" | "reasoning" = "text",
		): UIMessageChunk[] {
			const chunks: UIMessageChunk[] = [{ type: `${kind}-start`, id: "t" } as UIMessageChunk];
			deltas.forEach((delta, index) => {
				if (index > 0) chunks.push({ type: boundary } as UIMessageChunk);
				chunks.push({ type: `${kind}-delta`, id: "t", delta } as UIMessageChunk);
			});
			chunks.push({ type: `${kind}-end`, id: "t" } as UIMessageChunk);
			return chunks;
		}

		it("does not let a delta after a step boundary finish a link whose start was sent", async () => {
			for (const boundary of BOUNDARIES) {
				const output = textOf(await run(across(boundary, ["[x](java", "script:alert(1))"])));
				expectNothingLeftToRemove(output, boundary);
			}
		});

		it("does not let a delta after a step boundary finish a tag whose start was sent", async () => {
			for (const boundary of BOUNDARIES) {
				const output = textOf(
					await run(across(boundary, ["ok <x title=a", " onclick=alert(1)>t"])),
				);
				expectNothingLeftToRemove(output, boundary);
				const definition = textOf(await run(across(boundary, ["[a]:", " javascript:alert(1)"])));
				expectNothingLeftToRemove(definition, boundary);
			}
		});

		it("leaves nothing to remove when a boundary falls at any position of the text", async () => {
			for (const boundary of ["finish-step", "reset-step"] as const) {
				for (const text of HOSTILE) {
					for (const deltas of twoWayCuts(text)) {
						const output = textOf(await run(across(boundary, deltas)));
						expectNothingLeftToRemove(output, `${boundary} ${JSON.stringify(deltas)}`);
					}
				}
			}
		}, 60_000);

		it("keeps settled harmless text intact at a step boundary", async () => {
			const output = textOf(
				await run(across("finish-step", ["see [docs](https://e.com) and a < b\n", "more"])),
			);
			expect(output).toBe("see [docs](https://e.com) and a < b\nmore");
		});

		it("treats a reasoning part like a text part at boundaries and at the 512-character limit", async () => {
			for (const boundary of BOUNDARIES) {
				const output = await run(across(boundary, ["[x](java", "script:alert(1))"], "reasoning"));
				expectNothingLeftToRemove(textOf(output, "t", "reasoning-delta"), boundary);
			}
			const long = await run([
				{ type: "reasoning-start", id: "r" },
				{ type: "reasoning-delta", id: "r", delta: `<x ${"a".repeat(510)}` },
				{ type: "reasoning-delta", id: "r", delta: " onclick=alert(1)>" },
				{ type: "reasoning-end", id: "r" },
			]);
			expectNothingLeftToRemove(textOf(long, "r", "reasoning-delta"), "512 limit");
			for (const deltas of twoWayCuts("[x](javascript:alert(1)) <img src=x onerror=alert(1)>")) {
				const output = await run(across("finish-step", deltas, "reasoning"));
				expectNothingLeftToRemove(textOf(output, "t", "reasoning-delta"), JSON.stringify(deltas));
			}
		});

		it("removes a finished dangerous construct that is still buffered when the stream aborts", async () => {
			const output = await run([
				{ type: "text-start", id: "t" },
				{ type: "text-delta", id: "t", delta: "[x](javascript:alert(1))" },
				{ type: "abort", reason: "user" },
			]);
			expect(output.map((chunk) => chunk.type)).toEqual(["text-start", "text-delta", "abort"]);
			expectNothingLeftToRemove(textOf(output), "abort");
			expect(textOf(output)).toBe("x");
		});
	});

	describe("half a surrogate pair at a boundary", () => {
		const isWellFormed = (text: string): boolean => text.isWellFormed();

		it("sends nothing after the chunk that ends the message", async () => {
			for (const ending of ["finish", "abort"] as const) {
				const output = await run([
					{ type: "text-start", id: "t" },
					{ type: "text-delta", id: "t", delta: "x\n\ud83d" },
					{ type: ending } as UIMessageChunk,
				]);
				const endAt = output.findIndex((chunk) => chunk.type === ending);
				expect(endAt, ending).toBe(output.length - 1);
				expect(textOf(output), ending).toBe("x\n\ufffd");
				expect(isWellFormed(textOf(output)), ending).toBe(true);
			}
		});

		it("sends held provider metadata before the chunk that ends the message", async () => {
			for (const ending of ["finish", "abort"] as const) {
				for (const delta of ["\ud83d", ""]) {
					const output = await run([
						{ type: "text-start", id: "t" },
						{ type: "text-delta", id: "t", delta, providerMetadata: { p: { k: 1 } } },
						{ type: ending } as UIMessageChunk,
					]);
					const endAt = output.findIndex((chunk) => chunk.type === ending);
					expect(endAt, `${ending} ${JSON.stringify(delta)}`).toBe(output.length - 1);
					const carrier = output.findIndex(
						(chunk) => chunk.type === "text-delta" && chunk.providerMetadata !== undefined,
					);
					expect(carrier, `${ending} ${JSON.stringify(delta)}`).toBeGreaterThan(-1);
					expect(carrier).toBeLessThan(endAt);
				}
			}
		});

		it("keeps a pair whole across a step boundary, and well formed when it never completes", async () => {
			for (const boundary of ["finish-step", "reset-step"] as const) {
				const completed = await run([
					{ type: "text-start", id: "t" },
					{ type: "text-delta", id: "t", delta: "x\n\ud83d" },
					{ type: boundary } as UIMessageChunk,
					{ type: "text-delta", id: "t", delta: "\ude00y" },
					{ type: "text-end", id: "t" },
				]);
				expect(textOf(completed), boundary).toBe("x\n\u{1f600}y");
				for (const chunk of completed) {
					if (chunk.type === "text-delta") expect(isWellFormed(chunk.delta), boundary).toBe(true);
				}
				const abandoned = await run([
					{ type: "text-start", id: "t" },
					{ type: "text-delta", id: "t", delta: "x\n\ud83d" },
					{ type: boundary } as UIMessageChunk,
				]);
				expect(isWellFormed(textOf(abandoned)), boundary).toBe(true);
				const restarted = await run([
					{ type: "text-start", id: "t" },
					{ type: "text-delta", id: "t", delta: "x\n\ud83d" },
					{ type: boundary } as UIMessageChunk,
					{ type: "text-end", id: "t" },
				]);
				expect(isWellFormed(textOf(restarted)), boundary).toBe(true);
			}
		});

		it("sends a half pair that the part ends on as a replacement character", async () => {
			const output = await run([
				{ type: "text-start", id: "t" },
				{ type: "text-delta", id: "t", delta: "a\ud83d" },
				{ type: "text-end", id: "t" },
			]);
			expect(textOf(output, "t")).toBe("a\ufffd");
		});
	});

	describe("many open parts", () => {
		it("holds text back for a bounded number of parts, and stays safe for the ones it lets go", async () => {
			const count = 300;
			const chunks: UIMessageChunk[] = [];
			for (let index = 0; index < count; index++) {
				chunks.push({ type: "text-start", id: `p${index}` });
				chunks.push({ type: "text-delta", id: `p${index}`, delta: "[x](java" });
			}
			const ends: UIMessageChunk[] = [];
			for (let index = 0; index < count; index++) {
				ends.push({ type: "text-delta", id: `p${index}`, delta: "script:alert(1))" });
				ends.push({ type: "text-end", id: `p${index}` });
			}
			const output = await run([...chunks, ...ends]);
			const firstEnd = output.findIndex((chunk) => chunk.type === "text-end");
			const early = output.slice(0, firstEnd).filter((chunk) => chunk.type === "text-delta");
			// Only a small, fixed number of parts may still be holding text when the ends arrive.
			expect(early.length).toBeGreaterThanOrEqual(count - 64);
			for (let index = 0; index < count; index++) {
				expectNothingLeftToRemove(textOf(output, `p${index}`), `part ${index}`);
			}
		});
	});

	describe("a stream that ends badly", () => {
		/** A source that hands over its chunks, then fails, so none of them is lost to the failure. */
		function failingSource(chunks: readonly UIMessageChunk[], error: unknown) {
			let index = 0;
			return new ReadableStream<UIMessageChunk>({
				pull(controller) {
					const chunk = chunks[index++];
					if (chunk === undefined) controller.error(error);
					else controller.enqueue(chunk);
				},
			});
		}

		it("sends the buffered text sanitized, then reports the same error", async () => {
			const boom = new Error("upstream failed");
			const reader = createSanitizingUIStream(
				failingSource(
					[
						{ type: "text-start", id: "t" },
						{ type: "text-delta", id: "t", delta: "<b>hi</b> [x](javascript:alert(1)) [y](java" },
					],
					boom,
				),
			).getReader();
			const seen: UIMessageChunk[] = [];
			let failure: unknown;
			try {
				for (;;) {
					const result = await reader.read();
					if (result.done) break;
					seen.push(result.value);
				}
			} catch (error) {
				failure = error;
			}
			expect(failure).toBe(boom);
			expect(textOf(seen)).toBe("hi x [y](java");
			expectNothingLeftToRemove(textOf(seen), "error");
		});

		it("sends the buffered text when the source closes before the part ends", async () => {
			const output = await run([
				{ type: "text-start", id: "t" },
				{ type: "text-delta", id: "t", delta: "<script>x</script>kept <b>" },
			]);
			expect(textOf(output)).toBe("kept ");
			expect(output.map((chunk) => chunk.type)).toEqual(["text-start", "text-delta"]);
		});

		it("sends everything buffered before an abort, an unfinished link neutralized", async () => {
			const output = await run([
				{ type: "text-start", id: "t" },
				{ type: "text-delta", id: "t", delta: "a [x](javas" },
				{ type: "abort", reason: "user" },
			]);
			expect(output.map((chunk) => chunk.type)).toEqual(["text-start", "text-delta", "abort"]);
			expect(textOf(output)).toBe("a &#91;x&#93;(javas");
		});

		it("sends everything buffered before the end of a step and of the message", async () => {
			const output = await run([
				{ type: "text-start", id: "t" },
				{ type: "text-delta", id: "t", delta: "a <b" },
				{ type: "finish-step" },
				{ type: "finish" },
			]);
			expect(output.map((chunk) => chunk.type)).toEqual([
				"text-start",
				"text-delta",
				"finish-step",
				"finish",
			]);
			expect(textOf(output)).toBe("a < b");
		});

		it("cancels the source with the reason it was cancelled with", async () => {
			const source = (() => {
				let cancelled: unknown;
				const stream = new ReadableStream<UIMessageChunk>({
					cancel(reason) {
						cancelled = reason;
					},
				});
				return { stream, reason: () => cancelled };
			})();
			const reader = createSanitizingUIStream(source.stream).getReader();
			const pending = reader.read();
			await reader.cancel("client left");
			expect((await pending).done).toBe(true);
			expect(source.reason()).toBe("client left");
		});

		it("reads nothing more from a source once it is cancelled", async () => {
			let pulls = 0;
			const stream = new ReadableStream<UIMessageChunk>({
				pull(controller) {
					pulls++;
					controller.enqueue({ type: "data-tick", data: pulls } as UIMessageChunk);
				},
			});
			const reader = createSanitizingUIStream(stream).getReader();
			await reader.read();
			await reader.cancel();
			const after = pulls;
			await new Promise((resolve) => setTimeout(resolve, 30));
			expect(pulls).toBe(after);
		});
	});

	describe("work and memory", () => {
		// Processor time of this test process, not time on the clock: the other test files that run at
		// the same time take turns on the processor, and on the clock their turns would count as well.
		async function time(deltas: readonly string[]): Promise<number> {
			const chunks = part(deltas);
			const started = process.cpuUsage();
			await run(chunks);
			const { user, system } = process.cpuUsage(started);
			return (user + system) / 1000;
		}

		const SHAPES: Record<string, string> = {
			plain: "a",
			"unfinished tags": "<x ",
			"open brackets": "[",
			"short lines": "\n",
			"unfinished tag per line": "<x\n",
			links: "[a](https://e.com) ",
			definitions: "[a]:\n",
			"brackets per line": "[\n",
			"closers per line": ">\n",
		};

		it("takes time proportional to the text when it comes one character at a time", async () => {
			for (const [name, unit] of Object.entries(SHAPES)) {
				// Four times the text: linear work takes about four times as long, quadratic sixteen.
				// The bound sits between them, so other load on the machine does not decide it.
				const small = unit.repeat(Math.ceil(15_000 / unit.length)).split("");
				const large = unit.repeat(Math.ceil(60_000 / unit.length)).split("");
				const smallTime = Math.min(await time(small), await time(small));
				const largeTime = Math.min(await time(large), await time(large));
				expect(
					largeTime,
					`${name}: ${smallTime.toFixed(0)} ms then ${largeTime.toFixed(0)} ms`,
				).toBeLessThan(Math.max(smallTime * 9, 600));
			}
		}, 120_000);

		it("takes time proportional to the text when it comes in one delta", async () => {
			for (const [name, unit] of Object.entries(SHAPES)) {
				const text = unit.repeat(Math.ceil(300_000 / unit.length));
				expect(await time([text]), name).toBeLessThan(8000);
			}
		}, 120_000);
	});
	describe("comparisons and unfinished tags in a stream", () => {
		const COMPARISONS = [
			"n<p のとき、続き。",
			"a<b かつ c",
			"a<b かつ c>d",
			"i<s かつ j<u のとき>終わり",
			"x<a\n次の行\nも残る",
			"a<<b かつ c",
			"a<b<i<u かつ",
			"if (a<b && c == 1) {\n  return d;\n}",
			"a </p のとき、続き。",
			"before <img",
			"a<b かつ <i>斜体</i> の後",
		];
		const TAGS = [
			"ok <img src=x onerror=alert(1)",
			"ok <img/onerror=alert(1)",
			"ok <img\nsrc=x\nonerror\n=\nalert(1)",
			'ok <img alt="x"onerror=alert(1)',
			"ok <img\tonerror \t= alert(1)>後",
			"a<b かつ onclick=alert(1)>後",
			"a<b かつ <img src=x onerror=alert(1)>後",
			"a<b かつ c <script>alert(1)</script>後",
			"a<b かつ [x](javascript:alert(1))後",
			"<<b <<img src=x onerror=alert(1)>>",
			"a<video autoplay muted>後",
			"[x](<a javascript:alert(1)>)",
			"[x](<data\t:text/html,x>)",
		];

		it("is safe at every split position, and keeps the text of comparisons", async () => {
			for (const text of [...COMPARISONS, ...TAGS]) {
				expectNothingLeftToRemove(value(text), JSON.stringify(text));
				for (const deltas of twoWayCuts(text)) {
					for (const ping of [true, false]) {
						const output = textOf(await run(part(deltas, { ping })));
						expectNothingLeftToRemove(output, JSON.stringify(deltas));
						if (COMPARISONS.includes(text)) {
							expect(output, JSON.stringify(deltas)).toBe(value(text));
						}
					}
				}
				const output = textOf(await run(part(text.split(""), { ping: true })));
				expectNothingLeftToRemove(output, JSON.stringify(text));
				if (COMPARISONS.includes(text)) expect(output, text).toBe(value(text));
			}
		}, 60_000);

		it("is safe at every step boundary, and keeps the text of comparisons", async () => {
			for (const text of [...COMPARISONS, ...TAGS]) {
				for (const [head, tail] of twoWayCuts(text) as [string, string][]) {
					const output = textOf(
						await run([
							{ type: "text-start", id: "t" },
							{ type: "text-delta", id: "t", delta: head },
							{ type: "finish-step" },
							{ type: "text-delta", id: "t", delta: tail },
							{ type: "text-end", id: "t" },
						]),
					);
					const context = JSON.stringify([head, tail]);
					expectNothingLeftToRemove(output, context);
					// A boundary turns every unfinished `<` into its reference; nothing else is lost. A
					// real tag cut by the boundary stays as inert text, so that case is left out here.
					if (COMPARISONS.includes(text) && !text.includes("<i>")) {
						expect(output.replaceAll("< ", "<"), context).toBe(text);
					}
				}
			}
		}, 60_000);

		it("keeps the text after a sign that stays unfinished past the 512-character limit", async () => {
			const text = `n<p のとき、${"続き。".repeat(300)}終わり`;
			const output = textOf(await run(part(text.split(""))));
			expect(output).toBe(text.replace("<", "< "));
		});

		it("removes an unfinished tag whose attributes arrive later in the stream", async () => {
			for (const deltas of [
				["ok <img", " ", "src=x", " onerror", "=", "alert(1)"],
				["ok <img\n", "src=x\n", "onerror\n", "=alert(1)\n"],
				["ok <img かつ\n", "続き\n", "onerror=alert(1)"],
			]) {
				for (const ping of [true, false]) {
					const output = textOf(await run(part(deltas, { ping })));
					expect(output, JSON.stringify(deltas)).toBe("ok ");
				}
			}
		});

		it("leaves attributes that arrive after the limit or a boundary as inert text", async () => {
			const late = " src=x onerror=alert(1)>後";
			const past = textOf(await run(part(["ok <img ", "あ".repeat(600), late])));
			expect(past).toBe(`ok < img ${"あ".repeat(600)}${late}`);
			const across = textOf(
				await run([
					{ type: "text-start", id: "t" },
					{ type: "text-delta", id: "t", delta: "ok <img " },
					{ type: "finish-step" },
					{ type: "text-delta", id: "t", delta: late },
					{ type: "text-end", id: "t" },
				]),
			);
			expect(across).toBe(`ok < img ${late}`);
		});

		it("takes time proportional to the text for runs of signs before element names", async () => {
			for (const unit of ["<a かつ ", "<b c>d ", "<b\n", "<a x ", "<<<<b ", "a<b == 1\n"]) {
				const text = unit.repeat(Math.ceil(60_000 / unit.length));
				const started = performance.now();
				const whole = await run(part([text]));
				const split = await run(part(text.split("")));
				expect(performance.now() - started, unit).toBeLessThan(8000);
				expectNothingLeftToRemove(textOf(whole), unit);
				expectNothingLeftToRemove(textOf(split), unit);
			}
		}, 60_000);
	});
});
