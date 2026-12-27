import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, jsonError } from "@/lib/http";
import { listOrders, viewCart } from "@/services/commerce";
import { getLatestActiveConfirmation } from "@/services/genie";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const user = await authenticateRequest(req);
    const [cart, orders, activePreview] = await Promise.all([
      viewCart(user),
      listOrders(user),
      getLatestActiveConfirmation(user.id),
    ]);
    return NextResponse.json({
      user: {
        id: user.id,
        name: user.name,
        city: user.city,
        diet: user.diet,
        allergens: user.allergens,
        budget: user.budget,
      },
      cart,
      orders: orders.slice(0, 5),
      activePreview,
    });
  } catch (err) {
    return jsonError(err);
  }
}
