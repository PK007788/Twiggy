import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, jsonError } from "@/lib/http";
import { cancelOrder } from "@/services/commerce";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await authenticateRequest(req);
    const { id } = await context.params;
    const order = await cancelOrder(user, id);
    return NextResponse.json({ order });
  } catch (err) {
    return jsonError(err);
  }
}
