/** What a probe of the local Docker Engine found (the same facts `probeDockerEnvironment` reports). */
export interface WorkspaceProbe {
	/** The Engine answered on a socket. */
	readonly reachable: boolean;
	/** The harness image exists locally (an image can be built only with Docker reachable). */
	readonly imagePresent: boolean;
}

export type WorkspaceSelection =
	| { readonly kind: "docker" }
	| { readonly kind: "disabled"; readonly reason: string; readonly guidance: string };

const BUILD_TASK = "mise run harness:build";

/**
 * Decides whether the long-lived harness workspace can run. It takes no E2B input on
 * purpose: the harness needs a persistent working directory and `git`, which the E2B
 * code-execution sandbox does not provide, so a key never enables it. A pure function.
 */
export function selectWorkspaceSandbox({
	reachable,
	imagePresent,
}: WorkspaceProbe): WorkspaceSelection {
	if (reachable && imagePresent) return { kind: "docker" };

	if (reachable) {
		return {
			kind: "disabled",
			reason:
				"ハーネス用のコンテナ画像がありません。E2B の API キーがあっても、ハーネスの実行環境にはなりません。",
			guidance: `\`${BUILD_TASK}\` で画像を作ってから、もう一度実行してください。`,
		};
	}
	return {
		kind: "disabled",
		reason:
			"コンテナ実行環境（Docker）に接続できません。E2B の API キーがあっても、ハーネスの実行環境にはなりません。",
		guidance: "Docker を起動してから、もう一度実行してください。",
	};
}
