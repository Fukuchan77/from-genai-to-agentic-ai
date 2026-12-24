import { PlatformError } from "../../errors";

const BLOCK = 512;
const NAME_BYTES = 100;
// 11 octal digits fit the 12-byte size field (with its terminating NUL): 8 GiB - 1.
const MAX_SIZE = 0o77777777777;
// 7 octal digits fit the 8-byte uid and gid fields.
const MAX_OWNER_ID = 0o7777777;

/** Who owns the file once the archive is unpacked. */
export interface TarOwner {
	readonly uid: number;
	readonly gid: number;
}

const ROOT_OWNER: TarOwner = { uid: 0, gid: 0 };

const encoder = new TextEncoder();

function writeText(header: Uint8Array, offset: number, text: string): void {
	header.set(encoder.encode(text), offset);
}

/** A number as zero-padded octal digits filling `width - 1` bytes, then a NUL (the byte stays 0). */
function writeOctal(header: Uint8Array, offset: number, width: number, value: number): void {
	writeText(header, offset, value.toString(8).padStart(width - 1, "0"));
}

/**
 * A POSIX (ustar) archive holding one regular file, the shape Docker's `PUT /containers/{id}/archive`
 * takes to place an input file (003 C6, ADR-4: no `tar-stream`). The result is deterministic: the
 * owner is root unless one is given, the time is 0, the mode is 0644, and the device fields stay
 * empty (as for any non-device file). Only a plain file name is accepted — no directory
 * entries, no `prefix` field — because the caller names a file inside a fixed directory.
 */
export function createSingleFileTar(
	name: string,
	content: Uint8Array,
	owner: TarOwner = ROOT_OWNER,
): Uint8Array {
	const nameBytes = encoder.encode(name);
	if (nameBytes.length === 0 || name === "." || name === ".." || /[/\0]/.test(name)) {
		throw new RangeError("tar entry name must be a plain file name");
	}
	if (nameBytes.length > NAME_BYTES) {
		throw new RangeError(`tar entry name is longer than ${NAME_BYTES} bytes`);
	}
	if (content.length > MAX_SIZE) {
		throw new RangeError("tar entry is larger than 8 GiB");
	}
	for (const id of [owner.uid, owner.gid]) {
		if (!Number.isInteger(id) || id < 0 || id > MAX_OWNER_ID) {
			throw new RangeError("tar owner id is out of range");
		}
	}

	const padded = Math.ceil(content.length / BLOCK) * BLOCK;
	const archive = new Uint8Array(BLOCK + padded + 2 * BLOCK);
	const header = archive.subarray(0, BLOCK);

	header.set(nameBytes, 0);
	writeOctal(header, 100, 8, 0o644); // mode
	writeOctal(header, 108, 8, owner.uid);
	writeOctal(header, 116, 8, owner.gid);
	writeOctal(header, 124, 12, content.length); // size
	writeOctal(header, 136, 12, 0); // mtime
	header.fill(0x20, 148, 156); // the checksum counts as spaces while it is computed
	writeText(header, 156, "0"); // a regular file
	writeText(header, 257, "ustar\0"); // magic
	writeText(header, 263, "00"); // version

	let checksum = 0;
	for (const byte of header) checksum += byte;
	writeText(header, 148, `${checksum.toString(8).padStart(6, "0")}\0 `);

	archive.set(content, BLOCK);
	return archive;
}

const DEFAULT_MAX_EXTRACT_BYTES = 64 * 1024 * 1024;
const REGULAR_FILE_TYPES = new Set(["0", "\0"]);
const decoder = new TextDecoder();

export type TarRejection =
	| "empty"
	| "truncated"
	| "checksum"
	| "type"
	| "name"
	| "size"
	| "too-large"
	| "padding"
	| "multiple-entries";

