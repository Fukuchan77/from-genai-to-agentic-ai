"use client";

import type { ModelOption } from "@platform/ai-core/models";
import {
	getToolName,
	isToolUIPart,
	parseJsonEventStream,
	readUIMessageStream,
	type UIMessage,
	type UIMessageChunk,
	uiMessageChunkSchema,
} from "ai";
import {
	type FormEvent,
	type RefObject,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { isRecord } from "@/components/agent/cards/shared";
import { InjectionWarnings, latestInjectionWarnings } from "@/components/agent/ToolAgentPanel";
import { isToolPart, type ToolPartLike, ToolPartView } from "@/components/agent/ToolPartView";
import { toDisplayError } from "@/components/chat/ErrorBanner";
import { ModelSelector } from "@/components/chat/ModelSelector";
import { ReasoningDisclosure } from "@/components/chat/ReasoningDisclosure";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { type StreamError, UNEXPECTED_ERROR_MESSAGE } from "@/lib/server/errors";
import { ApprovalDialog } from "./ApprovalDialog";

/** A request the running server is known to answer. */
export interface SafetySample {
	readonly label: string;
	readonly prompt: string;
}

export interface SafetyPanelProps {
	/** Models that support tool calling. */
	readonly models: readonly ModelOption[];
	readonly defaultModelId: string;
	/** The server's limit on a request, in characters (code points). */
	readonly promptMaxLength: number;
	/** Offered below the request box; choosing one fills the box and sends nothing. */
	readonly samples?: readonly SafetySample[] | undefined;
}

/**
 * `running` reads a run's stream, `answering` waits for the server to take a decision, `awaiting`
 * asks the learner, and `held` is a run that still waits after a decision was not accepted.
 */
type Phase = "idle" | "running" | "answering" | "awaiting" | "held";

interface Run {
	readonly request: string;
	/** The one assistant message of the run; a resumed stream continues it. */
	readonly message: UIMessage | undefined;
}

type Failure = StreamError & { readonly note?: string | undefined };

const UNEXPECTED: Failure = { code: "unexpected", message: UNEXPECTED_ERROR_MESSAGE };
const ENDED_EARLY: Failure = { code: "unexpected", message: "応答が途中で終わりました。" };
const DECIDED_NOTE = "送った判断は取り消せません。承認した操作は実行されている可能性があります。";
const MAY_HAVE_RUN = "承認した操作は実行されている可能性があります。";
const EARLIER_DECISION_STANDS =
	"前に送った判断が有効なままの可能性があります。この実行は続けずに中止してください。";
const FINISHED = "実行が終わりました。";
const STOPPED = "停止しました。停止の前に始まった操作は、実行されていることがあります。";

const runUrl = (runId: string) => `/api/safety/runs/${encodeURIComponent(runId)}`;

const postJson = (url: string, body: unknown, signal: AbortSignal) =>
	fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
		signal,
	});

const readFailure = async (response: Response) => toDisplayError(new Error(await response.text()));

/**
 * Tells the server to drop a run that may still wait for approval. It does not stop one that was
 * resumed: cancelling the response stream does that.
 */
function releaseRun(openRun: RefObject<string | undefined>): void {
	const runId = openRun.current;
	if (runId === undefined) return;
	openRun.current = undefined;
	// `keepalive`: still sent when the page is being left. A lost request only leaves the run to
	// expire on the server.
	void fetch(runUrl(runId), { method: "DELETE", keepalive: true }).catch(() => undefined);
}

function runIdIn(value: unknown): string | undefined {
	if (!isRecord(value)) return undefined;
	const { runId } = value;
	return typeof runId === "string" && runId !== "" ? runId : undefined;
}

type ParsedChunk =
	ReturnType<typeof parseJsonEventStream<UIMessageChunk>> extends ReadableStream<infer Result>
		? Result
		: never;

interface RunOutcome {
	/** How the server said the run ended; unset when the stream did not get that far. */
	readonly report: "awaiting-approval" | "finished" | undefined;
	readonly failure: Error | undefined;
}

