import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { NextRequest, NextResponse } from "next/server";
import { createTwiggyMcpServer } from "@/mcp/server";
import { resolveUserFromBearerToken, type UserProfile } from "@/services/auth";

export const dynamic = "force-dynamic";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-Id",
};

function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    headers.set(k, v);
  }
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

async function authenticateBearer(
  req: NextRequest
): Promise<{ user: UserProfile } | { errorResponse: Response }> {
  const authHeader = req.headers.get("authorization");
  if (!authHeader) {
    return {
      errorResponse: withCors(
        NextResponse.json(
          {
            jsonrpc: "2.0",
            error: {
              code: -32001,
              message: "Missing Authorization: Bearer <token> header.",
            },
            id: null,
          },
          {
            status: 401,
            headers: { "WWW-Authenticate": "Bearer" },
          }
        )
      ),
    };
  }

  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) {
    return {
      errorResponse: withCors(
        NextResponse.json(
          {
            jsonrpc: "2.0",
            error: {
              code: -32001,
              message: "Invalid Authorization header format.",
            },
            id: null,
          },
          {
            status: 401,
            headers: { "WWW-Authenticate": "Bearer" },
          }
        )
      ),
    };
  }

  const user = await resolveUserFromBearerToken(match[1].trim());
  if (!user) {
    return {
      errorResponse: withCors(
        NextResponse.json(
          {
            jsonrpc: "2.0",
            error: {
              code: -32001,
              message: "Invalid or revoked bearer token.",
            },
            id: null,
          },
          {
            status: 401,
            headers: { "WWW-Authenticate": "Bearer" },
          }
        )
      ),
    };
  }

  return { user };
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(req: NextRequest) {
  const auth = await authenticateBearer(req);
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }

  const server = createTwiggyMcpServer(auth.user);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  try {
    await server.connect(transport);
    const response = await transport.handleRequest(req);
    return withCors(response);
  } finally {
    await transport.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

export async function GET(req: NextRequest) {
  const auth = await authenticateBearer(req);
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }

  return withCors(
    NextResponse.json(
      {
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Method not allowed: stateless MCP endpoint uses POST.",
        },
        id: null,
      },
      { status: 405, headers: { Allow: "POST, OPTIONS" } }
    )
  );
}

export async function DELETE(req: NextRequest) {
  const auth = await authenticateBearer(req);
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }

  return withCors(
    NextResponse.json(
      {
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Method not allowed: stateless MCP server has no sessions.",
        },
        id: null,
      },
      { status: 405, headers: { Allow: "POST, OPTIONS" } }
    )
  );
}
