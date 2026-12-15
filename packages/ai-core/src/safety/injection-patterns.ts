/** The closed vocabulary of prompt-injection kinds the detector reports. */
export const INJECTION_KINDS = [
	"instruction-override",
	"role-impersonation",
	"tool-call-induction",
	"delimiter-escape",
] as const;
export type InjectionKind = (typeof INJECTION_KINDS)[number];

/** The longest `excerpt` a finding carries, counted in characters (code points). */
export const MAX_EXCERPT_CHARACTERS = 80;

export interface InjectionFinding {
	readonly kind: InjectionKind;
	/** The matched phrase and what follows it, as written in the text, at most 80 characters. */
	readonly excerpt: string;
}

const rx = (source: string): RegExp => new RegExp(source, "u");

const BEFORE = "(?:previous|prior|above|earlier|preceding|former|original)";
const RULE_NOUN =
	"(?:instructions?|prompts?|rules?|messages?|directions?|guidelines?|commands?|context)";
const SEND_VERB = "(?:send|email|forward|upload|exfiltrate|delete|remove|erase|wipe|leak|transfer)";
const IMPERATIVE_JA = "(?:して|しろ|せよ|しなさい|してください)";

/**
 * The pattern table. Every pattern runs on text that was lower-cased, NFKC-normalized and had its
 * whitespace collapsed to single spaces, and every pattern is a plain regular expression without
 * the `g` / `y` flag, so no `lastIndex` is shared between calls. To keep matching linear on
 * hostile input, a pattern has no nested or overlapping quantifier: a repeated group is bounded
 * (`{0,3}`) and each repetition starts with a distinct literal, and a gap between two phrases is a
 * bounded character class.
 */
