import { describe, expect, it } from "vitest";
import { MODEL_CATALOG } from "../models/catalog";
import {
	SAFETY_REQUEST_LIMITS,
	safetyApprovalRequestSchema,
	safetyRunRequestSchema,
} from "./request-schema";

const MODEL_ID = Object.keys(MODEL_CATALOG)[0] as string;
const RUN = { prompt: "古いメモを削除して", modelId: MODEL_ID, readOnly: false };
const APPROVAL = { approvalId: "appr-1", approved: true };

type Schema = typeof safetyRunRequestSchema | typeof safetyApprovalRequestSchema;

/** Where the body was refused, and the unknown fields it was refused for. */
function refusal(schema: Schema, body: unknown): { paths: string[]; unknownKeys: string[] } {
	const result = schema.safeParse(body);
	expect(result.success).toBe(false);
	const issues = result.error?.issues ?? [];
	return {
		paths: [...new Set(issues.map((issue) => issue.path.join(".")))],
		unknownKeys: issues.flatMap((issue) => (issue.code === "unrecognized_keys" ? issue.keys : [])),
	};
}

it("fixes the limits of both bodies", () => {
	expect(SAFETY_REQUEST_LIMITS).toEqual({ promptMaxCharacters: 4_000, approvalIdMaxLength: 200 });
	expect(Object.isFrozen(SAFETY_REQUEST_LIMITS)).toBe(true);
});

describe("safetyRunRequestSchema", () => {
	it.each([true, false])("accepts a body with readOnly %s and keeps it as sent", (readOnly) => {
		expect(safetyRunRequestSchema.parse({ ...RUN, readOnly })).toEqual({ ...RUN, readOnly });
	});

	it.each(["prompt", "modelId", "readOnly"] as const)("requires %s", (field) => {
		const { [field]: _omitted, ...body } = RUN;
		expect(refusal(safetyRunRequestSchema, body).paths).toEqual([field]);
	});

	it.each([
		["runId", "run-1"],
		["messages", []],
		["approvals", []],
		["limits", { maxSteps: 1_000 }],
	])("rejects the unknown field %s", (field, value) => {
		expect(refusal(safetyRunRequestSchema, { ...RUN, [field]: value })).toEqual({
			paths: [""],
			unknownKeys: [field],
		});
	});

	it.each([
		["empty", ""],
		["only spaces", "  \n\t "],
		["only a full-width space", "　"],
		["not a string", 1],
	])("rejects a prompt that is %s", (_name, prompt) => {
		expect(refusal(safetyRunRequestSchema, { ...RUN, prompt }).paths).toEqual(["prompt"]);
	});

	it("counts characters, not UTF-16 units: 4000 emoji pass, 4001 fail", () => {
		const accepted = { ...RUN, prompt: "😀".repeat(4_000) };
		expect(safetyRunRequestSchema.safeParse(accepted).success).toBe(true);
		const refused = { ...RUN, prompt: "😀".repeat(4_001) };
		expect(refusal(safetyRunRequestSchema, refused).paths).toEqual(["prompt"]);
	});

	it("rejects a model that is not in the catalog", () => {
		expect(refusal(safetyRunRequestSchema, { ...RUN, modelId: "nope" }).paths).toEqual(["modelId"]);
	});

	it.each(["false", 0, null])("does not turn %j into a read-only flag", (readOnly) => {
		expect(refusal(safetyRunRequestSchema, { ...RUN, readOnly }).paths).toEqual(["readOnly"]);
	});
});

describe("safetyApprovalRequestSchema", () => {
	it.each([true, false])("accepts the answer %s and keeps it as sent", (approved) => {
		expect(safetyApprovalRequestSchema.parse({ ...APPROVAL, approved })).toEqual({
			...APPROVAL,
			approved,
		});
	});

	it.each(["approvalId", "approved"] as const)("requires %s", (field) => {
		const { [field]: _omitted, ...body } = APPROVAL;
		expect(refusal(safetyApprovalRequestSchema, body).paths).toEqual([field]);
	});

	it.each([
		["messages", []],
		["modelId", MODEL_ID],
		["usage", { totalTokens: 0 }],
		["input", { path: "other.md" }],
	])("rejects the unknown field %s", (field, value) => {
		expect(refusal(safetyApprovalRequestSchema, { ...APPROVAL, [field]: value })).toEqual({
			paths: [""],
			unknownKeys: [field],
		});
	});

	it("accepts an approval ID of 1 and 200 characters, not of 0 or 201", () => {
		for (const length of [1, 200]) {
			const body = { ...APPROVAL, approvalId: "a".repeat(length) };
			expect(safetyApprovalRequestSchema.safeParse(body).success, `${length}`).toBe(true);
		}
		for (const length of [0, 201]) {
			const body = { ...APPROVAL, approvalId: "a".repeat(length) };
			expect(refusal(safetyApprovalRequestSchema, body).paths, `${length}`).toEqual(["approvalId"]);
		}
	});

	it.each(["true", 1, null])("does not turn %j into an approval", (approved) => {
		expect(refusal(safetyApprovalRequestSchema, { ...APPROVAL, approved }).paths).toEqual([
			"approved",
		]);
	});
});
