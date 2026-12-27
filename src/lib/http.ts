import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { signSessionToken, verifySessionToken } from "@/lib/crypto";
import {
  BadRequestError,
  RateLimitError,
  ServiceError,
  UnauthorizedError,
} from "@/lib/errors";
import {
  getUserById,
  resolveUserFromBearerToken,
  type UserProfile,
} from "@/services/auth";

export const SESSION_COOKIE_NAME = "twiggy_session";

export function setSessionCookie(res: NextResponse, userId: string): void {
  const token = signSessionToken(userId);
  res.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 7 * 24 * 60 * 60,
  });
}

export function clearSessionCookie(res: NextResponse): void {
  res.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}

export async function authenticateRequest(
  req: NextRequest
): Promise<UserProfile> {
  const authHeader = req.headers.get("authorization");
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match || !match[1]) {
      throw new UnauthorizedError("Invalid Authorization header format.");
    }
    const user = await resolveUserFromBearerToken(match[1].trim());
    if (!user) {
      throw new UnauthorizedError("Invalid or revoked bearer token.");
    }
    return user;
  }

  const sessionCookie = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (sessionCookie) {
    const payload = verifySessionToken(sessionCookie);
    if (payload) {
      const user = await getUserById(payload.userId);
      if (user) return user;
    }
  }

  throw new UnauthorizedError("Authentication required.");
}

export async function parseJsonBody<T>(
  req: NextRequest,
  schema: { parse: (val: unknown) => T }
): Promise<T> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new BadRequestError("Invalid JSON request body.");
  }
  return schema.parse(raw);
}

export function jsonError(err: unknown): NextResponse {
  if (err instanceof RateLimitError) {
    return NextResponse.json(
      {
        error: {
          code: err.code,
          message: err.message,
          details: err.details,
        },
      },
      {
        status: 429,
        headers: { "Retry-After": String(err.retryAfterSeconds) },
      }
    );
  }

  if (err instanceof ServiceError) {
    return NextResponse.json(
      {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      },
      { status: err.status }
    );
  }

  if (err instanceof ZodError) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
          details: err.issues,
        },
      },
      { status: 400 }
    );
  }

  console.error("Unhandled API error:", err);
  return NextResponse.json(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "Internal server error",
      },
    },
    { status: 500 }
  );
}
