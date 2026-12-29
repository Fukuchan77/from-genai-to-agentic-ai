// Types only: the Docker and fake implementations live in `sandbox/`. Docker's types never appear
// here, so the harness depends on this port and nothing else. Unlike `SandboxSession`, a workspace
// session is long-lived and keeps its files and processes' effects between calls.

/** The outcome of one command run inside the workspace. */
export interface ExecResult {
	readonly exitCode: number;
	readonly stdout: string;
	readonly stderr: string;
	/** True when the command was stopped because it ran past `timeoutMs`. */
	readonly timedOut: boolean;
}

export interface WorkspaceExecOptions {
	/** Working directory inside the workspace. */
	readonly cwd: string;
	readonly timeoutMs: number;
	readonly env?: Readonly<Record<string, string>> | undefined;
}

/** One run's long-lived isolated workspace. Generated code runs only here, never on the host. */
export interface WorkspaceSession {
	/**
	 * Runs one program. `argv` is the program followed by its arguments, with no shell between them,
	 * so a model-written string is never parsed as shell syntax. A single command string is a type
	 * error.
	 */
	exec(argv: readonly string[], options: WorkspaceExecOptions): Promise<ExecResult>;
	writeFile(path: string, bytes: Uint8Array): Promise<void>;
	readFile(path: string): Promise<Uint8Array>;
	/** Returns the content of exactly one file; the caller decides where (if anywhere) to write it. */
	exportFile(path: string): Promise<Uint8Array>;
	/** Destroys the workspace. */
	close(): Promise<void>;
}

export interface WorkspaceSandboxProvider {
	create(options: {
		readonly timeoutMs: number;
		readonly signal?: AbortSignal | undefined;
	}): Promise<WorkspaceSession>;
}
