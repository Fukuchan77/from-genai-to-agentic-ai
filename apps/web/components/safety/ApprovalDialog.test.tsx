import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalDialog } from "./ApprovalDialog";

afterEach(cleanup);

function setup(overrides: Partial<Parameters<typeof ApprovalDialog>[0]> = {}) {
	const onApprove = vi.fn();
	const onDeny = vi.fn();
	const view = render(
		<ApprovalDialog
			open
			toolName="send_email"
			input={{ to: "a@example.test", subject: "件名" }}
			onApprove={onApprove}
			onDeny={onDeny}
			{...overrides}
		/>,
	);
	return { onApprove, onDeny, ...view };
}

describe("ApprovalDialog", () => {
	it("shows the tool name and the arguments that are about to run", () => {
		setup();

		const dialog = screen.getByRole("dialog");
		expect(dialog.textContent).toContain("send_email");
		expect(dialog.textContent).toContain('"to": "a@example.test"');
		expect(dialog.textContent).toContain('"subject": "件名"');
	});

	it("names the dialog and describes it for assistive technology", () => {
		setup();

		const dialog = screen.getByRole("dialog", { name: "ツールの実行を承認しますか" });
		expect(dialog.getAttribute("aria-describedby")).toBeTruthy();
	});

	it("renders nothing while closed", () => {
		setup({ open: false });

		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("renders the arguments as text, never as markup", () => {
		setup({ input: { html: '<img src=x onerror="alert(1)">' } });

		const dialog = screen.getByRole("dialog");
		expect(dialog.querySelector("img")).toBeNull();
		expect(dialog.textContent).toContain('<img src=x onerror=\\"alert(1)\\">');
	});

	it("calls only onApprove, once, when the approve button is clicked", () => {
		const { onApprove, onDeny } = setup();

		fireEvent.click(screen.getByRole("button", { name: "承認する" }));

		expect(onApprove).toHaveBeenCalledTimes(1);
		expect(onDeny).not.toHaveBeenCalled();
	});

	it("calls only onDeny, once, when the deny button is clicked", () => {
		const { onApprove, onDeny } = setup();

		fireEvent.click(screen.getByRole("button", { name: "拒否する" }));

		expect(onDeny).toHaveBeenCalledTimes(1);
		expect(onApprove).not.toHaveBeenCalled();
	});

	it("treats Escape as a denial", () => {
		const { onApprove, onDeny } = setup();

		fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

		expect(onDeny).toHaveBeenCalledTimes(1);
		expect(onApprove).not.toHaveBeenCalled();
	});

	it("treats the close button as a denial", () => {
		const { onApprove, onDeny } = setup();

		fireEvent.click(screen.getByRole("button", { name: "閉じる" }));

		expect(onDeny).toHaveBeenCalledTimes(1);
		expect(onApprove).not.toHaveBeenCalled();
	});

	it("treats a click on the overlay as a denial", async () => {
		const { onApprove, onDeny } = setup();
		// Radix attaches its outside-pointer listener on the next tick.
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 10));
		});

		const overlay = document.querySelector('[data-slot="dialog-overlay"]') as Element;
		// Radix defers a primary-button outside press until the click that completes it.
		await act(async () => {
			fireEvent.pointerDown(overlay);
			fireEvent.click(overlay);
		});

		expect(onDeny).toHaveBeenCalledTimes(1);
		expect(onApprove).not.toHaveBeenCalled();
	});

	it("does not also deny when an approval closes the dialog", () => {
		const { onApprove, onDeny, rerender } = setup();

		fireEvent.click(screen.getByRole("button", { name: "承認する" }));
		rerender(
			<ApprovalDialog
				open={false}
				toolName="send_email"
				input={{}}
				onApprove={onApprove}
				onDeny={onDeny}
			/>,
		);

		expect(onApprove).toHaveBeenCalledTimes(1);
		expect(onDeny).not.toHaveBeenCalled();
	});

	it("ignores a second decision on the same request", () => {
		const { onApprove, onDeny } = setup();

		fireEvent.click(screen.getByRole("button", { name: "承認する" }));
		fireEvent.click(screen.getByRole("button", { name: "承認する" }));
		fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

		expect(onApprove).toHaveBeenCalledTimes(1);
		expect(onDeny).not.toHaveBeenCalled();
	});

	it("accepts a new decision after the dialog has been closed and reopened", () => {
		const { onApprove, onDeny, rerender } = setup();
		fireEvent.click(screen.getByRole("button", { name: "承認する" }));
		rerender(
			<ApprovalDialog open={false} toolName="b" input={{}} onApprove={onApprove} onDeny={onDeny} />,
		);

		rerender(<ApprovalDialog open toolName="b" input={{}} onApprove={onApprove} onDeny={onDeny} />);
		fireEvent.click(screen.getByRole("button", { name: "拒否する" }));

		expect(onApprove).toHaveBeenCalledTimes(1);
		expect(onDeny).toHaveBeenCalledTimes(1);
	});

	it("puts initial focus on the deny button, the safe default", () => {
		setup();

		expect(document.activeElement).toBe(screen.getByRole("button", { name: "拒否する" }));
	});

	it("renders read-only arguments via ApprovalCard without exposing an editable textarea", () => {
		setup({ input: { path: "notes.txt" } });

		const dialog = screen.getByRole("dialog");
		expect(dialog.querySelector("[data-arguments]")?.textContent).toContain('"path": "notes.txt"');
		expect(screen.queryByRole("textbox")).toBeNull();
	});

	it("formats undefined and circular inputs safely as text", () => {
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		const { rerender } = setup({ input: undefined });
		expect(screen.getByRole("dialog").querySelector("[data-arguments]")?.textContent).toBe(
			"undefined",
		);

		rerender(
			<ApprovalDialog
				open
				toolName="send_email"
				input={circular}
				onApprove={vi.fn()}
				onDeny={vi.fn()}
			/>,
		);
		expect(screen.getByRole("dialog").querySelector("[data-arguments]")?.textContent).toBeTruthy();
	});
});
