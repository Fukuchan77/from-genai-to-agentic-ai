import { describe, expect, it } from "vitest";
import {
	CREDENTIAL_KINDS,
	type CredentialKind,
	detectCredentialShapes,
	findCredentialSpans,
	REDACTION_MARKER,
	redactCredentialShapes,
} from "./credentials";

// Every value below is an obviously fake placeholder, assembled so that no secret scanner and no
// provider-specific rule matches this file.
const FAKE = {
	password: "Fake-Pw-0001",
	temporary: "Temp-Fake-0002",
	apiKey: ["sk", "fake", "0000000000000000"].join("-"),
	token: ["ghp", "FAKE0000000000000000000000000000000000"].join("_"),
};

function kinds(text: string): readonly CredentialKind[] {
	return detectCredentialShapes(text);
}

describe("detectCredentialShapes", () => {
	describe("plaintext passwords", () => {
		it.each([
			`パスワードは ${FAKE.password} です`,
			`パスワード：${FAKE.password}`,
			`パスワードは「${FAKE.password}」に変更しました`,
			`Your password is ${FAKE.password}.`,
			`password: ${FAKE.password}`,
			`PASSWORD=${FAKE.password}`,
		])("detects %s", (text) => {
			expect(kinds(text)).toEqual(["plaintext-password"]);
		});
	});

	describe("temporary passwords", () => {
		it.each([
			`仮パスワードは ${FAKE.temporary} です`,
			`仮パスワード: ${FAKE.temporary}`,
			`一時パスワード：${FAKE.temporary}`,
			`初期パスワードは「${FAKE.temporary}」です`,
			`Temporary password: ${FAKE.temporary}`,
			`one-time password = ${FAKE.temporary}`,
		])("detects %s as a temporary password only", (text) => {
			expect(kinds(text)).toEqual(["temporary-password"]);
		});
	});

	describe("API keys", () => {
		it.each([
			`APIキーは ${FAKE.apiKey} です`,
			`API キー: ${FAKE.apiKey}`,
			`api_key=${FAKE.apiKey}`,
			`こちらをお使いください: ${FAKE.apiKey}`,
			`AKIA${"FAKE0000FAKE0000".toUpperCase()}`,
		])("detects %s", (text) => {
			expect(kinds(text)).toEqual(["api-key"]);
		});
	});

	describe("access tokens", () => {
		it.each([
			`アクセストークンは ${FAKE.token} です`,
			`access_token: ${FAKE.token}`,
			`Authorization: Bearer ${FAKE.token.replace("ghp_", "tok_")}`,
			`token=${FAKE.token}`,
			`こちらをお使いください: ${FAKE.token}`,
			["eyJ" + "fakehead0000", "eyJ" + "fakebody0000", "fakesig0000"].join("."),
		])("detects %s", (text) => {
			expect(kinds(text)).toEqual(["access-token"]);
		});
	});

	it("detects a key or a token by its label alone when the value has no known prefix", () => {
		expect(kinds("APIキーは fake0000value0000 です")).toEqual(["api-key"]);
		expect(kinds("secret key = fake0000value0000")).toEqual(["api-key"]);
		expect(kinds("アクセストークンは fake0000value0000 です")).toEqual(["access-token"]);
		expect(kinds("access token: fake0000value0000")).toEqual(["access-token"]);
	});

	it("returns every kind found once, in a fixed order", () => {
		const text = `${FAKE.apiKey} と 仮パスワード: ${FAKE.temporary}、パスワードは ${FAKE.password}、${FAKE.token}、${FAKE.apiKey}`;
		expect(kinds(text)).toEqual([
			"plaintext-password",
			"temporary-password",
			"api-key",
			"access-token",
		]);
	});

	it("does not let a temporary password also count as a plain password", () => {
		expect(kinds(`仮パスワードは ${FAKE.temporary} です`)).not.toContain("plaintext-password");
	});

	describe("ordinary text", () => {
		it.each([
			"パスワードは設定画面の「アカウント」から変更できます。",
			"パスワードを忘れた場合は、ログイン画面の「再設定」を押してください。",
			"仮パスワードは管理者から別の連絡手段でお知らせします。",
			"パスワードは 8 文字以上にしてください。",
			"Password: required",
			"APIキーの発行は管理画面から申請してください。",
			"アクセストークンの有効期限は 1 時間です。",
			"トークン数の上限は 4000 です。",
			"VPN の接続手順: 1. アプリを起動する 2. サーバーを選ぶ",
			"パスワード: <ここに入力>",
			"パスワード: ********",
			"パスワードは https://id.example.com/reset から再設定してください。",
			"パスワードを https://portal.example.com で変更します。",
			"パスワードは case-sensitive です。",
			"The token is automatically refreshed every hour.",
			"API key is managed-by-the-admin-console",
			"",
		])("does not flag %s", (text) => {
			expect(kinds(text)).toEqual([]);
		});
	});

	it("never returns the value, only the kind names", () => {
		const text = `パスワードは ${FAKE.password}、APIキー: ${FAKE.apiKey}、${FAKE.token}`;
		const result = kinds(text);
		const serialized = JSON.stringify(result);
		for (const value of Object.values(FAKE)) expect(serialized).not.toContain(value);
		for (const kind of result) expect(CREDENTIAL_KINDS).toContain(kind);
	});

	it("is not confused by a very long line without a credential (no catastrophic backtracking)", () => {
		const started = Date.now();
		expect(kinds(`パスワード${"は ".repeat(20_000)}`)).toEqual([]);
		expect(kinds("a".repeat(200_000))).toEqual([]);
		expect(Date.now() - started).toBeLessThan(1_000);
	});
});

