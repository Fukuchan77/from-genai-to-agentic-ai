import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSingleFileTar, extractSingleFileFromTar } from "./tar";

const BLOCK = 512;
const text = (value: string) => new TextEncoder().encode(value);
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function field(archive: Uint8Array, start: number, length: number): string {
	return new TextDecoder().decode(archive.subarray(start, start + length)).replace(/\0.*$/s, "");
}

/** The header checksum: the sum of all 512 bytes with the checksum field counted as spaces. */
function expectedChecksum(header: Uint8Array): number {
	let sum = 0;
	for (let i = 0; i < BLOCK; i += 1) sum += i >= 148 && i < 156 ? 0x20 : (header[i] ?? 0);
	return sum;
}

describe("createSingleFileTar", () => {
	// The reference values below were produced by Python's `tarfile` (USTAR format, mtime 0,
	// uid/gid 0, mode 0644): an independent implementation of the same format.
	it.each([
		[
			"data.csv",
			text("a,b\n1,2\n"),
			1024,
			"038342f1b009abb0f78eecb3d5514685763741a42d411a84dfeee9bea971bb45",
		],
		[
			"empty.txt",
			new Uint8Array(),
			512,
			"46e46b167f5018a400d855f8f981d2b29cafd408070a3b7e65eed0c234c713df",
		],
		[
			"日本語.csv",
			text("名前\n"),
			1024,
			"b504320d7c88a4540f0aac472be90d0e461ac88c1502796415d7ec1674f74cea",
		],
		[
			"big.bin",
			Uint8Array.from({ length: 768 }, (_, i) => i % 256),
			1536,
			"fbe0500388aba65e3e767903b155f748c0fb5886bfa7ee91c95f441e21b02023",
		],
	])("matches Python's tarfile byte for byte for %s", (name, bytes, length, hash) => {
		const archive = createSingleFileTar(name, bytes);

		expect(archive.length).toBe(length + 2 * BLOCK);
		expect(sha256(archive.subarray(0, length))).toBe(hash);
	});

	it("writes a 512-byte header with the name, an octal size, a valid checksum and the ustar magic", () => {
		const archive = createSingleFileTar("data.csv", text("a,b\n1,2\n"));
		const header = archive.subarray(0, BLOCK);

		expect(field(archive, 0, 100)).toBe("data.csv");
		expect(field(archive, 124, 12)).toBe("00000000010"); // 8 bytes, in octal
		expect(field(archive, 257, 6)).toBe("ustar");
		expect(field(archive, 263, 2)).toBe("00");
		expect(String.fromCharCode(header[156] ?? 0)).toBe("0"); // a regular file
		expect(Number.parseInt(field(archive, 148, 8).trim(), 8)).toBe(expectedChecksum(header));
	});

	it("writes the owner it is given, and root when it is given none", () => {
		const owned = createSingleFileTar("a.txt", text("x"), { uid: 10001, gid: 10002 });
		const header = owned.subarray(0, BLOCK);

		expect(Number.parseInt(field(owned, 108, 8), 8)).toBe(10001);
		expect(Number.parseInt(field(owned, 116, 8), 8)).toBe(10002);
		expect(Number.parseInt(field(owned, 148, 8).trim(), 8)).toBe(expectedChecksum(header));
		const plain = createSingleFileTar("a.txt", text("x"));
		expect([field(plain, 108, 8), field(plain, 116, 8)]).toEqual(["0000000", "0000000"]);
	});

	it.each([-1, 1.5, Number.NaN, 0o10000000])("refuses %s as an owner id", (id) => {
		expect(() => createSingleFileTar("a", text("x"), { uid: id, gid: 0 })).toThrow(RangeError);
		expect(() => createSingleFileTar("a", text("x"), { uid: 0, gid: id })).toThrow(RangeError);
	});

	it("puts the content right after the header and pads it to a whole block", () => {
		const content = text("hello");
		const archive = createSingleFileTar("a.txt", content);

		expect(archive.subarray(BLOCK, BLOCK + 5)).toEqual(content);
		expect(archive.subarray(BLOCK + 5, 2 * BLOCK).every((byte) => byte === 0)).toBe(true);
	});

	it("adds no padding block when the content is exactly one block, and one more block for 513 bytes", () => {
		expect(createSingleFileTar("a", new Uint8Array(512)).length).toBe(BLOCK + 512 + 2 * BLOCK);
		expect(createSingleFileTar("a", new Uint8Array(513)).length).toBe(BLOCK + 1024 + 2 * BLOCK);
	});

	it("ends with two zero blocks", () => {
		const archive = createSingleFileTar("a.txt", text("x"));

		expect(archive.subarray(archive.length - 2 * BLOCK).every((byte) => byte === 0)).toBe(true);
	});

	it("is deterministic: the same input gives the same bytes", () => {
		expect(createSingleFileTar("a.txt", text("x"))).toEqual(
			createSingleFileTar("a.txt", text("x")),
		);
	});

	it("accepts a name of exactly 100 bytes and rejects 101", () => {
		expect(() => createSingleFileTar("a".repeat(100), text("x"))).not.toThrow();
		expect(() => createSingleFileTar("a".repeat(101), text("x"))).toThrow(/100/);
	});

	it("counts the name length in UTF-8 bytes, not characters", () => {
		// 34 characters of 3 bytes each = 102 bytes.
		expect(() => createSingleFileTar("あ".repeat(34), text("x"))).toThrow(/100/);
		expect(() => createSingleFileTar("あ".repeat(33), text("x"))).not.toThrow();
	});

	it.each([
		["an empty name", ""],
		["a path separator", "dir/file.csv"],
		["a parent reference", ".."],
		["a current-directory reference", "."],
		["a NUL byte", "a\0b.csv"],
	])("rejects %s", (_label, name) => {
		expect(() => createSingleFileTar(name, text("x"))).toThrow(RangeError);
	});
});

