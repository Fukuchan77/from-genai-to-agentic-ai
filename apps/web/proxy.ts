import { type NextRequest, NextResponse } from "next/server";
import { checkRequestOrigin, parseAllowedHosts } from "@/lib/server/request-origin";

// Next.js 16 `proxy` (formerly `middleware`). Rejects `/api/*` requests whose Host or Origin is not
// the learner's own machine: DNS rebinding, cross-site POSTs and LAN reach-through (security review
// 2026-12-10, #1 / #2 / #4). The reason is a fixed code; nothing from the request is echoed.
export function proxy(request: NextRequest): NextResponse {
	const verdict = checkRequestOrigin(request, parseAllowedHosts(process.env.ALLOWED_HOSTS));
	if (verdict.ok) return NextResponse.next();
	return NextResponse.json(
		{
			error: {
				code: "forbidden-origin",
				message: "このリクエストの送信元は許可されていません。",
			},
		},
		{ status: verdict.status },
	);
}

export const config = { matcher: "/api/:path*" };