// Fixed text: the archive comes from a container that ran generated code, so nothing from it
// (names, sizes) goes into a message.
const REJECTION_MESSAGES: Readonly<Record<TarRejection, string>> = {
	empty: "コンテナから取り出したアーカイブにファイルがありません。",
	truncated: "コンテナから取り出したアーカイブが途中で切れています。",
	checksum: "コンテナから取り出したアーカイブのヘッダーのチェックサムが一致しません。",
	type: "コンテナから取り出したアーカイブに通常のファイル以外のエントリがあります。",
	name: "コンテナから取り出したアーカイブのファイル名が要求した名前と一致しません。",
	size: "コンテナから取り出したアーカイブのサイズの欄が不正です。",
	"too-large": "コンテナから取り出したファイルが大きすぎます。",
	padding: "コンテナから取り出したアーカイブのファイル末尾の詰め物にデータがあります。",
	"multiple-entries": "コンテナから取り出したアーカイブに複数のエントリがあります。",
};

function reject(reason: TarRejection): never {
	throw new PlatformError("output-invalid", REJECTION_MESSAGES[reason], { reason });
}

function isZeroBlock(bytes: Uint8Array, start: number, end: number): boolean {
	for (let i = start; i < end; i += 1) if (bytes[i] !== 0) return false;
	return true;
}

/** An octal field: digits, optionally padded with spaces and NULs. Anything else is `undefined`. */
function readOctal(header: Uint8Array, start: number, length: number): number | undefined {
	const field = decoder.decode(header.subarray(start, start + length)).replace(/^ +/, "");
	const match = /^([0-7]+)[\0 ]*$/.exec(field);
	return match?.[1] === undefined ? undefined : Number.parseInt(match[1], 8);
}

function readText(header: Uint8Array, start: number, length: number): string {
	const field = header.subarray(start, start + length);
	const end = field.indexOf(0);
	return decoder.decode(end < 0 ? field : field.subarray(0, end));
}

/**
 * Reads the content of the one regular file in a tar archive that Docker returned for
 * `GET /containers/{id}/archive`. The archive is hostile input — the container ran generated code —
 * so everything but the exact expected shape is refused with an `output-invalid` error whose
 * `details.reason` says which rule failed: one USTAR header with a valid checksum, a regular-file
 * type, a name equal to `expectedName`, a size within `maxBytes` that the archive really holds, and
 * then only zero bytes. Links, directories, devices, PAX and GNU extension headers, a second entry
 * and anything after the end marker are rejected. The content is returned as a copy.
 */
export function extractSingleFileFromTar(
	archive: Uint8Array,
	expectedName: string,
	options: { readonly maxBytes?: number } = {},
): Uint8Array {
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_EXTRACT_BYTES;
	if (archive.length === 0) reject("empty");
	if (archive.length < BLOCK) reject("truncated");
	const header = archive.subarray(0, BLOCK);
	if (isZeroBlock(header, 0, BLOCK)) reject("empty");

	let sum = 0;
	for (let i = 0; i < BLOCK; i += 1) sum += i >= 148 && i < 156 ? 0x20 : (header[i] ?? 0);
	if (readOctal(header, 148, 8) !== sum) reject("checksum");

	if (!REGULAR_FILE_TYPES.has(String.fromCharCode(header[156] ?? 0))) reject("type");

	// A USTAR header splits a long name into a prefix and a name; other formats reuse those bytes.
	const hasPrefix = readText(header, 257, 6) === "ustar";
	const prefix = hasPrefix ? readText(header, 345, 155) : "";
	const name = readText(header, 0, NAME_BYTES);
	if ((prefix === "" ? name : `${prefix}/${name}`) !== expectedName) reject("name");

	const size = readOctal(header, 124, 12);
	if (size === undefined) reject("size");
	if (size > maxBytes) reject("too-large");

	const dataEnd = BLOCK + size;
	const paddedEnd = BLOCK + Math.ceil(size / BLOCK) * BLOCK;
	// Whole data blocks and at least one zero block must follow the header.
	if (archive.length < paddedEnd + BLOCK) reject("truncated");
	if (!isZeroBlock(archive, dataEnd, paddedEnd)) reject("padding");
	if (!isZeroBlock(archive, paddedEnd, archive.length)) reject("multiple-entries");
	return archive.slice(BLOCK, dataEnd);
}