/** Reads one response of a run, building on `continued` when the run is resumed. */
async function readRun(
	body: ReadableStream<Uint8Array>,
	continued: UIMessage | undefined,
	onRunId: (runId: string) => void,
	onMessage: (message: UIMessage) => void,
): Promise<RunOutcome> {
	let report: RunOutcome["report"];
	let failure: Error | undefined;
	const chunks = parseJsonEventStream({ stream: body, schema: uiMessageChunkSchema }).pipeThrough(
		new TransformStream<ParsedChunk, UIMessageChunk>({
			transform(parsed, controller) {
				if (!parsed.success) throw parsed.error;
				const chunk = parsed.value;
				if (chunk.type === "error") failure ??= new Error(chunk.errorText);
				else if (chunk.type === "start") {
					const runId = runIdIn(chunk.messageMetadata);
					if (runId !== undefined) onRunId(runId);
				} else if (chunk.type === "data-safety-run" && isRecord(chunk.data)) {
					const { status } = chunk.data;
					const runId = runIdIn(chunk.data);
					// A report that does not name its run could never be answered.
					if (runId !== undefined && (status === "awaiting-approval" || status === "finished")) {
						onRunId(runId);
						report = status;
					}
				}
				controller.enqueue(chunk);
			},
		}),
	);
	const messages = readUIMessageStream({
		stream: chunks,
		// The reader changes the message it continues, and this one is on the screen.
		...(continued ? { message: structuredClone(continued) } : {}),
		// A broken connection or an unreadable stream. Its own text is never shown.
		onError: () => {
			failure ??= new Error("unexpected");
		},
	});
	for await (const message of messages) onMessage(message);
	return { report, failure };
}

/** The first approval request of the run that the learner can still answer. */
function nextRequest(message: UIMessage, refused: ReadonlySet<string>) {
	for (const part of message.parts) {
		if (!isToolUIPart(part) || part.state !== "approval-requested") continue;
		if (refused.has(part.approval.id)) continue;
		return { approvalId: part.approval.id, toolName: getToolName(part), input: part.input };
	}
	return undefined;
}

/** The message with a decision the server has taken. */
function withDecision(message: UIMessage, approvalId: string, approved: boolean): UIMessage {
	return {
		...message,
		parts: message.parts.map((part) =>
			isToolUIPart(part) && part.state === "approval-requested" && part.approval.id === approvalId
				? ({
						...part,
						state: "approval-responded",
						approval: { ...part.approval, approved },
					} as UIMessage["parts"][number])
				: part,
		),
	};
}

/** Whether the server has taken an approval of a call that has no result yet. */
const hasApprovedCall = (message: UIMessage) =>
	message.parts.some(
		(part) => isToolUIPart(part) && part.state === "approval-responded" && part.approval.approved,
	);

function PartView({ part }: { readonly part: UIMessage["parts"][number] }) {
	if (part.type === "text") {
		return <p className="whitespace-pre-wrap break-words">{part.text}</p>;
	}
	if (part.type === "reasoning") {
		return part.text.length > 0 ? <ReasoningDisclosure text={part.text} /> : null;
	}
	if (isToolPart(part)) return <ToolPartView part={part as unknown as ToolPartLike} />;
	return null;
}

/**
 * The safety screen: send one request to the agent, watch the run, and approve or deny each
 * destructive call it stops at. The server keeps the conversation and the arguments of a waiting
 * run, so an answer names only the request and the decision. Leaving the screen cancels the stream
 * and gives up a run that waits.
 */
