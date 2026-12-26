import { NextResponse } from "next/server";
import { query } from "@/db";

export async function GET() {
  try {
    await query("SELECT 1");
    return NextResponse.json({ ok: true, db: "connected" });
  } catch (err) {
    const message = err instanceof Error ? err.message : "DB error";
    return NextResponse.json(
      { ok: false, db: "disconnected", error: message },
      { status: 503 }
    );
  }
}
