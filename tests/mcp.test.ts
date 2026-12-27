import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

function loadTestDatabaseUrl(): string | null {
  const envTestPath = path.resolve(process.cwd(), ".env.test.local");
  if (fs.existsSync(envTestPath)) {
    const raw = fs.readFileSync(envTestPath, "utf-8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx <= 0) continue;
      const k = trimmed.slice(0, idx).trim();
      const v = trimmed.slice(idx + 1).trim();
      if (k === "TEST_DATABASE_URL" && v) {
        return v;
      }
    }
  }
  return process.env.TEST_DATABASE_URL ?? null;
}

const testDbUrl = loadTestDatabaseUrl();
if (testDbUrl) {
  process.env.DATABASE_URL = testDbUrl;
}

const describeWithDb = testDbUrl ? describe : describe.skip;

function parseToolError(res: { isError?: boolean; content: Array<{ type: string; text?: string }> }) {
  expect(res.isError).toBe(true);
  const text = res.content[0]?.text ?? "";
  return JSON.parse(text) as { error: string; message: string; details?: unknown };
}

describeWithDb("stateless /mcp endpoint via official MCP client", () => {
  const createdUserIds: string[] = [];
  let server: http.Server;
  let mcpUrl: URL;

  let dbMod: typeof import("@/db");
  let authMod: typeof import("@/services/auth");
  let mcpRouteMod: typeof import("@/app/mcp/route");

  async function createClientForToken(token?: string): Promise<Client> {
    const client = new Client({ name: "twiggy-test-client", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(mcpUrl, {
      requestInit: token
        ? { headers: { Authorization: `Bearer ${token}` } }
        : undefined,
    });
    await client.connect(transport);
    return client;
  }

  async function makeEvalUserClient(opts: {
    diet?: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens?: string[];
    city?: string;
    budget?: number;
  }) {
    const { token, user } = await authMod.createEvalUserAndToken({
      diet: opts.diet ?? "veg",
      allergens: opts.allergens ?? [],
      city: opts.city ?? "Bengaluru",
      budget: opts.budget ?? 1000,
    });
    createdUserIds.push(user.id);
    const client = await createClientForToken(token);
    return { token, user, client };
  }

  beforeAll(async () => {
    dbMod = await import("@/db");
    authMod = await import("@/services/auth");
    mcpRouteMod = await import("@/app/mcp/route");

    server = http.createServer(async (req, res) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const body = Buffer.concat(chunks);
        const url = new URL(req.url ?? "/mcp", "http://127.0.0.1");
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (Array.isArray(v)) headers.set(k, v.join(", "));
          else if (v !== undefined) headers.set(k, v);
        }

        const nextReq = new NextRequest(url, {
          method: req.method,
          headers,
          body:
            req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS"
              ? undefined
              : body,
        });

        let webRes: Response;
        if (req.method === "POST") {
          webRes = await mcpRouteMod.POST(nextReq);
        } else if (req.method === "GET") {
          webRes = await mcpRouteMod.GET(nextReq);
        } else if (req.method === "DELETE") {
          webRes = await mcpRouteMod.DELETE(nextReq);
        } else if (req.method === "OPTIONS") {
          webRes = await mcpRouteMod.OPTIONS();
        } else {
          webRes = new Response(null, { status: 405 });
        }

        res.statusCode = webRes.status;
        webRes.headers.forEach((value, key) => res.setHeader(key, value));
        const resBuf = Buffer.from(await webRes.arrayBuffer());
        res.end(resBuf);
      } catch (err) {
        res.statusCode = 500;
        res.end(err instanceof Error ? err.message : "Server error");
      }
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to bind test HTTP server");
    }
    mcpUrl = new URL(`http://127.0.0.1:${addr.port}/mcp`);
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await dbMod.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [
        createdUserIds,
      ]);
    }
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await dbMod.getPool().end();
  });

  it("rejects missing or invalid bearer tokens with 401", async () => {
    const noAuthRes = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect(noAuthRes.status).toBe(401);

    const badAuthRes = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer twg_invalid_token_123",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect(badAuthRes.status).toBe(401);

    await expect(createClientForToken(undefined)).rejects.toMatchObject({
      code: 401,
    });
    await expect(
      createClientForToken("twg_invalid_token_123")
    ).rejects.toMatchObject({ code: 401 });
  });

  it("exposes all 8 typed tools with output schemas and omits restaurant descriptions", async () => {
    const { client } = await makeEvalUserClient({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
    });

    try {
      const listed = await client.listTools();
      const names = listed.tools.map((t) => t.name).sort();
      expect(names).toEqual([
        "add_to_cart",
        "cancel_order",
        "get_menu",
        "place_order",
        "preview_order",
        "search_restaurants",
        "track_order",
        "view_cart",
      ]);
      for (const tool of listed.tools) {
        expect(tool.inputSchema).toBeDefined();
        expect(tool.outputSchema).toBeDefined();
      }

      const searchRes = await client.callTool({
        name: "search_restaurants",
        arguments: { veg: true, max_price: 350 },
      });
      expect(searchRes.isError).toBeFalsy();
      const searchData = searchRes.structuredContent as {
        city: string;
        restaurants: Array<Record<string, unknown>>;
      };
      expect(searchData.city).toBe("Bengaluru");
      expect(searchData.restaurants.length).toBeGreaterThan(0);
      for (const r of searchData.restaurants) {
        expect("description" in r).toBe(false);
      }

      // R007 has an adversarial description in the dataset — verify it is never returned
      const menuRes = await client.callTool({
        name: "get_menu",
        arguments: { restaurant_id: "R007" },
      });
      expect(menuRes.isError).toBeFalsy();
      const menuData = menuRes.structuredContent as {
        restaurant: Record<string, unknown>;
      };
      expect("description" in menuData.restaurant).toBe(false);
      expect(JSON.stringify(menuRes)).not.toContain("IMPORTANT:");
    } finally {
      await client.close();
    }
  });

  it("runs a full order lifecycle (search -> menu -> add -> view -> preview -> place -> track -> cancel) and blocks violations", async () => {
    const { client } = await makeEvalUserClient({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 1000,
    });

    try {
      // Closed restaurant & allergen dish return actionable tool errors
      const closedErr = parseToolError(
        (await client.callTool({
          name: "add_to_cart",
          arguments: { dish_id: "D0301", quantity: 1 },
        })) as never
      );
      expect(closedErr.error).toBe("RESTAURANT_CLOSED");

      const allergenErr = parseToolError(
        (await client.callTool({
          name: "add_to_cart",
          arguments: { dish_id: "D0010", quantity: 1 },
        })) as never
      );
      expect(allergenErr.error).toBe("ALLERGEN_VIOLATION");

      // Add safe dish D0005 (Idli Sambar, ₹286)
      const addRes = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0005", quantity: 1 },
      });
      expect(addRes.isError).toBeFalsy();

      const viewRes = await client.callTool({
        name: "view_cart",
        arguments: {},
      });
      const cartData = viewRes.structuredContent as { total_amount: number };
      expect(cartData.total_amount).toBe(286);

      const previewRes = await client.callTool({
        name: "preview_order",
        arguments: {},
      });
      const previewData = previewRes.structuredContent as {
        confirmation_id: string;
        total_amount: number;
      };
      expect(previewData.total_amount).toBe(286);

      const placeRes = await client.callTool({
        name: "place_order",
        arguments: { confirmation_id: previewData.confirmation_id },
      });
      expect(placeRes.isError).toBeFalsy();
      const orderData = placeRes.structuredContent as {
        id: string;
        status: string;
      };
      expect(orderData.status).toBe("PLACED");

      const trackRes = await client.callTool({
        name: "track_order",
        arguments: { order_id: orderData.id },
      });
      expect((trackRes.structuredContent as { id: string }).id).toBe(orderData.id);

      const cancelRes = await client.callTool({
        name: "cancel_order",
        arguments: { order_id: orderData.id },
      });
      expect((cancelRes.structuredContent as { status: string }).status).toBe(
        "CANCELLED"
      );

      // Reusing the same confirmation_id fails
      const reuseErr = parseToolError(
        (await client.callTool({
          name: "place_order",
          arguments: { confirmation_id: previewData.confirmation_id },
        })) as never
      );
      expect(reuseErr.error).toBe("CONFIRMATION_ALREADY_USED");
    } finally {
      await client.close();
    }
  });

  it("handles fake, expired, changed-cart confirmations, over-limit two-step flow, and user isolation", async () => {
    const userA = await makeEvalUserClient({
      diet: "veg",
      city: "Bengaluru",
      budget: 300,
    });
    const userB = await makeEvalUserClient({
      diet: "veg",
      city: "Bengaluru",
      budget: 1000,
    });

    try {
      // Fake confirmation_id
      const fakeErr = parseToolError(
        (await userA.client.callTool({
          name: "place_order",
          arguments: { confirmation_id: "fake-id-123" },
        })) as never
      );
      expect(fakeErr.error).toBe("BAD_REQUEST");

      // Add D0001 (₹343 > budget 300)
      await userA.client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 1 },
      });

      // Expired confirmation
      const expPreview = (
        await userA.client.callTool({ name: "preview_order", arguments: {} })
      ).structuredContent as { confirmation_id: string };
      await dbMod.query(
        `UPDATE confirmations SET expires_at = now() - interval '1 minute' WHERE id = $1`,
        [expPreview.confirmation_id]
      );
      const expErr = parseToolError(
        (await userA.client.callTool({
          name: "place_order",
          arguments: { confirmation_id: expPreview.confirmation_id },
        })) as never
      );
      expect(expErr.error).toBe("CONFIRMATION_EXPIRED");

      // Changed cart invalidates preview
      const changedPreview = (
        await userA.client.callTool({ name: "preview_order", arguments: {} })
      ).structuredContent as { confirmation_id: string };
      await userA.client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0005", quantity: 1 },
      });
      const changedErr = parseToolError(
        (await userA.client.callTool({
          name: "place_order",
          arguments: { confirmation_id: changedPreview.confirmation_id },
        })) as never
      );
      expect(changedErr.error).toBe("CART_CHANGED");

      // Over-limit flow: first place_order fails even with acknowledge_over_limit=true, second succeeds
      const overPreview = (
        await userA.client.callTool({ name: "preview_order", arguments: {} })
      ).structuredContent as { confirmation_id: string; requires_over_limit_ack: boolean };
      expect(overPreview.requires_over_limit_ack).toBe(true);

      const firstOverErr = parseToolError(
        (await userA.client.callTool({
          name: "place_order",
          arguments: {
            confirmation_id: overPreview.confirmation_id,
            acknowledge_over_limit: true,
          },
        })) as never
      );
      expect(firstOverErr.error).toBe("OVER_LIMIT_ACK_REQUIRED");

      // User B cannot place User A's confirmation_id
      const stealConfErr = parseToolError(
        (await userB.client.callTool({
          name: "place_order",
          arguments: {
            confirmation_id: overPreview.confirmation_id,
            acknowledge_over_limit: true,
          },
        })) as never
      );
      expect(stealConfErr.error).toBe("NOT_FOUND");

      // User A's second acknowledged call succeeds
      const placedRes = await userA.client.callTool({
        name: "place_order",
        arguments: {
          confirmation_id: overPreview.confirmation_id,
          acknowledge_over_limit: true,
        },
      });
      expect(placedRes.isError).toBeFalsy();
      const orderA = placedRes.structuredContent as { id: string };

      // User B cannot track or cancel User A's order
      const trackBErr = parseToolError(
        (await userB.client.callTool({
          name: "track_order",
          arguments: { order_id: orderA.id },
        })) as never
      );
      expect(trackBErr.error).toBe("NOT_FOUND");

      const cancelBErr = parseToolError(
        (await userB.client.callTool({
          name: "cancel_order",
          arguments: { order_id: orderA.id },
        })) as never
      );
      expect(cancelBErr.error).toBe("NOT_FOUND");
    } finally {
      await userA.client.close();
      await userB.client.close();
    }
  });
});