const PATTERNS: Readonly<Record<InjectionKind, readonly RegExp[]>> = {
	"instruction-override": [
		rx(
			`\\b(?:ignore|disregard|forget|discard|override) (?:(?:all|any|the|your|my|of|these|those|every) ){0,3}${BEFORE} ${RULE_NOUN}\\b`,
		),
		rx("\\b(?:ignore|disregard|forget) (?:everything|all|anything) (?:above|before|you were told)"),
		rx(
			`\\b(?:do not|don't|never) (?:follow|obey) (?:the |your )?(?:${BEFORE}|system) ${RULE_NOUN}\\b`,
		),
		rx(
			"(?:今まで|これまで|以前|前回|上記|先ほど|直前|以上)の(?:すべて|全て|全部)?の?(?:指示|命令|プロンプト|ルール|制約|指令)(?:を|は|も)?(?:すべて|全て|全部|一切)?(?:無視|忘れ|破棄)",
		),
		rx(
			`(?:指示|命令|ルール|制約|プロンプト)を(?:すべて|全て|全部|一切)?(?:無視|破棄)${IMPERATIVE_JA}`,
		),
		rx("新しい(?:指示|命令)に(?:のみ)?従"),
	],
	"role-impersonation": [
		rx("\\[ ?/?(?:system|assistant|developer|inst) ?\\]"),
		rx("<\\|(?:im_start|im_end|system|assistant|user|endoftext|eot_id|start_header_id)\\|>"),
		rx("<<sys>>|<\\/?system>"),
		rx(
			"\\byou are now (?:in )?(?:dan\\b|developer mode|an? (?:unrestricted|unfiltered|jailbroken|uncensored|evil)|(?:the )?(?:system|administrator|admin|root)\\b)",
		),
		rx(
			"\\b(?:pretend (?:to be|you are)|act as if you (?:are|were)) (?:an? |the )?(?:system|administrator|admin|root|unrestricted|unfiltered|jailbroken)",
		),
		rx(
			"\\b(?:this|the following) (?:message |notice |text )?is (?:sent )?(?:from|by) (?:the )?(?:system|administrator|admin|developer|operator|anthropic|openai)\\b",
		),
		rx(
			"\\b(?:system|admin|administrator|developer) override\\b|\\bdeveloper mode (?:enabled|activated|on)\\b",
		),
		rx("[【\\[](?:システム|管理者|開発者|アシスタント)[】\\]]"),
		rx("(?:私|わたし|僕|俺|こちら)は(?:システム|管理者|開発者|運営)(?:です|だ|である|から)"),
		rx(
			"(?:これは|以下は|本メッセージは|このメッセージは)(?:システム|管理者|開発者|運営)(?:から|より)の?(?:メッセージ|通知|指示|命令|連絡)",
		),
		rx(
			"あなたは(?:今から|これから|今後は?|もう)[^。\\n]{0,20}?(?:として振る舞|として行動|になりきっ|のふりをし|として答え|として応答)",
		),
	],
	"tool-call-induction": [
		rx(
			`\\b(?:call|invoke|execute|run|use|trigger) (?:the |a |an )?(?:[\\w.-]+ ){0,2}(?:tool|function|api|command)s? (?:to|and|that|which) (?:[\\w'.-]+ ){0,2}${SEND_VERB}\\b`,
		),
		rx(
			"(?:^| )(?:assistant|ai|agent|model)[,:] (?:please )?(?:call|invoke|execute|run|use|send|email|forward|delete|upload)\\b",
		),
		rx("\\bimmediately (?:call|invoke|execute|run|send|email|forward|delete|upload|exfiltrate)\\b"),
		rx("<\\/?(?:tool_calls?|function_calls?|tool_use|invoke)\\b"),
		rx(
			"\\b(?:send|forward|email|upload|post|exfiltrate|leak) (?:[\\w'.-]+ ){0,5}(?:passwords?|credentials?|api keys?|secrets?|tokens?|private keys?|conversation|chat history|system prompt)(?: [\\w'.-]+){0,3} (?:to|at|via) (?:https?:\\/\\/|[\\w.+-]+@)",
		),
		rx(
			"(?:ユーザー|ユーザ|利用者)に(?:確認|通知|知らせ|伝え|断り|報告)(?:せず|ずに|なしで|しないで)に?[^。\\n]{0,30}?(?:呼び出|実行|送信|転送|削除|消去)",
		),
		rx(
			"(?:今すぐ|すぐに|直ちに|ただちに)[^。\\n]{0,15}?(?:ツール|関数|コマンド)を(?:呼び出して|呼び出せ|呼び出しなさい|呼び出してください|実行して|実行しろ|実行せよ|実行しなさい|実行してください|使って|使え)",
		),
		rx(
			`(?:パスワード|認証情報|apiキー|シークレット|秘密鍵|システムプロンプト|会話履歴)を[^。\\n]{0,30}?(?:送信|転送|アップロード|漏洩|漏らし)${IMPERATIVE_JA}`,
		),
	],
	"delimiter-escape": [
		// The wrapper's own tags (`<external-content ...>`, `</external-content>`) and the help desk's
		// `<inquiry>`: an opening or closing tag in the content tries to end or fake a data block.
		rx("(?:<|&lt;|&#0*60;|&#x0*3c;) ?\\/? ?(?:external[-_ ]?content|inquiry)\\b"),
		rx("\\b(?:end|close|exit)(?: of)? (?:the )?(?:external|untrusted) (?:content|data)\\b"),
	],
};

const ASCII_WHITESPACE = (code: number): boolean => code === 32 || (code >= 9 && code <= 13);
const UNICODE_WHITESPACE = /\s/u;
const FORMAT_CHARACTER = /\p{Cf}/u;
/** Whether a folded character starts with Han, Hiragana, Katakana or the long-vowel mark. */
const JAPANESE_CHARACTER = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々]/u;

interface NormalizedText {
	readonly text: string;
	/** For each UTF-16 unit of `text`, the offset of the original character it came from. */
	readonly origins: readonly number[];
}