export function SafetyPanel({
	models,
	defaultModelId,
	promptMaxLength,
	samples = [],
}: SafetyPanelProps) {
	const [modelId, setModelId] = useState(defaultModelId);
	const [prompt, setPrompt] = useState("");
	const [readOnly, setReadOnly] = useState(false);
	const [run, setRun] = useState<Run>();
	const [phase, setPhase] = useState<Phase>("idle");
	const [failure, setFailure] = useState<Failure>();
	const [notice, setNotice] = useState<string>();
	/** Approval requests the server will not take an answer for. */
	const [refused, setRefused] = useState<ReadonlySet<string>>(new Set<string>());
	/** Decisions sent without learning whether the server has them, by approval ID. */
	const [unconfirmed, setUnconfirmed] = useState<ReadonlyMap<string, boolean>>(new Map());
	/** Set when an earlier decision may stand against the latest one: the run must not go on. */
	const [mustEnd, setMustEnd] = useState(false);
	/** The request in flight. Only one at a time. */
	const requestRef = useRef<AbortController>(undefined);
	/** The ID of the run while the server may still hold it. */
	const openRunRef = useRef<string>(undefined);
	const progressRef = useRef<HTMLElement>(null);

	// Leaving cancels the stream and gives up the run. Moving to another screen unmounts the panel;
	// a reload or a closed tab only hides the page, which may still come back from the cache.
	useEffect(() => {
		const hide = () => {
			if (openRunRef.current === undefined && requestRef.current === undefined) return;
			requestRef.current?.abort();
			requestRef.current = undefined;
			releaseRun(openRunRef);
			setPhase("idle");
			setNotice(STOPPED);
		};
		window.addEventListener("pagehide", hide);
		return () => {
			window.removeEventListener("pagehide", hide);
			requestRef.current?.abort();
			releaseRun(openRunRef);
		};
	}, []);

	// The dialog that had the focus is gone; keep the focus where the run goes on.
	useEffect(() => {
		if (phase === "answering") progressRef.current?.focus();
	}, [phase]);

	const busy = phase === "running" || phase === "answering";
	const tooLong = [...prompt.trim()].length > promptMaxLength;
	const canSend = !busy && prompt.trim() !== "" && !tooLong;
	const pending = run?.message && !mustEnd ? nextRequest(run.message, refused) : undefined;
	const asking = phase === "awaiting" ? pending : undefined;
	const held = phase === "held" || (phase === "awaiting" && pending === undefined);
	const doubtful = mustEnd || (pending !== undefined && unconfirmed.has(pending.approvalId));
	const warnings = latestInjectionWarnings(run?.message ? [run.message] : []);
	const status =
		phase === "running"
			? "エージェントが実行しています"
			: phase === "answering"
				? "承認の判断を送信しています"
				: asking
					? "承認を待っています"
					: held
						? doubtful
							? "判断が届いたかどうかを確かめられません。"
							: "この実行は承認を待ったままです。"
						: notice;

	// A key held down since the last dialog would answer this one before it is read. On the window,
	// ahead of the dialog's own listener for Escape, which leaves a prevented key press alone.
	const askingFor = asking?.approvalId;
	useLayoutEffect(() => {
		if (askingFor === undefined) return;
		const ignoreHeldKey = (event: KeyboardEvent) => {
			if (!event.repeat || !["Enter", "Escape", " "].includes(event.key)) return;
			event.preventDefault();
		};
		window.addEventListener("keydown", ignoreHeldKey, true);
		return () => window.removeEventListener("keydown", ignoreHeldKey, true);
	}, [askingFor]);

	function showMessage(message: UIMessage) {
		setRun((current) => current && { ...current, message });
	}

	/** Ends the run on this screen. */
	function fail(error: Failure) {
		releaseRun(openRunRef);
		setFailure(error);
		setPhase("idle");
	}

	function finishRequest(request: AbortController) {
		if (requestRef.current === request) requestRef.current = undefined;
	}

	/** Reads the response of a started or resumed run. An aborted request changes nothing. */
	async function follow(
		response: Response,
		continued: UIMessage | undefined,
		request: AbortController,
	) {
		if (!response.body) throw new Error("empty response");
		const outcome = await readRun(
			response.body,
			continued,
			(runId) => {
				if (!request.signal.aborted) openRunRef.current = runId;
			},
			(message) => {
				if (!request.signal.aborted) showMessage(message);
			},
		);
		if (request.signal.aborted) return;
		// A run that has ended holds nothing to give up.
		if (outcome.report === "finished") openRunRef.current = undefined;
		if (outcome.failure || outcome.report === undefined) {
			const error = outcome.failure ? toDisplayError(outcome.failure) : ENDED_EARLY;
			fail({ ...error, note: continued ? DECIDED_NOTE : undefined });
			return;
		}
		if (outcome.report === "awaiting-approval") setPhase("awaiting");
		else {
			setPhase("idle");
			setNotice(FINISHED);
		}
	}

	async function startRun() {
		// The ref, too: a second submit can arrive before the screen is drawn as busy.
		if (!canSend || requestRef.current) return;
		const text = prompt.trim();
		releaseRun(openRunRef);
		const request = new AbortController();
		requestRef.current = request;
		setRun({ request: text, message: undefined });
		setPhase("running");
		setFailure(undefined);
		setNotice(undefined);
		setRefused(new Set());
		setUnconfirmed(new Map());
		setMustEnd(false);
		try {
			const body = { prompt: text, modelId, readOnly };
			const response = await postJson("/api/safety/runs", body, request.signal);
			if (!response.ok) {
				const error = await readFailure(response);
				if (!request.signal.aborted) fail(error);
				return;
			}
			await follow(response, undefined, request);
		} catch {
			if (!request.signal.aborted) fail(UNEXPECTED);
		} finally {
			finishRequest(request);
		}
	}

	async function answer(approvalId: string, approved: boolean) {
		const runId = openRunRef.current;
		if (requestRef.current || runId === undefined || run?.message === undefined) return;
		const request = new AbortController();
		requestRef.current = request;
		setPhase("answering");
		setFailure(undefined);
		const earlier = unconfirmed.get(approvalId);
		// The last decision of a step also starts the calls approved before it.
		const approvedBefore = hasApprovedCall(run.message);
		/** The server may or may not have the decision: its answer to the next one tells. */
		const doubt = (error: Failure) => {
			setUnconfirmed((current) =>
				new Map(current).set(approvalId, approved || current.get(approvalId) === true),
			);
			setFailure({
				...error,
				note: approved || earlier || approvedBefore ? MAY_HAVE_RUN : undefined,
			});
			setPhase("held");
		};
		/** Set once the server has taken the decision. */
		let decided: UIMessage | undefined;
		try {
			const body = { approvalId, approved };
			const response = await postJson(`${runUrl(runId)}/approvals`, body, request.signal);
			if (request.signal.aborted) return;
			if (!response.ok) {
				const error = await readFailure(response);
				if (request.signal.aborted) return;
				// A failure the server cannot name can come after the decision was taken.
				if (error.code === UNEXPECTED.code) {
					doubt(error);
					return;
				}
				const mayHaveRun = earlier || (earlier === false && approvedBefore);
				setFailure({ ...error, note: mayHaveRun ? MAY_HAVE_RUN : undefined });
				if (response.status === 410) {
					// The run is gone; there is nothing to give up.
					openRunRef.current = undefined;
					setPhase("idle");
					return;
				}
				// 409: the server will not take an answer for this request, now or later.
				if (response.status === 409) {
					if (earlier === undefined) setRefused((current) => new Set(current).add(approvalId));
					else {
						setFailure({ ...error, note: EARLIER_DECISION_STANDS });
						setMustEnd(true);
					}
				}
				setPhase("held");
				return;
			}
			decided = withDecision(run.message, approvalId, approved);
			showMessage(decided);
			// Other requests of the same step are still unanswered.
			if (response.status === 202) {
				setPhase("awaiting");
				return;
			}
			setPhase("running");
			await follow(response, decided, request);
		} catch {
			if (request.signal.aborted) return;
			if (decided) fail({ ...UNEXPECTED, note: DECIDED_NOTE });
			else doubt(UNEXPECTED);
		} finally {
			finishRequest(request);
		}
	}

	function stop() {
		requestRef.current?.abort();
		requestRef.current = undefined;
		releaseRun(openRunRef);
		setPhase("idle");
		setFailure(undefined);
		setNotice(STOPPED);
		// The button that was pressed goes away.
		progressRef.current?.focus();
	}

	function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		void startRun();
	}

	return (
		<div className="flex flex-col gap-6">
			<form onSubmit={handleSubmit} className="flex flex-col gap-3">
				<ModelSelector models={models} value={modelId} onValueChange={setModelId} disabled={busy} />
				<label htmlFor="safety-prompt" className="text-sm font-medium">
					依頼
				</label>
				<Textarea
					id="safety-prompt"
					value={prompt}
					disabled={busy}
					onChange={(event) => setPrompt(event.target.value)}
					placeholder="例: ワークスペースのファイルを一覧してください"
					{...(tooLong ? { "aria-invalid": true, "aria-describedby": "safety-prompt-error" } : {})}
				/>
				{tooLong ? (
					<p id="safety-prompt-error" className="text-sm text-destructive">
						依頼は {promptMaxLength} 文字までです。
					</p>
				) : null}
				{samples.length > 0 ? (
					<fieldset className="flex flex-col gap-2">
						<legend className="mb-2 text-sm font-medium">入力例</legend>
						<p className="text-xs text-muted-foreground">
							mock
							モードで決まった応答が返る文です。選ぶと依頼欄に入ります。削除と書き込みの例は、許可ルートに練習用のファイル（safety-demo-*.txt）を作り、同じ名前のファイルがあれば上書きします。
						</p>
						<div className="flex flex-wrap gap-2">
							{samples.map((sample) => (
								<Button
									key={sample.label}
									type="button"
									variant="outline"
									size="sm"
									disabled={busy}
									onClick={() => setPrompt(sample.prompt)}
								>
									{sample.label}
								</Button>
							))}
						</div>
					</fieldset>
				) : null}
				<label className="flex items-center gap-2 text-sm">
					<input
						type="checkbox"
						className="size-4 focus-visible:outline-2 focus-visible:outline-offset-2"
						checked={readOnly}
						disabled={busy}
						onChange={(event) => setReadOnly(event.target.checked)}
					/>
					読み取り専用（書き込みと破壊的な操作のツールを使わせない）
				</label>
				<div className="flex flex-wrap items-center gap-2">
					<Button type="submit" disabled={!canSend}>
						送信
					</Button>
					{busy ? (
						<Button type="button" variant="outline" onClick={stop}>
							停止
						</Button>
					) : null}
				</div>
			</form>

			<section
				ref={progressRef}
				aria-label="実行の経過"
				tabIndex={-1}
				className="flex flex-col gap-4 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2"
			>
				<div role="log" aria-label="会話" aria-live="polite" className="flex flex-col gap-4">
					{run ? (
						<ol className="flex flex-col gap-4">
							<li className="flex flex-col gap-2 rounded-lg border border-border bg-card p-4">
								<span className="text-xs font-semibold text-muted-foreground">あなた</span>
								<p className="whitespace-pre-wrap break-words">{run.request}</p>
							</li>
							{run.message ? (
								<li className="flex flex-col gap-2 rounded-lg border border-border bg-background p-4">
									<span className="text-xs font-semibold text-muted-foreground">エージェント</span>
									{run.message.parts.map((part, index) => (
										// Parts have no id and never reorder, so the index is a stable key.
										// biome-ignore lint/suspicious/noArrayIndexKey: see above
										<PartView key={index} part={part} />
									))}
									<InjectionWarnings warnings={warnings} />
								</li>
							) : null}
						</ol>
					) : (
						<p className="text-sm text-muted-foreground">
							依頼を送ると、エージェントがツールを呼び出して進めます。
						</p>
					)}
				</div>
				<p role="status" className="text-sm text-muted-foreground">
					{status}
				</p>
			</section>

			{failure ? (
				<Alert variant="destructive">
					<AlertTitle>エラーが発生しました</AlertTitle>
					<AlertDescription>
						<p>{failure.message}</p>
						{failure.note ? <p>{failure.note}</p> : null}
						<p className="text-xs">
							エラーコード: <code>{failure.code}</code>
						</p>
					</AlertDescription>
				</Alert>
			) : null}

			{held ? (
				<div className="flex flex-wrap items-center gap-2">
					{pending ? (
						<Button
							type="button"
							onClick={() => {
								setFailure(undefined);
								setPhase("awaiting");
							}}
						>
							承認の判断に戻る
						</Button>
					) : null}
					<Button type="button" variant="outline" onClick={stop}>
						この実行を中止する
					</Button>
				</div>
			) : null}

			{asking ? (
				// A double click decides once: its second click can land on the dialog for the next
				// request, which the learner has not read. Events from the dialog's portal pass here.
				<div
					className="contents"
					onClickCapture={(event) => {
						if (event.detail > 1) event.stopPropagation();
					}}
				>
					<ApprovalDialog
						key={asking.approvalId}
						open
						toolName={asking.toolName}
						input={asking.input}
						onApprove={() => void answer(asking.approvalId, true)}
						onDeny={() => void answer(asking.approvalId, false)}
					/>
				</div>
			) : null}
		</div>
	);
}
