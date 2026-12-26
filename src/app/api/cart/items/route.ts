import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, jsonError, parseJsonBody } from "@/lib/http";
import { addToCartSchema } from "@/lib/validation";
import { addToCart } from "@/services/commerce";

export async function POST(req: NextRequest) {
  try {
    const user = await authenticateRequest(req);
    const input = await parseJsonBody(req, addToCartSchema);
    const cart = await addToCart(user, input);
    return NextResponse.json({ cart });
  } catch (err) {
    return jsonError(err);
  }
}
