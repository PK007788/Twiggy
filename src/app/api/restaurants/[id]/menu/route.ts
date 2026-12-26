import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, jsonError } from "@/lib/http";
import { getMenu } from "@/services/catalog";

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

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await authenticateRequest(req);
    const { id } = await context.params;
    const sp = req.nextUrl.searchParams;

    const menu = await getMenu(user, id, {
      query: sp.get("query") ?? sp.get("q") ?? undefined,
      veg: parseOptionalBool(sp.get("veg")),
      max_price: parseOptionalNumber(sp.get("max_price")),
      min_spice: parseOptionalNumber(sp.get("min_spice")),
      safe_only: parseOptionalBool(sp.get("safe_only")),
    });

    return NextResponse.json(menu);
  } catch (err) {
    return jsonError(err);
  }
}
