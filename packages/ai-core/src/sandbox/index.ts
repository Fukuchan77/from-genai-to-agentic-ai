export { createLocalDockerProvider, type LocalDockerParams } from "./docker/local";
export { type DockerEnvironment, probeDockerEnvironment, probeDockerSocket } from "./docker/probe";
export { createDockerProvider, SANDBOX_MAIN_FILE, SANDBOX_USER } from "./docker/provider";
export {
	createDockerWorkspaceProvider,
	type DockerWorkspaceLimits,
	type DockerWorkspaceProviderParams,
	WORKSPACE_HOME,
	WORKSPACE_ROOT,
} from "./docker/workspace";
export { createE2bProvider, type E2bProviderParams } from "./e2b";
export {
	createFakeWorkspaceSandbox,
	FAKE_WORKSPACE_ROOT,
	type FakeCommandCall,
	type FakeCommandResult,
	type FakeCommit,
	type FakeVerifyCall,
	type FakeVerifyOutcome,
	type FakeVerifyScript,
	type FakeWorkspaceEvent,
	type FakeWorkspaceProvider,
	type FakeWorkspaceRecord,
	type FakeWorkspaceScript,
} from "./fake-workspace";
export { createSandboxRegistry, type SandboxLease, type SandboxRegistry } from "./lifecycle";
export { createMockSandboxProvider, MOCK_ERROR_MARKER, type MockSandboxProvider } from "./mock";
export {
	type DockerProbeResult,
	type SandboxSelection,
	selectSandboxProvider,
} from "./select";
export {
	selectWorkspaceSandbox,
	type WorkspaceProbe,
	type WorkspaceSelection,
} from "./select-workspace";
