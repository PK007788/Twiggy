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

function isLocalhostHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1";
}

/**
 * Resolves the trusted MCP endpoint URL so Genie never sends user bearer tokens
 * to an untrusted Host / X-Forwarded-Host header.
 */
export function resolveMcpUrl(req: NextRequest): URL {
  if (process.env.MCP_URL) {
    const configured = new URL(process.env.MCP_URL);
    if (
      configured.protocol !== "https:" &&
      !isLocalhostHost(configured.hostname)
    ) {
      throw new Error("MCP_URL must use https (or localhost in dev).");
    }
    return configured;
  }

  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return new URL(
      "/mcp",
      `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    );
  }

  if (process.env.VERCEL_URL) {
    return new URL("/mcp", `https://${process.env.VERCEL_URL}`);
  }

  const originUrl = new URL(req.nextUrl.origin);
  if (isLocalhostHost(originUrl.hostname)) {
    return new URL("/mcp", originUrl.origin);
  }

  throw new Error("MCP_URL must be configured in production.");
}