// Hostile-input tests build the archives by hand, with their own header writer, so that they do
// not depend on how `createSingleFileTar` lays out a header.
interface HeaderFields {
	readonly name?: string;
	readonly size?: number | string;
	readonly type?: string;
	readonly prefix?: string;
	readonly magic?: string;
	/** `undefined` computes the correct checksum; a string is written as is. */
	readonly checksum?: string;
}

function rawHeader(fields: HeaderFields = {}): Uint8Array {
	const header = new Uint8Array(BLOCK);
	const put = (offset: number, value: string) =>
		header.set(new TextEncoder().encode(value), offset);
	const octal = (value: number, digits: number) => value.toString(8).padStart(digits, "0");
	put(0, fields.name ?? "out.bin");
	put(100, "0000644\0");
	put(108, "0000000\0");
	put(116, "0000000\0");
	const size = fields.size ?? 0;
	put(124, typeof size === "number" ? `${octal(size, 11)}\0` : size);
	put(136, "00000000000\0");
	header.fill(0x20, 148, 156);
	put(156, fields.type ?? "0");
	put(257, fields.magic ?? "ustar\0");
	put(263, "00");
	if (fields.prefix) put(345, fields.prefix);
	if (fields.checksum === undefined) {
		let sum = 0;
		for (const byte of header) sum += byte;
		put(148, `${octal(sum, 6)}\0 `);
	} else {
		put(148, fields.checksum);
	}
	return header;
}

