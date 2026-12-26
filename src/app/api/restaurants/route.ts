import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, jsonError } from "@/lib/http";
import { searchRestaurants } from "@/services/catalog";

function parseOptionalNumber(val: string | null): number | undefined {
  if (val === null || val.trim() === "") return undefined;
  const num = Number(val);
  return Number.isFinite(num) ? num : undefined;
}

function parseOptionalBool(val: string | null): boolean | undefined {
  if (val === null || val.trim() === "") return undefined;
  if (val === "true" || val === "1") return true;
  if (val === "false" || val === "0") return false;
  return undefined;
}

export async function GET(req: NextRequest) {
  try {
    const user = await authenticateRequest(req);
    const sp = req.nextUrl.searchParams;

    const restaurants = await searchRestaurants(user, {
      query: sp.get("query") ?? sp.get("q") ?? undefined,
      cuisine: sp.get("cuisine") ?? undefined,
      veg: parseOptionalBool(sp.get("veg")),
      max_price: parseOptionalNumber(sp.get("max_price")),
      min_rating: parseOptionalNumber(sp.get("min_rating")),
      max_eta_minutes: parseOptionalNumber(sp.get("max_eta_minutes")),
      min_spice: parseOptionalNumber(sp.get("min_spice")),
      include_closed: parseOptionalBool(sp.get("include_closed")),
    });

    return NextResponse.json({ restaurants });
  } catch (err) {
    return jsonError(err);
  }
}
