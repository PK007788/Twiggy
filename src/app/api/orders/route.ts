import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, jsonError, parseJsonBody } from "@/lib/http";
import { placeOrderSchema } from "@/lib/validation";
import { listOrders, placeOrder } from "@/services/commerce";

export async function GET(req: NextRequest) {
  try {
    const user = await authenticateRequest(req);
    const orders = await listOrders(user);
    return NextResponse.json({ orders });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await authenticateRequest(req);
    const input = await parseJsonBody(req, placeOrderSchema);
    const order = await placeOrder(user, input);
    return NextResponse.json({ order }, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