function entry(fields: HeaderFields, content: Uint8Array = new Uint8Array()): Uint8Array {
	const padded = new Uint8Array(Math.ceil(content.length / BLOCK) * BLOCK);
	padded.set(content);
	return concatBytes(rawHeader({ size: content.length, ...fields }), padded);
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

const END = new Uint8Array(2 * BLOCK);

function rejection(action: () => unknown): { code: unknown; reason: unknown; message: string } {
	try {
		action();
	} catch (error) {
		const failure = error as { code?: unknown; details?: { reason?: unknown }; message: string };
		return { code: failure.code, reason: failure.details?.reason, message: failure.message };
	}
	throw new Error("expected the call to throw");
}

describe("extractSingleFileFromTar", () => {
	it.each([
		["an empty file", new Uint8Array()],
		["one byte", text("x")],
		["511 bytes", new Uint8Array(511).fill(1)],
		["exactly one block", new Uint8Array(512).fill(2)],
		["513 bytes", new Uint8Array(513).fill(3)],
		["binary data with NUL bytes", Uint8Array.from({ length: 1500 }, (_, i) => i % 256)],
	])("returns the content of a one-file archive (%s)", (_label, content) => {
		const archive = createSingleFileTar("repo.bundle", content);

		expect(extractSingleFileFromTar(archive, "repo.bundle")).toEqual(content);
	});

	it("accepts a non-ASCII name that matches", () => {
		const archive = createSingleFileTar("日本語.bundle", text("x"));

		expect(extractSingleFileFromTar(archive, "日本語.bundle")).toEqual(text("x"));
	});

	it("accepts the old regular-file type flag (NUL) and a single terminating zero block", () => {
		const archive = concatBytes(entry({ type: "\0" }, text("hi")), new Uint8Array(BLOCK));

		expect(extractSingleFileFromTar(archive, "out.bin")).toEqual(text("hi"));
	});

	it("returns a copy, not a view of the archive", () => {
		const archive = createSingleFileTar("a.bin", text("abc"));
		const content = extractSingleFileFromTar(archive, "a.bin");

		archive.fill(0);

		expect(content).toEqual(text("abc"));
	});

	it("accepts a content of exactly maxBytes and rejects one byte more", () => {
		const archive = createSingleFileTar("a.bin", new Uint8Array(10));

		expect(extractSingleFileFromTar(archive, "a.bin", { maxBytes: 10 }).length).toBe(10);
		expect(
			rejection(() => extractSingleFileFromTar(archive, "a.bin", { maxBytes: 9 })),
		).toMatchObject({ code: "output-invalid", reason: "too-large" });
	});

	describe("a truncated or empty archive", () => {
		const good = createSingleFileTar("out.bin", new Uint8Array(700).fill(9));

		it.each([
			["no bytes", good.subarray(0, 0), "empty"],
			["only a zero block", new Uint8Array(BLOCK), "empty"],
			["only the end marker", END, "empty"],
			["a header cut short", good.subarray(0, 300), "truncated"],
			["a header and no content", good.subarray(0, BLOCK), "truncated"],
			["content cut in the middle", good.subarray(0, BLOCK + 300), "truncated"],
			["padding cut short", good.subarray(0, BLOCK + 1000), "truncated"],
			["no end marker after the content", good.subarray(0, BLOCK + 1024), "truncated"],
			["an end marker cut short", good.subarray(0, BLOCK + 1024 + 100), "truncated"],
		])("rejects %s", (_label, archive, reason) => {
			expect(rejection(() => extractSingleFileFromTar(archive, "out.bin"))).toMatchObject({
				code: "output-invalid",
				reason,
			});
		});

		it("rejects a size that claims far more than the archive holds, without reading past it", () => {
			const archive = concatBytes(rawHeader({ size: 0o77777777777 }), END);

			expect(rejection(() => extractSingleFileFromTar(archive, "out.bin"))).toMatchObject({
				code: "output-invalid",
				reason: "too-large",
			});
			expect(
				rejection(() => extractSingleFileFromTar(archive, "out.bin", { maxBytes: 2 ** 40 })),
			).toMatchObject({ reason: "truncated" });
		});
	});

	describe("a damaged header", () => {
		it("rejects a checksum that does not match the header", () => {
			const archive = createSingleFileTar("out.bin", text("x"));
			archive[140] = (archive[140] ?? 0) + 1; // the mtime field, which the checksum covers

			expect(rejection(() => extractSingleFileFromTar(archive, "out.bin"))).toMatchObject({
				code: "output-invalid",
				reason: "checksum",
			});
		});

		it.each([
			["blank", "        "],
			["not octal", "zzzzzz\0 "],
			["wrong value", "000001\0 "],
		])("rejects a checksum field that is %s", (_label, checksum) => {
			const archive = concatBytes(entry({ checksum }, text("x")), END);

			expect(rejection(() => extractSingleFileFromTar(archive, "out.bin"))).toMatchObject({
				reason: "checksum",
			});
		});

		it.each([
			["a non-octal digit", "0000000009\0\0"],
			["a letter", "0000000x001\0"],
			["a negative sign", "-0000000001\0"],
			["blank", "\0\0\0\0\0\0\0\0\0\0\0\0"],
		])("rejects a size field with %s", (_label, size) => {
			const archive = concatBytes(entry({ size }, new Uint8Array()), END);

			expect(rejection(() => extractSingleFileFromTar(archive, "out.bin"))).toMatchObject({
				code: "output-invalid",
				reason: "size",
			});
		});

		it("rejects a base-256 size field", () => {
			const header = rawHeader({ checksum: "        " });
			header[124] = 0x80;
			header[135] = 1;
			let sum = 0;
			for (const byte of header) sum += byte;
			header.set(text(`${sum.toString(8).padStart(6, "0")}\0 `), 148);

			expect(
				rejection(() =>
					extractSingleFileFromTar(concatBytes(header, new Uint8Array(BLOCK), END), "out.bin"),
				),
			).toMatchObject({ reason: "size" });
		});
	});

	describe("a name that is not the one asked for", () => {
		it.each([
			["a different name", "other.bin"],
			["a name with a ./ prefix", "./out.bin"],
			["a name inside a directory", "dir/out.bin"],
			["a name with a different case", "OUT.BIN"],
			["a shorter name", "out.bi"],
			["a longer name", "out.bin2"],
			["an absolute name", "/out.bin"],
			["a parent reference", "../out.bin"],
		])("rejects %s", (_label, name) => {
			const archive = concatBytes(entry({ name }, text("x")), END);

			expect(rejection(() => extractSingleFileFromTar(archive, "out.bin"))).toMatchObject({
				code: "output-invalid",
				reason: "name",
			});
		});

		it("counts the ustar prefix as part of the name", () => {
			const archive = concatBytes(entry({ name: "out.bin", prefix: "etc" }, text("x")), END);

			expect(rejection(() => extractSingleFileFromTar(archive, "out.bin"))).toMatchObject({
				reason: "name",
			});
		});

		it("does not read a prefix from a header that is not ustar", () => {
			const archive = concatBytes(
				entry({ prefix: "atime-bytes", magic: "\0\0\0\0\0\0" }, text("x")),
				END,
			);

			expect(extractSingleFileFromTar(archive, "out.bin")).toEqual(text("x"));
		});

		it("does not repeat the archive's own name in the error message", () => {
			const archive = concatBytes(entry({ name: "secret-token-1234" }, text("x")), END);

			const failure = rejection(() => extractSingleFileFromTar(archive, "out.bin"));

			expect(failure.message).not.toContain("secret-token-1234");
		});
	});

	describe("more than one entry", () => {
		it("rejects two entries that both carry the asked-for name", () => {
			const archive = concatBytes(entry({}, text("first")), entry({}, text("second")), END);

			expect(rejection(() => extractSingleFileFromTar(archive, "out.bin"))).toMatchObject({
				code: "output-invalid",
				reason: "multiple-entries",
			});
		});

		it("rejects a second entry with another name", () => {
			const archive = concatBytes(
				entry({}, text("first")),
				entry({ name: "evil" }, text("x")),
				END,
			);

			expect(rejection(() => extractSingleFileFromTar(archive, "out.bin"))).toMatchObject({
				reason: "multiple-entries",
			});
		});

		it("rejects a second entry that is a directory or a link", () => {
			for (const type of ["5", "2", "1"]) {
				const archive = concatBytes(entry({}, text("first")), entry({ type, name: "d" }), END);

				expect(rejection(() => extractSingleFileFromTar(archive, "out.bin"))).toMatchObject({
					reason: "multiple-entries",
				});
			}
		});

		it("rejects data hidden after a zero block", () => {
			const archive = concatBytes(
				entry({}, text("first")),
				new Uint8Array(BLOCK),
				entry({}, text("hidden")),
				END,
			);

			expect(rejection(() => extractSingleFileFromTar(archive, "out.bin"))).toMatchObject({
				reason: "multiple-entries",
			});
		});

		it("rejects data hidden in the padding after the content", () => {
			const archive = createSingleFileTar("out.bin", text("ab"));
			archive[BLOCK + 100] = 1;

			expect(rejection(() => extractSingleFileFromTar(archive, "out.bin"))).toMatchObject({
				code: "output-invalid",
				reason: "padding",
			});
		});

		it("rejects a stray byte in the trailing zero padding", () => {
			const archive = concatBytes(entry({}, text("first")), END);
			archive[archive.length - 1] = 1;

			expect(rejection(() => extractSingleFileFromTar(archive, "out.bin"))).toMatchObject({
				reason: "multiple-entries",
			});
		});
	});

	describe("an entry that is not a regular file", () => {
		it.each([
			["a hard link", "1"],
			["a symbolic link", "2"],
			["a character device", "3"],
			["a block device", "4"],
			["a directory", "5"],
			["a FIFO", "6"],
			["a contiguous file", "7"],
			["a PAX extended header", "x"],
			["a PAX global header", "g"],
			["a GNU long-name header", "L"],
			["a GNU long-link header", "K"],
			["an unknown type", "Z"],
		])("rejects %s", (_label, type) => {
			// The entry carries the asked-for name and an empty or small body, as a hostile container would.
			const archive = concatBytes(
				entry({ type }, type === "x" || type === "L" ? text("path=out.bin\n") : new Uint8Array()),
				END,
			);

			expect(rejection(() => extractSingleFileFromTar(archive, "out.bin"))).toMatchObject({
				code: "output-invalid",
				reason: "type",
			});
		});

		it("rejects a PAX header that comes before a regular file with the right name", () => {
			const archive = concatBytes(
				entry({ type: "x", name: "PaxHeader/out.bin" }, text("19 path=out.bin\n")),
				entry({}, text("x")),
				END,
			);

			expect(rejection(() => extractSingleFileFromTar(archive, "out.bin"))).toMatchObject({
				reason: "type",
			});
		});
	});
});
