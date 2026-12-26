import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, jsonError, parseJsonBody } from "@/lib/http";
import { createTokenSchema } from "@/lib/validation";
import { createApiToken, listApiTokens } from "@/services/auth";

export async function GET(req: NextRequest) {
  try {
    const user = await authenticateRequest(req);
    const tokens = await listApiTokens(user.id);
    return NextResponse.json({ tokens });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await authenticateRequest(req);
    const input = await parseJsonBody(req, createTokenSchema);
    const created = await createApiToken(
      user.id,
      input.label,
      input.expiresInDays
    );
    return NextResponse.json({ token: created }, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
