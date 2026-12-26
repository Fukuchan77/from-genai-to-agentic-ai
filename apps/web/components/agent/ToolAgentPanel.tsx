"use client";

import { useChat } from "@ai-sdk/react";
import type { ModelOption } from "@platform/ai-core/models";
import { DefaultChatTransport } from "ai";
import { type FormEvent, useState } from "react";
import { ErrorBanner } from "@/components/chat/ErrorBanner";
import type { ChatMessage } from "@/components/chat/MessageList";
import { ModelSelector } from "@/components/chat/ModelSelector";
import { type PersonaOption, PersonaSelector } from "@/components/chat/PersonaSelector";
import { ReasoningDisclosure } from "@/components/chat/ReasoningDisclosure";
import {
	type InjectionKind,
	InjectionWarning,
	type InjectionWarningProps,
} from "@/components/safety/InjectionWarning";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/components/ui/utils";
import { DisabledToolsNotice } from "./DisabledToolsNotice";
import { RunSummaryBadge } from "./RunSummaryBadge";
import { isToolPart, type ToolPartLike, ToolPartView } from "./ToolPartView";

export interface ToolAgentPanelProps {
	/** Models that support tool calling. */
	readonly models: readonly ModelOption[];
	readonly defaultModelId: string;
	readonly personas: readonly PersonaOption[];
	readonly defaultPersonaId: string;
}

const AUTHOR_LABELS = { user: "あなた", assistant: "エージェント", system: "システム" } as const;

type Part = ChatMessage["parts"][number];

/** One warning to show. Reports that say the same thing share an `id`. */
export interface ReportedInjection extends InjectionWarningProps {
	readonly id: string;
}

interface ReportingMessage {
	readonly role: string;
	readonly parts: readonly { readonly type: string; readonly data?: unknown }[];
}

/**
 * Reads one `{ kinds, source }` report. It comes from the network, so anything may be missing or of
 * another type: a report that names no kind is dropped, while an unreadable source is shown as
 * unknown so that the warning itself is not lost.
 */
function readInjectionReport(report: unknown): ReportedInjection | undefined {
	if (typeof report !== "object" || report === null) return undefined;
	const { kinds, source } = report as { readonly kinds?: unknown; readonly source?: unknown };
	if (!Array.isArray(kinds)) return undefined;
	const named = [
		...new Set(kinds.filter((kind): kind is string => typeof kind === "string" && kind !== "")),
	];
	if (named.length === 0) return undefined;
	const from = typeof source === "string" && source !== "" ? source : "不明";
	return {
		id: JSON.stringify([from, named.toSorted()]),
		// A kind this screen does not know is shown as it came.
		kinds: named as InjectionKind[],
		source: from,
	};
}

/** Each distinct warning of one response, in the order first reported, with its number of reports. */
function tallyInjectionReports(reports: readonly unknown[]) {
	const tally = new Map<string, { warning: ReportedInjection; count: number }>();
	for (const report of reports) {
		const warning = readInjectionReport(report);
		if (warning === undefined) continue;
		const entry = tally.get(warning.id);
		if (entry) entry.count += 1;
		else tally.set(warning.id, { warning, count: 1 });
	}
	return tally;
}

function injectionReportsOf(message: ReportingMessage | undefined): readonly unknown[] {
	return (message?.parts ?? []).flatMap((part) =>
		part.type === "data-injection-warning" ? [part.data] : [],
	);
}

/** The warnings of a JSON response's list of reports, each once. */
export function distinctInjectionWarnings(reports: unknown): readonly ReportedInjection[] {
	if (!Array.isArray(reports)) return [];
	return [...tallyInjectionReports(reports).values()].map((entry) => entry.warning);
}

/** For a screen that keeps one run at a time: the warnings of the newest answer, each once. */
export function latestInjectionWarnings(
	messages: readonly ReportingMessage[],
): readonly ReportedInjection[] {
	const newest = messages.findLast((message) => message.role === "assistant");
	return distinctInjectionWarnings(injectionReportsOf(newest));
}

/**
 * For a conversation: the warnings to show under each message. The server takes the tool results of
 * the history in again on every turn and so repeats their warnings. A warning is shown again only
 * when a turn reports it more times than any earlier turn did: the source can be just a tool's
 * name, so a second suspicious result of the same tool reads exactly like the first.
 */
export function newInjectionWarningsByMessage(
	messages: readonly ReportingMessage[],
): readonly (readonly ReportedInjection[])[] {
	const reported = new Map<string, number>();
	return messages.map((message) => {
		const fresh: ReportedInjection[] = [];
		for (const [id, { warning, count }] of tallyInjectionReports(injectionReportsOf(message))) {
			if (count <= (reported.get(id) ?? 0)) continue;
			reported.set(id, count);
			fresh.push(warning);
		}
		return fresh;
	});
}

