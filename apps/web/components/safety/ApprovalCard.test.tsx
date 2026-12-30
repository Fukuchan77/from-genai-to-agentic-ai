import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalCard } from "./ApprovalCard";

afterEach(cleanup);

describe("ApprovalCard", () => {
	it("renders tool name, read-only arguments, and default action labels without an editable textarea", () => {
		const onApprove = vi.fn();
		const onDeny = vi.fn();
		render(
			<ApprovalCard
				toolName="delete_file"
				displayArguments={'{\n  "path": "notes.txt"\n}'}
				onApprove={onApprove}
				onDeny={onDeny}
			/>,
		);

		expect(screen.getByText("delete_file")).toBeTruthy();
		expect(document.querySelector("[data-arguments]")?.textContent).toContain(
			'"path": "notes.txt"',
		);
		expect(screen.queryByRole("textbox")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "承認" }));
		fireEvent.click(screen.getByRole("button", { name: "却下" }));
		expect(onApprove).toHaveBeenCalledTimes(1);
		expect(onDeny).toHaveBeenCalledTimes(1);
	});

	it("supports custom labels and disables action buttons while pending", () => {
		render(
			<ApprovalCard
				toolName="write_file"
				pending
				labels={{ approve: "承認する", deny: "拒否する" }}
				onApprove={vi.fn()}
				onDeny={vi.fn()}
			/>,
		);

		expect((screen.getByRole("button", { name: "承認する" }) as HTMLButtonElement).disabled).toBe(
			true,
		);
		expect((screen.getByRole("button", { name: "拒否する" }) as HTMLButtonElement).disabled).toBe(
			true,
		);
	});

	it("replaces action buttons with an alert when denialText or errorText is set", () => {
		render(
			<ApprovalCard
				toolName="delete_file"
				denialText="ユーザーが拒否しました"
				onApprove={vi.fn()}
				onDeny={vi.fn()}
			/>,
		);

		expect(screen.getByText("ユーザーが拒否しました")).toBeTruthy();
		expect(screen.queryByRole("button")).toBeNull();
	});
});
