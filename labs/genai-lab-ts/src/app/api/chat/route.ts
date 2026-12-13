// POST /api/chat. It only hands the request and the model
// that selectModelFromEnv chooses to handleChatRequest, which validates the body, calls the model with the
// request's abort signal, and logs nothing. The selection runs on each request and is not kept (ADR 6-5).
// The route reads no environment variable and names no model ID or provider.
import { handleChatRequest } from "@/lib/ai/chat";
import { selectModelFromEnv } from "@/lib/ai/model";

export async function POST(request: Request): Promise<Response> {
  return handleChatRequest(request, selectModelFromEnv().model);
}