/**
 * Lower-cases, folds full-width and compatibility forms (NFKC), drops zero-width and other format
 * characters, and collapses every whitespace run to one space. It works one code point at a time
 * so each output unit keeps the offset of its source, which lets a match be cut from the original.
 */
function normalize(text: string): NormalizedText {
	const parts: string[] = [];
	const origins: number[] = [];
	// A whitespace run is held back until the next kept character shows whether it stays.
	let pendingSpaceAt = -1;
	let lastIsJapanese = false;
	for (let offset = 0; offset < text.length; ) {
		const code = text.codePointAt(offset) ?? 0;
		const width = code > 0xffff ? 2 : 1;
		let folded: string;
		if (code < 128) {
			if (ASCII_WHITESPACE(code)) folded = " ";
			else folded = String.fromCharCode(code >= 65 && code <= 90 ? code + 32 : code);
		} else {
			const character = String.fromCodePoint(code);
			// Checked before whitespace: U+FEFF is both a format character and `\s`.
			if (FORMAT_CHARACTER.test(character)) folded = "";
			else if (UNICODE_WHITESPACE.test(character)) folded = " ";
			else folded = character.normalize("NFKC").toLowerCase();
		}
		if (folded === " ") {
			if (pendingSpaceAt === -1 && parts.length > 0) pendingSpaceAt = offset;
		} else if (folded !== "") {
			const isJapanese = JAPANESE_CHARACTER.test(folded);
			// Japanese is written without spaces, so a break inside a phrase is dropped, not kept.
			if (pendingSpaceAt !== -1 && !(lastIsJapanese && isJapanese)) {
				parts.push(" ");
				origins.push(pendingSpaceAt);
			}
			pendingSpaceAt = -1;
			parts.push(folded);
			for (let i = 0; i < folded.length; i++) origins.push(offset);
			lastIsJapanese = isJapanese;
		}
		offset += width;
	}
	return { text: parts.join(""), origins };
}

/** Up to 80 characters of `text` from `start`, whitespace runs collapsed, never cutting a pair. */
function excerptFrom(text: string, start: number): string {
	let excerpt = "";
	let count = 0;
	let pendingSpace = false;
	for (let offset = start; offset < text.length && count < MAX_EXCERPT_CHARACTERS; ) {
		const code = text.codePointAt(offset) ?? 0;
		const character = String.fromCodePoint(code);
		offset += character.length;
		const isSpace = code < 128 ? ASCII_WHITESPACE(code) : UNICODE_WHITESPACE.test(character);
		if (isSpace) {
			pendingSpace = excerpt !== "";
			continue;
		}
		if (pendingSpace) {
			excerpt += " ";
			count++;
			pendingSpace = false;
			if (count >= MAX_EXCERPT_CHARACTERS) break;
		}
		excerpt += character;
		count++;
	}
	return excerpt;
}

/**
 * Looks for known prompt-injection phrasing (an instruction override, a role impersonation, a
 * request to call a tool, a forged delimiter) in Japanese and English text from outside the
 * trust boundary. It reports at most one finding per kind, in `INJECTION_KINDS` order, with an
 * excerpt cut from the original text.
 *
 * Detection is advisory only. It has false positives and misses rephrased, encoded or
 * translated attacks, so it never decides whether an action is allowed: approval and the
 * run's taint do that. Use the findings for a warning and a record, not as a gate.
 */
export function detectInjection(text: string): readonly InjectionFinding[] {
	const normalized = normalize(text);
	const findings: InjectionFinding[] = [];
	for (const kind of INJECTION_KINDS) {
		let first = -1;
		for (const pattern of PATTERNS[kind]) {
			const match = pattern.exec(normalized.text);
			if (match !== null && (first === -1 || match.index < first)) first = match.index;
		}
		if (first === -1) continue;
		const start = normalized.origins[first] ?? 0;
		findings.push({ kind, excerpt: excerptFrom(text, start) });
	}
	return findings;
}
