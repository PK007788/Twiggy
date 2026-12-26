import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, jsonError } from "@/lib/http";
import { previewOrder } from "@/services/commerce";

export async function POST(req: NextRequest) {
  try {
    const user = await authenticateRequest(req);
    const preview = await previewOrder(user);
    return NextResponse.json({ preview });
  } catch (err) {
    return jsonError(err);
  }
}
