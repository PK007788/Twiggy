import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { tool, type ToolSet } from "ai";
import { z } from "zod";

export interface McpToolFailure {
  isError: true;
  error: string;
  message: string;
  details?: unknown;
}

export interface McpPlaceOrderResult {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: McpToolFailure;
}

function parseMcpToolResponse(raw: {
  isError?: boolean;
  structuredContent?: unknown;
  content?: Array<{ type: string; text?: string }>;
}): { ok: boolean; data?: Record<string, unknown>; error?: McpToolFailure } {
  const firstText = raw.content?.[0]?.text ?? "";
  let parsed: Record<string, unknown> = {};
  if (firstText) {
    try {
      parsed = JSON.parse(firstText) as Record<string, unknown>;
    } catch {
      parsed = { message: firstText };
    }
  }

  if (raw.isError) {
    return {
      ok: false,
      error: {
        isError: true,
        error: String(parsed.error ?? "TOOL_ERROR"),
        message: String(parsed.message ?? (firstText || "Tool call failed.")),
        ...(parsed.details !== undefined ? { details: parsed.details } : {}),
      },
    };
  }

  const structured =
    raw.structuredContent && typeof raw.structuredContent === "object"
      ? (raw.structuredContent as Record<string, unknown>)
      : parsed;

  return { ok: true, data: structured };
}

function compactSearchResult(data: Record<string, unknown>) {
  const restaurants = Array.isArray(data.restaurants) ? data.restaurants : [];
  return {
    city: data.city,
    count: data.count,
    restaurants: restaurants.slice(0, 5).map((r: Record<string, unknown>) => {
      const dishes = Array.isArray(r.matching_dishes) ? r.matching_dishes : [];
      return {
        id: r.id,
        name: r.name,
        cuisine: r.cuisine,
        rating: r.rating,
        min_eta: r.min_eta_minutes,
        dishes: dishes.slice(0, 4).map((d: Record<string, unknown>) => ({
          id: d.id,
          name: d.name,
          veg: d.veg_type,
          jain: d.jain_friendly,
          spice: d.spice_level,
          price: d.price,
          eta: d.eta_minutes,
          rating: d.rating,
        })),
      };
    }),
  };
}

function compactMenuResult(data: Record<string, unknown>) {
  const r = (data.restaurant ?? {}) as Record<string, unknown>;
  const dishes = Array.isArray(data.dishes) ? data.dishes : [];
  return {
    restaurant: {
      id: r.id,
      name: r.name,
      cuisine: r.cuisine,
      is_open: r.is_open,
      travel_min: r.travel_minutes,
    },
    safe_count: data.safe_count,
    dishes: dishes.slice(0, 12).map((d: Record<string, unknown>) => ({
      id: d.id,
      name: d.name,
      veg: d.veg_type,
      jain: d.jain_friendly,
      spice: d.spice_level,
      price: d.price,
      eta: d.eta_minutes,
      safe: d.is_safe,
      ...(d.is_safe ? {} : { why_unsafe: d.unsafe_reasons }),
    })),
  };
}

function compactCartResult(data: Record<string, unknown>) {
  const r = data.restaurant as Record<string, unknown> | null;
  const items = Array.isArray(data.items) ? data.items : [];
  const constraints = (data.constraints ?? {}) as Record<string, unknown>;
  return {
    restaurant: r ? { id: r.id, name: r.name, is_open: r.is_open } : null,
    items: items.map((i: Record<string, unknown>) => ({
      dish_id: i.dish_id,
      name: i.name,
      spice: i.spice_level,
      qty: i.quantity,
      price: i.unit_price,
      line_total: i.line_total,
    })),
    total: data.total_amount,
    eta_min: data.estimated_eta_minutes,
    cap: constraints.max_total_cap ?? null,
    extra_allergens: constraints.extra_allergens ?? [],
    warnings: data.warnings ?? [],
  };
}

function compactPreviewResult(data: Record<string, unknown>) {
  const r = (data.restaurant ?? {}) as Record<string, unknown>;
  const items = Array.isArray(data.items) ? data.items : [];
  return {
    confirmation_id: data.confirmation_id,
    restaurant: { id: r.id, name: r.name },
    items: items.map((i: Record<string, unknown>) => ({
      dish_id: i.dish_id,
      name: i.name,
      qty: i.quantity,
      line_total: i.line_total,
    })),
    total: data.total_amount,
    eta_min: data.estimated_eta_minutes,
    address: data.delivery_address,
    requires_over_limit_ack: data.requires_over_limit_ack,
    warnings: data.warnings ?? [],
  };
}

function compactOrderResult(data: Record<string, unknown>) {
  const r = (data.restaurant ?? {}) as Record<string, unknown>;
  const items = Array.isArray(data.items) ? data.items : [];
  return {
    order_id: data.id,
    status: data.status,
    restaurant: r.name,
    items: items.map((i: Record<string, unknown>) => ({
      name: i.dish_name,
      qty: i.quantity,
      line_total: i.line_total,
    })),
    total: data.total_amount,
    eta_min: data.estimated_eta_minutes,
    placed_at: data.placed_at,
  };
}

