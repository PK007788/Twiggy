import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, jsonError } from "@/lib/http";
import { trackOrder } from "@/services/commerce";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await authenticateRequest(req);
    const { id } = await context.params;
    const order = await trackOrder(user, id);
    return NextResponse.json({ order });
  } catch (err) {
    return jsonError(err);
  }
}
