import { PlatformError } from "../../errors";
import type { Clock } from "../../ports/clock";
import type { SandboxProvider } from "../../ports/sandbox";
import type { WorkspaceSandboxProvider } from "../../ports/workspace-sandbox";
import { createDockerEngine, type DockerEngine, type DockerExecEngine } from "./engine";
import type { DockerEnvironment } from "./probe";
import { createDockerProvider } from "./provider";
import { createDockerWorkspaceProvider } from "./workspace";

export interface LocalDockerParams {
	/** What `probeDockerEnvironment` found. */
	readonly environment: DockerEnvironment;
	readonly image: string;
	readonly clock?: Clock;
	readonly onWarning?: (message: string) => void;
	/** Builds the engine client for a socket. Defaults to the real one. */
	readonly createEngine?: (path: string) => DockerEngine;
}

export interface LocalDockerWorkspaceParams extends Omit<LocalDockerParams, "createEngine"> {
	/** Builds the engine client for a socket. Defaults to the real one. */
	readonly createEngine?: (path: string) => DockerExecEngine;
}

const engineOn = (socketPath: string): DockerExecEngine => createDockerEngine({ socketPath });

/** The socket of an environment that can run containers of the image; any other is refused. */
function usableSocket(environment: DockerEnvironment, imageKind: string): string {
	if (!environment.reachable || !environment.imagePresent || environment.socketPath === undefined) {
		throw new PlatformError(
			"provider-unavailable",
			`ローカルのコンテナ実行環境が使えません（Docker に接続できないか、${imageKind}の画像がありません）。`,
		);
	}
	return environment.socketPath;
}

/**
 * The Docker provider on the engine that was found. The socket stays inside this directory (rule
 * `sandbox-import-scope`): callers hand over what the probe returned and never name a socket.
 */
export function createLocalDockerProvider(params: LocalDockerParams): SandboxProvider {
	const socketPath = usableSocket(params.environment, "サンドボックス");
	return createDockerProvider({
		engine: (params.createEngine ?? engineOn)(socketPath),
		image: params.image,
		...(params.clock ? { clock: params.clock } : {}),
		...(params.onWarning ? { onWarning: params.onWarning } : {}),
	});
}

/** The same for the long-lived workspaces of the harness, which run their own image. */
export function createLocalDockerWorkspaceProvider(
	params: LocalDockerWorkspaceParams,
): WorkspaceSandboxProvider {
	const socketPath = usableSocket(params.environment, "ハーネス");
	return createDockerWorkspaceProvider({
		engine: (params.createEngine ?? engineOn)(socketPath),
		image: params.image,
		...(params.clock ? { clock: params.clock } : {}),
		...(params.onWarning ? { onWarning: params.onWarning } : {}),
	});
}