export async function createGenieMcpSession(opts: {
  mcpUrl: URL;
  bearerToken: string;
}) {
  const client = new Client({ name: "twiggy-genie-agent", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(opts.mcpUrl, {
    requestInit: {
      headers: {
        Authorization: `Bearer ${opts.bearerToken}`,
      },
    },
  });

  await client.connect(transport);

  async function invokeMcp(
    name: string,
    args: Record<string, unknown>,
    compactor: (d: Record<string, unknown>) => Record<string, unknown>
  ) {
    const cleanArgs = Object.fromEntries(
      Object.entries(args).filter(([, v]) => v !== undefined)
    );
    const res = await client.callTool({ name, arguments: cleanArgs });
    const parsed = parseMcpToolResponse(
      res as {
        isError?: boolean;
        structuredContent?: unknown;
        content?: Array<{ type: string; text?: string }>;
      }
    );
    if (!parsed.ok) {
      return parsed.error;
    }
    return compactor(parsed.data ?? {});
  }

  const optStr = (desc?: string) =>
    (desc ? z.string().describe(desc) : z.string())
      .nullish()
      .transform((v) => v ?? undefined);
  const optBool = () =>
    z
      .boolean()
      .nullish()
      .transform((v) => v ?? undefined);
  const optInt = (min?: number, max?: number, desc?: string) => {
    let s = z.number().int();
    if (min !== undefined) s = s.min(min);
    if (max !== undefined) s = s.max(max);
    if (desc) s = s.describe(desc);
    return s.nullish().transform((v) => v ?? undefined);
  };
  const optNum = (min?: number, max?: number) => {
    let s = z.number();
    if (min !== undefined) s = s.min(min);
    if (max !== undefined) s = s.max(max);
    return s.nullish().transform((v) => v ?? undefined);
  };

  // NOTE: place_order is intentionally NOT exposed to the LLM.
  const tools = {
    search_restaurants: tool({
      description:
        "Search open restaurants and safe dishes in the user's city. Enforces diet and allergens automatically.",
      inputSchema: z.object({
        query: optStr(
          "Dish, cuisine, or restaurant name ONLY (never pass adjectives like 'spicy', 'veg', 'fast', or 'cheap' here; use the numeric/boolean filters instead)"
        ),
        cuisine: optStr(),
        veg: optBool(),
        max_price: optInt(1),
        min_rating: optNum(0, 5),
        max_eta_minutes: optInt(1),
        min_spice: optInt(0, 5, "0 to 5; use 3 for 'spicy'"),
      }),
      execute: async (args) =>
        invokeMcp("search_restaurants", args, compactSearchResult),
    }),

    get_menu: tool({
      description:
        "Fetch a restaurant's menu with dish prices, spice levels (0-5), ETA, and safety flags.",
      inputSchema: z.object({
        restaurant_id: z.string().min(1),
        query: optStr(),
        veg: optBool(),
        max_price: optInt(1),
        min_spice: optInt(0, 5),
        safe_only: optBool(),
      }),
      execute: async (args) => invokeMcp("get_menu", args, compactMenuResult),
    }),

    add_to_cart: tool({
      description:
        "Add/update/remove a dish in cart. Use mode='set' with quantity=0 to remove, or quantity=2 for 'make it two'. Pass max_total or exclude_allergens for request-level constraints.",
      inputSchema: z.object({
        dish_id: z.string().min(1),
        quantity: z
          .number()
          .int()
          .min(0)
          .max(50)
          .nullish()
          .transform((v) => v ?? 1),
        mode: z
          .enum(["add", "set"])
          .nullish()
          .transform((v) => v ?? "add"),
        exclude_allergens: z
          .array(z.string().min(1))
          .nullish()
          .transform((v) => v ?? undefined),
        max_total: optInt(1),
        replace_cart: z
          .boolean()
          .nullish()
          .transform((v) => v ?? false),
      }),
      execute: async (args) =>
        invokeMcp("add_to_cart", args, compactCartResult),
    }),

    view_cart: tool({
      description: "View current cart items, total, ETA, and active constraints.",
      inputSchema: z.object({}),
      execute: async () => invokeMcp("view_cart", {}, compactCartResult),
    }),

    preview_order: tool({
      description:
        "Create an order preview and confirmation_id before asking the user to say 'yes'.",
      inputSchema: z.object({}),
      execute: async () =>
        invokeMcp("preview_order", {}, compactPreviewResult),
    }),

    track_order: tool({
      description: "Check the live status of a placed order.",
      inputSchema: z.object({
        order_id: z.string().min(1),
      }),
      execute: async (args) =>
        invokeMcp("track_order", args, compactOrderResult),
    }),

    cancel_order: tool({
      description: "Cancel an order that is still PLACED or ACCEPTED.",
      inputSchema: z.object({
        order_id: z.string().min(1),
      }),
      execute: async (args) =>
        invokeMcp("cancel_order", args, compactOrderResult),
    }),
  } satisfies ToolSet;

  async function callPlaceOrder(
    confirmationId: string,
    acknowledgeOverLimit: boolean
  ): Promise<McpPlaceOrderResult> {
    const res = await client.callTool({
      name: "place_order",
      arguments: {
        confirmation_id: confirmationId,
        acknowledge_over_limit: acknowledgeOverLimit,
      },
    });
    return parseMcpToolResponse(
      res as {
        isError?: boolean;
        structuredContent?: unknown;
        content?: Array<{ type: string; text?: string }>;
      }
    );
  }

  async function close(): Promise<void> {
    await client.close().catch(() => {});
  }

  return { tools, callPlaceOrder, close };
}
