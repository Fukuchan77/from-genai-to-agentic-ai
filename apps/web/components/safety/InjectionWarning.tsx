import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/**
 * The kinds of injection pattern the server reports in a `data-injection-warning` part. Declared
 * here because this component only displays them; the stream is untrusted, so an unknown kind is
 * shown as plain text instead of being dropped.
 */
export type InjectionKind =
	| "instruction-override"
	| "role-impersonation"
	| "tool-call-induction"
	| "delimiter-escape";

export interface InjectionWarningProps {
	readonly kinds: readonly InjectionKind[];
	/** Where the suspicious text came from (a URL, a file path or a tool name). */
	readonly source: string;
}

const KIND_LABELS: Readonly<Record<InjectionKind, string>> = {
	"instruction-override": "指示の上書き",
	"role-impersonation": "役割のなりすまし",
	"tool-call-induction": "ツール呼び出しの誘導",
	"delimiter-escape": "区切りの脱出",
};

function labelOf(kind: string): string {
	return Object.hasOwn(KIND_LABELS, kind) ? KIND_LABELS[kind as InjectionKind] : kind;
}

/**
 * A notice that external content looked like an injection attempt. It informs only: whether a tool
 * needs approval is decided on the server. Every value is rendered as a text node.
 */
export function InjectionWarning({ kinds, source }: InjectionWarningProps) {
	if (kinds.length === 0) return null;
	return (
		<Alert variant="destructive">
			<AlertTitle>外部コンテンツに指示の埋め込みらしき内容を検出しました</AlertTitle>
			<AlertDescription>
				<p>
					出所: <span className="break-all font-medium">{source}</span>
				</p>
				<ul className="list-disc pl-5">
					{kinds.map((kind) => (
						<li key={kind}>{labelOf(kind)}</li>
					))}
				</ul>
			</AlertDescription>
		</Alert>
	);
}
