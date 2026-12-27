import { NextRequest, NextResponse } from "next/server";
import { UnauthorizedError } from "@/lib/errors";
import { authenticateRequest } from "@/lib/http";
import {
  createApiToken,
  resolveUserFromBearerToken,
  type UserProfile,
} from "@/services/auth";

export const GENIE_TOKEN_COOKIE = "twiggy_genie_token";

export interface GenieAuthContext {
  user: UserProfile;
  bearerToken: string;
  newlyMintedToken?: string;
}

export async function resolveGenieAuth(
  req: NextRequest
): Promise<GenieAuthContext> {
  const user = await authenticateRequest(req);

  const authHeader = req.headers.get("authorization");
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]) {
      return { user, bearerToken: match[1].trim() };
    }
    throw new UnauthorizedError("Invalid Authorization header format.");
  }

  const cachedCookieToken = req.cookies.get(GENIE_TOKEN_COOKIE)?.value;
  if (cachedCookieToken) {
    const resolved = await resolveUserFromBearerToken(cachedCookieToken);
    if (resolved && resolved.id === user.id) {
      return { user, bearerToken: cachedCookieToken };
    }
  }

  const created = await createApiToken(user.id, "genie-web-session", 1);
  return {
    user,
    bearerToken: created.token,
    newlyMintedToken: created.token,
  };
}

export function attachGenieTokenCookie(
  res: Response,
  token: string | undefined
): void {
  if (!token) return;
  if (res instanceof NextResponse) {
    res.cookies.set(GENIE_TOKEN_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 24 * 60 * 60,
    });
    return;
  }
  const cookieParts = [
    `${GENIE_TOKEN_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${24 * 60 * 60}`,
  ];
  if (process.env.NODE_ENV === "production") {
    cookieParts.push("Secure");
  }
  res.headers.append("Set-Cookie", cookieParts.join("; "));
}

export function resolveMcpUrl(req: NextRequest): URL {
  if (process.env.MCP_URL) {
    return new URL(process.env.MCP_URL);
  }
  const forwardedHost = req.headers.get("x-forwarded-host");
  const host = forwardedHost ?? req.headers.get("host");
  if (host) {
    const proto =
      req.headers.get("x-forwarded-proto") ??
      (host.startsWith("localhost") || host.startsWith("127.0.0.1")
        ? "http"
        : "https");
    return new URL("/mcp", `${proto}://${host}`);
  }
  if (process.env.VERCEL_URL) {
    return new URL("/mcp", `https://${process.env.VERCEL_URL}`);
  }
  return new URL("/mcp", req.nextUrl.origin);
}
