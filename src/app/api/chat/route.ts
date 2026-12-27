import { createUIMessageStreamResponse, type UIMessage } from "ai";
import { NextRequest, NextResponse } from "next/server";
import { BadRequestError } from "@/lib/errors";
import { jsonError } from "@/lib/http";
import { createGenieChatStream } from "@/services/genie";
import {
  attachGenieTokenCookie,
  resolveGenieAuth,
  resolveMcpUrl,
} from "@/services/genie-token";
import { enforceChatRateLimit } from "@/services/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const auth = await resolveGenieAuth(req);
    await enforceChatRateLimit(auth.user.id);
    let body: { messages?: UIMessage[]; confirmPreviewId?: string };
    try {
      body = (await req.json()) as {
        messages?: UIMessage[];
        confirmPreviewId?: string;
      };
    } catch {
      throw new BadRequestError("Invalid JSON request body.");
    }

    const messages = Array.isArray(body.messages) ? body.messages : [];
    const mcpUrl = resolveMcpUrl(req);

    const stream = await createGenieChatStream({
      user: auth.user,
      mcpUrl,
      bearerToken: auth.bearerToken,
      messages,
      confirmPreviewId: body.confirmPreviewId,
    });

    const response = createUIMessageStreamResponse({ stream });
    attachGenieTokenCookie(response, auth.newlyMintedToken);
    return response;
  } catch (err) {
    if (err instanceof SyntaxError) {
      return NextResponse.json(
        { error: { code: "BAD_REQUEST", message: "Invalid JSON body" } },
        { status: 400 }
      );
    }
    return jsonError(err);
  }
}
