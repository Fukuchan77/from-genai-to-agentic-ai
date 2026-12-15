"use client";

import { useEffect, useRef } from "react";
import { RawJsonView } from "@/components/agent/RawJsonView";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";

export interface ApprovalDialogProps {
	readonly open: boolean;
	readonly toolName: string;
	/** The arguments the tool is about to run with. Shown as text. */
	readonly input: unknown;
	readonly onApprove: () => void;
	readonly onDeny: () => void;
}

/**
 * Asks the user to approve or deny one tool call. It only displays and reports the decision: the
 * server matches, consumes and audits it. Escape, the overlay and the close button all deny, and
 * one request yields one callback call, so an approval that closes the dialog never also denies.
 */
export function ApprovalDialog({ open, toolName, input, onApprove, onDeny }: ApprovalDialogProps) {
	const decided = useRef(false);
	const denyButton = useRef<HTMLButtonElement>(null);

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
				onOpenAutoFocus={(event) => {
					// Start on the safe choice so Enter never approves by accident.
					event.preventDefault();
					denyButton.current?.focus();
				}}
			>
				<DialogHeader>
					<DialogTitle>ツールの実行を承認しますか</DialogTitle>
					<DialogDescription>
						エージェントが次のツールを実行しようとしています。内容を確認して判断してください。閉じると拒否になります。
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-3">
					<p className="text-sm">
						ツール: <span className="font-semibold break-all">{toolName}</span>
					</p>
					<RawJsonView label="実行予定の引数" value={input} />
				</div>
				<DialogFooter>
					<Button ref={denyButton} type="button" variant="outline" onClick={() => decide(onDeny)}>
						拒否する
					</Button>
					<Button type="button" onClick={() => decide(onApprove)}>
						承認する
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
