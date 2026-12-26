import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, jsonError } from "@/lib/http";
import { viewCart } from "@/services/commerce";

export async function GET(req: NextRequest) {
  try {
    const user = await authenticateRequest(req);
    const cart = await viewCart(user);
    return NextResponse.json({ cart });
  } catch (err) {
    return jsonError(err);
  }
}
