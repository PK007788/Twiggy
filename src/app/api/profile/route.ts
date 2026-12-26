import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, jsonError, parseJsonBody } from "@/lib/http";
import { profileUpdateSchema } from "@/lib/validation";
import { updateUserProfile } from "@/services/auth";

export async function GET(req: NextRequest) {
  try {
    const user = await authenticateRequest(req);
    return NextResponse.json({ user });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const user = await authenticateRequest(req);
    const patch = await parseJsonBody(req, profileUpdateSchema);
    const updated = await updateUserProfile(user.id, patch);
    return NextResponse.json({ user: updated });
  } catch (err) {
    return jsonError(err);
  }
}