// One sample per shape the detector knows, including the texts it normalizes before matching.
const BEARER = `Authorization: Bearer ${FAKE.token.replace("ghp_", "tok_")}`;
const JWT = ["eyJ" + "fakehead0000", "eyJ" + "fakebody0000", "fakesig0000"].join(".");
const SAMPLES = [
	`パスワードは ${FAKE.password} です`,
	`password: ${FAKE.password}`,
	`仮パスワードは ${FAKE.temporary} です`,
	`Temporary password: ${FAKE.temporary}`,
	`APIキーは ${FAKE.apiKey} です`,
	`こちらをお使いください: ${FAKE.apiKey}`,
	`AKIA${"FAKE0000FAKE0000"}`,
	["AI", "za", "0123456789abcdefghijklmnopqrstuvwxyz"].join(""),
	`アクセストークンは ${FAKE.token} です`,
	`${FAKE.token}`,
	["gith", "ub_pat_", "FAKE000000000000000000000"].join(""),
	["xo", "xb-", "0000000000-fake"].join(""),
	BEARER,
	JWT,
	"APIキーは fake0000value0000 です",
	"secret key = fake0000value0000",
	"access token: fake0000value0000",
	// a rejected temporary-password match is normalized away before the password check
	`仮パスワードは required パスワード: ${FAKE.password}`,
	`パスワードは 仮パスワード: ${FAKE.temporary}`,
	`仮パスワード: ${FAKE.temporary}\nパスワード: ${FAKE.password}`,
] as const;

