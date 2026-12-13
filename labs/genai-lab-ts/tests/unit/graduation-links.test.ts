import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Offline verification of Stage 8 graduation links and README's 8-stage roadmap table.
 * Never touches the network: URL existence was verified
 * with `gh api` when stage 8 was planned (2026-12-06).
 */

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const GUIDE_PATH = "docs/stages/8-safety-and-next-steps.md";
const README_PATH = "README.md";

const GRADUATION_REPO_URL = "https://github.com/Fukuchan77/from-genai-to-agentic-ai";
const GRADUATION_BLOB_BASE = `${GRADUATION_REPO_URL}/blob/main/`;

/** Paths verified with `gh api` on 2026-12-06. */
const VERIFIED_GRADUATION_URLS = [
  `${GRADUATION_BLOB_BASE}docs/modules/2-1-typescript-native-rag.md`,
  `${GRADUATION_BLOB_BASE}docs/modules/2-2-advanced-rag.md`,
  `${GRADUATION_BLOB_BASE}docs/modules/2-3-workflow-patterns.md`,
  `${GRADUATION_BLOB_BASE}docs/modules/2-4-agent-design-patterns.md`,
  `${GRADUATION_BLOB_BASE}docs/modules/3-1-aci-and-mcp.md`,
  `${GRADUATION_BLOB_BASE}docs/modules/3-4-hierarchical-research.md`,
  `${GRADUATION_BLOB_BASE}docs/modules/index.md`,
] as const;

const VERIFIED_URL_SET: ReadonlySet<string> = new Set([
  GRADUATION_REPO_URL,
  ...VERIFIED_GRADUATION_URLS,
]);

/** Six out-of-scope domains from constitution principle 1 and their verified target URLs. */
const SIX_OUT_OF_SCOPE_DOMAINS = [
  {
    domain: "RAG",
    requiredUrls: [
      `${GRADUATION_BLOB_BASE}docs/modules/2-1-typescript-native-rag.md`,
      `${GRADUATION_BLOB_BASE}docs/modules/2-2-advanced-rag.md`,
    ],
  },
  {
    domain: "ワークフローパターン",
    requiredUrls: [
      `${GRADUATION_BLOB_BASE}docs/modules/2-3-workflow-patterns.md`,
      `${GRADUATION_BLOB_BASE}docs/modules/2-4-agent-design-patterns.md`,
    ],
  },
  {
    domain: "マルチエージェント",
    requiredUrls: [`${GRADUATION_BLOB_BASE}docs/modules/3-4-hierarchical-research.md`],
  },
  {
    domain: "MCP",
    requiredUrls: [`${GRADUATION_BLOB_BASE}docs/modules/3-1-aci-and-mcp.md`],
  },
  {
    domain: "長時間実行ハーネス",
    requiredUrls: [`${GRADUATION_BLOB_BASE}docs/modules/index.md`],
  },
  {
    domain: "本格的な Agent Evals",
    requiredUrls: [`${GRADUATION_BLOB_BASE}docs/modules/index.md`],
  },
] as const;

const EXPECTED_STAGE_GUIDES = [
  "docs/stages/1-dev-environment-and-gates.md",
  "docs/stages/2-llm-call-basics.md",
  "docs/stages/3-streaming-ui.md",
  "docs/stages/4-structured-output.md",
  "docs/stages/5-tools-and-approval.md",
  "docs/stages/6-provider-abstraction.md",
  "docs/stages/7-testing-and-simple-evals.md",
  "docs/stages/8-safety-and-next-steps.md",
] as const;

function readRepoFile(relPath: string): string {
  const abs = join(REPO_ROOT, relPath);
  expect(existsSync(abs), `${relPath} must exist`).toBe(true);
  return readFileSync(abs, "utf8");
}

describe("Stage 8 guide graduation links (7.1, 7.2, 7.3, 8.7)", { timeout: 1000 }, () => {
  it("contains verified graduation URLs for all six out-of-scope domains", () => {
    const guide = readRepoFile(GUIDE_PATH);
    for (const { domain, requiredUrls } of SIX_OUT_OF_SCOPE_DOMAINS) {
      expect(guide, `guide must mention domain: ${domain}`).toContain(domain);
      for (const url of requiredUrls) {
        expect(guide, `guide must link ${url} for ${domain}`).toContain(url);
      }
    }
    expect(guide).toContain("4-2");
    expect(guide).toContain("4-3");
  });

  it("uses only verified from-genai-to-agentic-ai URLs and never fabricates Phase 4 module file paths", () => {
    const guide = readRepoFile(GUIDE_PATH);
    const urls = [
      ...guide.matchAll(/https:\/\/github\.com\/Fukuchan77\/from-genai-to-agentic-ai[^\s)"]*/g),
    ].map((match) => match[0]);

    expect(urls.length).toBeGreaterThanOrEqual(VERIFIED_GRADUATION_URLS.length);
    for (const url of urls) {
      expect(url, "must not fabricate unverified Phase 4 module paths").not.toMatch(
        /docs\/modules\/4-[1-5]-[a-z0-9-]+\.md/,
      );
      expect(VERIFIED_URL_SET.has(url), `unverified graduation URL: ${url}`).toBe(true);
    }
  });

  it("resolves every internal relative markdown link in the Stage 8 guide to an existing file", () => {
    const guide = readRepoFile(GUIDE_PATH);
    const guideDir = dirname(join(REPO_ROOT, GUIDE_PATH));
    const links = [...guide.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map((m) => m[1] ?? "");
    const relativeLinks = links.filter(
      (target) =>
        !target.startsWith("http://") && !target.startsWith("https://") && !target.startsWith("#"),
    );
    expect(relativeLinks.length).toBeGreaterThan(0);

    for (const target of relativeLinks) {
      const pathOnly = target.split("#")[0] ?? "";
      const resolved = resolve(guideDir, pathOnly);
      expect(existsSync(resolved), `broken relative link in Stage 8 guide: ${target}`).toBe(true);
    }
  });
});

describe("README.md 8-stage roadmap table and graduation link (7.4, 8.7)", {
  timeout: 1000,
}, () => {
  it("lists all 8 stage guides in the roadmap table and every linked file exists", () => {
    const readme = readRepoFile(README_PATH);
    const roadmapTableRows = readme
      .split("\n")
      .filter((line) => /^\|\s*段\s+[1-8]\s*\|/.test(line))
      .join("\n");

    for (const stagePath of EXPECTED_STAGE_GUIDES) {
      expect(roadmapTableRows, `README.md roadmap table must link ${stagePath}`).toContain(
        `(${stagePath})`,
      );
      expect(existsSync(join(REPO_ROOT, stagePath)), `${stagePath} must exist on disk`).toBe(true);
    }

    expect(readme, "README.md must link to from-genai-to-agentic-ai").toContain(
      GRADUATION_REPO_URL,
    );
  });
});
