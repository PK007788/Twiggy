import { NextRequest, NextResponse } from "next/server";
import { jsonError, parseJsonBody } from "@/lib/http";
import { evalTokenSchema } from "@/lib/validation";
import { createEvalUserAndToken } from "@/services/auth";

export async function POST(req: NextRequest) {
  try {
    const input = await parseJsonBody(req, evalTokenSchema);
    const { token, user } = await createEvalUserAndToken(input);
    return NextResponse.json({ token, user }, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
