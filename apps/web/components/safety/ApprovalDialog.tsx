"use client";

import { useEffect, useRef } from "react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { ApprovalCard } from "./ApprovalCard";

export interface ApprovalDialogProps {
	readonly open: boolean;
	readonly toolName: string;
	/** The arguments the tool is about to run with. Shown as read-only text. */
	readonly input: unknown;
	readonly onApprove: () => void;
	readonly onDeny: () => void;
}

const APPROVE_LABEL = "承認する";
const DENY_LABEL = "拒否する";

function formatArguments(value: unknown): string {
	if (value === undefined) return "undefined";
	try {
		return JSON.stringify(value, null, 2) ?? String(value);
	} catch {
		return String(value);
	}
}

/**
 * Asks the user to approve or deny one tool call inside a modal dialog. It delegates presentation
 * to the hub-shared ApprovalCard while keeping arguments read-only; the server matches, consumes
 * and audits the decision. Escape, the overlay and the close button all deny, and one request
 * yields one callback call, so an approval that closes the dialog never also denies.
 */
export function ApprovalDialog({ open, toolName, input, onApprove, onDeny }: ApprovalDialogProps) {
	const decided = useRef(false);
	const contentRef = useRef<HTMLDivElement>(null);

	// A reopened dialog is a new request.
	useEffect(() => {
		if (open) decided.current = false;
	}, [open]);

	function decide(decision: () => void) {
		if (decided.current) return;
		decided.current = true;
		decision();
	}

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) decide(onDeny);
			}}
		>
			<DialogContent
				ref={contentRef}
				onOpenAutoFocus={(event) => {
					// Start on the safe choice so Enter never approves by accident.
					event.preventDefault();
					const buttons = contentRef.current?.querySelectorAll("button") ?? [];
					const denyButton = Array.from(buttons).find(
						(button) => button.textContent?.trim() === DENY_LABEL,
					);
					denyButton?.focus();
				}}
			>
				<DialogHeader>
					<DialogTitle>ツールの実行を承認しますか</DialogTitle>
					<DialogDescription>
						エージェントが次のツールを実行しようとしています。内容を確認して判断してください。閉じると拒否になります。
					</DialogDescription>
				</DialogHeader>
				<ApprovalCard
					toolName={toolName}
					displayArguments={formatArguments(input)}
					labels={{ approve: APPROVE_LABEL, deny: DENY_LABEL }}
					onApprove={() => decide(onApprove)}
					onDeny={() => decide(onDeny)}
				/>
			</DialogContent>
		</Dialog>
	);
}
