import type { NextConfig } from "next";

const nextConfig: NextConfig = {
	reactCompiler: true,
	typedRoutes: true,
	// `proxy.ts` makes Next.js buffer the request body (10 MB by default) and cut the rest, which turned
	// the analysis upload's 413 ("over 20 MiB") into a 400 on a truncated multipart body. The cap must
	// stay above `DEFAULT_ANALYSIS.maxUploadBytes` (20 MiB, `packages/ai-core/src/config/defaults.ts`)
	// plus multipart framing, so the route still sees an oversize body and answers 413 itself.
	experimental: { proxyClientMaxBodySize: "25mb" },
	// PGlite reads its WASM and the pgvector tarball relative to its own files. Bundled into the
	// Server Component layer (the /rag page reads the knowledge base), Turbopack turns that tarball
	// into a client asset URL and "Extension bundle not found" fails the page; the Route Handlers
	// happened to work. Loading the packages from node_modules in every layer fixes both.
	serverExternalPackages: [
		"jsdom",
		"youtubei.js",
		"@electric-sql/pglite",
		"@electric-sql/pglite-pgvector",
	],
};

export default nextConfig;