export function InjectionWarnings({
	warnings,
}: {
	readonly warnings?: readonly ReportedInjection[] | undefined;
}) {
	return warnings?.map(({ id, kinds, source }) => (
		<InjectionWarning key={id} kinds={kinds} source={source} />
	));
}

function PartView({ part }: { readonly part: Part }) {
	if (part.type === "text") {
		return <p className="whitespace-pre-wrap break-words">{part.text}</p>;
	}
	if (part.type === "reasoning") {
		return part.text.length > 0 ? <ReasoningDisclosure text={part.text} /> : null;
	}
	if (isToolPart(part)) return <ToolPartView part={part as unknown as ToolPartLike} />;
	// step-start, sources, files and data parts are not drawn in place (warnings are listed below).
	return null;
}

/**
 * The tool agent screen. Parts are drawn in stream order, so a tool call appears
 * between the text before and after it. The disabled-tools notice and the run summary come from
 * the server's message metadata only.
 */
export function ToolAgentPanel({
	models,
	defaultModelId,
	personas,
	defaultPersonaId,
}: ToolAgentPanelProps) {
	const [modelId, setModelId] = useState(defaultModelId);
	const [personaId, setPersonaId] = useState(defaultPersonaId);
	const [input, setInput] = useState("");
	const [transport] = useState(() => new DefaultChatTransport({ api: "/api/agent/tools" }));
	const { messages, sendMessage, status, stop, error, regenerate, clearError } =
		useChat<ChatMessage>({ transport });

	const generating = status === "submitted" || status === "streaming";
	const canSend = !generating && input.trim().length > 0;
	const lastAssistant = messages.findLast((message) => message.role === "assistant");
	const disabledTools = lastAssistant?.metadata?.disabledTools ?? [];
	const warnings = newInjectionWarningsByMessage(messages);

	function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!canSend) return;
		const text = input.trim();
		setInput("");
		void sendMessage({ text }, { body: { modelId, personaId } });
	}

	return (
		<div className="flex flex-col gap-6">
			<div className="grid gap-4 sm:grid-cols-2">
				<ModelSelector
					models={models}
					value={modelId}
					onValueChange={setModelId}
					disabled={generating}
				/>
				<PersonaSelector
					personas={personas}
					value={personaId}
					onValueChange={setPersonaId}
					disabled={generating}
				/>
			</div>
			<DisabledToolsNotice tools={disabledTools} />
			<div role="log" aria-label="会話" aria-live="polite" className="flex flex-col gap-4">
				{messages.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						メッセージを送信すると、エージェントがツールを呼び出して答えます。
					</p>
				) : (
					<ol className="flex flex-col gap-4">
						{messages.map((message, index) => {
							const running = generating && index === messages.length - 1;
							return (
								<li
									key={message.id}
									className={cn(
										"flex flex-col gap-2 rounded-lg border border-border p-4",
										message.role === "user" ? "bg-card" : "bg-background",
									)}
								>
									<span className="text-xs font-semibold text-muted-foreground">
										{AUTHOR_LABELS[message.role]}
									</span>
									{message.parts.map((part, partIndex) => (
										// Parts have no id and never reorder, so the index is a stable key.
										// biome-ignore lint/suspicious/noArrayIndexKey: see above
										<PartView key={partIndex} part={part} />
									))}
									<InjectionWarnings warnings={warnings[index]} />
									{message.role === "assistant" && !running ? (
										<RunSummaryBadge
											run={message.metadata?.run}
											outcome={error && index === messages.length - 1 ? "error" : "interrupted"}
										/>
									) : null}
								</li>
							);
						})}
					</ol>
				)}
				{generating ? (
					<p role="status" className="text-sm text-muted-foreground">
						エージェントが実行しています
					</p>
				) : null}
			</div>
			{error ? (
				<ErrorBanner
					error={error}
					onRetry={() => {
						clearError();
						void regenerate({ body: { modelId, personaId } });
					}}
					onDismiss={clearError}
				/>
			) : null}
			<form onSubmit={handleSubmit} className="flex flex-col gap-3">
				<label htmlFor="agent-input" className="text-sm font-medium">
					メッセージ
				</label>
				<Textarea
					id="agent-input"
					value={input}
					onChange={(event) => setInput(event.target.value)}
					placeholder="例: 東京の天気と、100 ドルが何円か教えて"
				/>
				<div className="flex flex-wrap items-center gap-2">
					<Button type="submit" disabled={!canSend}>
						送信
					</Button>
					{generating ? (
						<Button type="button" variant="outline" onClick={() => void stop()}>
							停止
						</Button>
					) : null}
				</div>
			</form>
		</div>
	);
}
