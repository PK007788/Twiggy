import { NextRequest, NextResponse } from "next/server";
import { jsonError, parseJsonBody, setSessionCookie } from "@/lib/http";
import { signupSchema } from "@/lib/validation";
import { signupUser } from "@/services/auth";

export async function POST(req: NextRequest) {
  try {
    const input = await parseJsonBody(req, signupSchema);
    const user = await signupUser(input);
    const res = NextResponse.json({ user }, { status: 201 });
    setSessionCookie(res, user.id);
    return res;
  } catch (err) {
    return jsonError(err);
  }
}