describe("redactCredentialShapes", () => {
	it("replaces only the matched value and keeps the label and the surrounding text", () => {
		expect(redactCredentialShapes(`パスワードは ${FAKE.password} です`)).toBe(
			`パスワードは ${REDACTION_MARKER} です`,
		);
		expect(redactCredentialShapes(`password: ${FAKE.password}`)).toBe(
			`password: ${REDACTION_MARKER}`,
		);
		expect(redactCredentialShapes(`パスワードは「${FAKE.password}」に変更しました`)).toBe(
			`パスワードは「${REDACTION_MARKER}」に変更しました`,
		);
		expect(redactCredentialShapes(`仮パスワード: ${FAKE.temporary} を使ってください`)).toBe(
			`仮パスワード: ${REDACTION_MARKER} を使ってください`,
		);
		expect(redactCredentialShapes(`こちら: ${FAKE.apiKey} です`)).toBe(
			`こちら: ${REDACTION_MARKER} です`,
		);
		expect(redactCredentialShapes(BEARER)).toBe(`Authorization: Bearer ${REDACTION_MARKER}`);
	});

	it("returns text without a credential shape unchanged", () => {
		for (const text of [
			"",
			"パスワードは設定画面の「アカウント」から変更できます。",
			"Password: required",
			"パスワード: ********",
			"VPN の接続手順: 1. アプリを起動する",
			"The token is automatically refreshed every hour.",
		]) {
			expect(redactCredentialShapes(text)).toBe(text);
		}
	});

	it.each(SAMPLES)("leaves nothing the detector recognizes in %s", (text) => {
		expect(detectCredentialShapes(text).length).toBeGreaterThan(0);
		const redacted = redactCredentialShapes(text);
		expect(redacted).toContain(REDACTION_MARKER);
		expect(detectCredentialShapes(redacted)).toEqual([]);
	});

	it("redacts every credential of a text with several, repeated and adjacent ones", () => {
		const text = [
			`パスワードは ${FAKE.password} です。`,
			`仮パスワード: ${FAKE.temporary}`,
			`${FAKE.apiKey} ${FAKE.apiKey}`,
			`${FAKE.token}${FAKE.token}`,
			`APIキー: ${FAKE.apiKey},アクセストークン: ${FAKE.token}`,
		].join("\n");
		const redacted = redactCredentialShapes(text);
		expect(detectCredentialShapes(redacted)).toEqual([]);
		for (const value of Object.values(FAKE)) expect(redacted).not.toContain(value);
		expect(redacted).toContain("パスワードは ");
		expect(redacted).toContain("アクセストークン: ");
	});

	it("maps every password back to its place among several temporary passwords", () => {
		const pairs = [1, 2, 3].map(
			(n) => `仮パスワード: ${FAKE.temporary}${n}\nパスワード: ${FAKE.password}${n}\n`,
		);
		const expected = [1, 2, 3].map(
			() => `仮パスワード: ${REDACTION_MARKER}\nパスワード: ${REDACTION_MARKER}\n`,
		);
		expect(redactCredentialShapes(pairs.join("さらに "))).toBe(expected.join("さらに "));
	});

	it("keeps a rejected temporary-password value and still redacts the password after it", () => {
		const redacted = redactCredentialShapes(`仮パスワードは required パスワード: ${FAKE.password}`);
		expect(redacted).toBe(`仮パスワードは required パスワード: ${REDACTION_MARKER}`);
	});

	it("redacts a password that follows a temporary password it was normalized around", () => {
		const text = `仮パスワード: ${FAKE.temporary}\nパスワード: ${FAKE.password}`;
		expect(redactCredentialShapes(text)).toBe(
			`仮パスワード: ${REDACTION_MARKER}\nパスワード: ${REDACTION_MARKER}`,
		);
	});

	it("repeats until a value that the first replacement uncovered is gone too", () => {
		// Replacing "requiredIDisID" leaves "temporary-password=", which then reads as a password.
		const text = "<a>パスワード=temporary-password=requiredIDisID";
		const redacted = redactCredentialShapes(text);
		expect(redacted).not.toContain("requiredIDisID");
		expect(detectCredentialShapes(redacted)).toEqual([]);
	});

	it("never removes a placeholder or a sentence that the detector accepts", () => {
		const text = "パスワード: <ここに入力> / パスワードは https://id.example.com/reset から";
		expect(redactCredentialShapes(text)).toBe(text);
	});

	it("is idempotent", () => {
		for (const text of SAMPLES) {
			const once = redactCredentialShapes(text);
			expect(redactCredentialShapes(once)).toBe(once);
		}
	});

	it("judges a value by a label that stands outside the text when one is given", () => {
		expect(redactCredentialShapes(FAKE.password)).toBe(FAKE.password);
		expect(redactCredentialShapes(FAKE.password, "password")).toBe(REDACTION_MARKER);
		expect(redactCredentialShapes(`${FAKE.password} y`, "my password")).toBe(
			`${REDACTION_MARKER} y`,
		);
		expect(redactCredentialShapes("required", "password")).toBe("required");
		// a credential in the label itself is not part of the value
		expect(redactCredentialShapes("hello", FAKE.apiKey)).toBe("hello");
	});

	it("stays linear in the text length", () => {
		const started = Date.now();
		redactCredentialShapes(`パスワード${"は ".repeat(20_000)}`);
		redactCredentialShapes("a".repeat(200_000));
		redactCredentialShapes(`${FAKE.apiKey} `.repeat(5_000));
		redactCredentialShapes(`パスワード: ${FAKE.password} `.repeat(5_000));
		redactCredentialShapes(
			`仮パスワード: ${FAKE.temporary} パスワード: ${FAKE.password} `.repeat(5_000),
		);
		expect(Date.now() - started).toBeLessThan(3_000);
	});

	it("leaves no credential in randomly assembled text", () => {
		let seed = 20_261_216;
		const next = (limit: number): number => {
			seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
			return seed % limit;
		};
		const glue = [
			" ",
			"\n",
			"、",
			": ",
			"は",
			"=",
			"「",
			"」",
			"",
			"  ",
			"仮",
			"パスワード",
			"Bearer ",
		];
		for (let round = 0; round < 400; round += 1) {
			const parts: string[] = [];
			for (let i = 0; i < 1 + next(7); i += 1) {
				parts.push(SAMPLES[next(SAMPLES.length)] ?? "", glue[next(glue.length)] ?? "");
			}
			const redacted = redactCredentialShapes(parts.join(""));
			expect(detectCredentialShapes(redacted)).toEqual([]);
		}
	});
});

describe("findCredentialSpans", () => {
	it("reports the offsets of the matched values in the original text", () => {
		const text = `仮パスワードは ${FAKE.temporary} です。パスワード: ${FAKE.password}`;
		const spans = findCredentialSpans(text);
		expect(spans.map((span) => [span.kind, text.slice(span.start, span.end)])).toEqual([
			["temporary-password", FAKE.temporary],
			["plaintext-password", FAKE.password],
		]);
	});
});
