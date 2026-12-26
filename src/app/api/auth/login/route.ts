import { NextRequest, NextResponse } from "next/server";
import { jsonError, parseJsonBody, setSessionCookie } from "@/lib/http";
import { loginSchema } from "@/lib/validation";
import { loginUser } from "@/services/auth";

export async function POST(req: NextRequest) {
  try {
    const input = await parseJsonBody(req, loginSchema);
    const user = await loginUser(input);
    const res = NextResponse.json({ user });
    setSessionCookie(res, user.id);
    return res;
  } catch (err) {
    return jsonError(err);
  }
}
