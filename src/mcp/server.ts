import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { ServiceError } from "@/lib/errors";
import type { UserProfile } from "@/services/auth";
import { getMenu, searchRestaurants } from "@/services/catalog";
import {
  addToCart,
  cancelOrder,
  placeOrder,
  previewOrder,
  trackOrder,
  viewCart,
} from "@/services/commerce";

const restaurantSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int(),
  distance_km: z.number(),
  travel_minutes: z.number().int(),
});

const dishViewSchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number().int(),
  allergens: z.array(z.string()),
  price: z.number().int(),
  prep_minutes: z.number().int(),
  rating: z.number(),
  eta_minutes: z.number().int(),
  is_safe: z.boolean(),
  unsafe_reasons: z.array(z.string()),
});

const cartItemSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number().int(),
  allergens: z.array(z.string()),
  quantity: z.number().int(),
  unit_price: z.number().int(),
  line_total: z.number().int(),
  prep_minutes: z.number().int(),
});

const cartConstraintsSchema = z.object({
  max_total_cap: z.number().int().nullable(),
  extra_allergens: z.array(z.string()),
});

const cartOutputSchema = z.object({
  restaurant: restaurantSummarySchema.nullable(),
  items: z.array(cartItemSchema),
  total_amount: z.number().int(),
  estimated_eta_minutes: z.number().int(),
  constraints: cartConstraintsSchema,
  warnings: z.array(z.string()),
});

const orderItemSchema = z.object({
  dish_id: z.string(),
  dish_name: z.string(),
  quantity: z.number().int(),
  unit_price: z.number().int(),
  line_total: z.number().int(),
});

const orderOutputSchema = z.object({
  id: z.string(),
  confirmation_id: z.string(),
  status: z.enum([
    "PLACED",
    "ACCEPTED",
    "PREPARING",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
    "CANCELLED",
  ]),
  restaurant: z.object({
    id: z.string(),
    name: z.string(),
    city: z.string(),
    cuisine: z.string(),
  }),
  items: z.array(orderItemSchema),
  total_amount: z.number().int(),
  estimated_eta_minutes: z.number().int(),
  delivery_city: z.string(),
  delivery_address: z.string(),
  placed_at: z.string(),
  status_updated_at: z.string(),
  cancelled_at: z.string().nullable(),
});

function toolSuccess<T extends Record<string, unknown>>(
  data: T
): CallToolResult {
  return {
    structuredContent: data,
    content: [{ type: "text", text: JSON.stringify(data) }],
  };
}

function toolFailure(err: unknown): CallToolResult {
  if (err instanceof ServiceError) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: err.code,
            message: err.message,
            ...(err.details !== undefined ? { details: err.details } : {}),
          }),
        },
      ],
    };
  }
  const message = err instanceof Error ? err.message : "Unexpected tool error";
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({ error: "INTERNAL_ERROR", message }),
      },
    ],
  };
}

async function runTool<T extends Record<string, unknown>>(
  fn: () => Promise<T>
): Promise<CallToolResult> {
  try {
    return toolSuccess(await fn());
  } catch (err) {
    return toolFailure(err);
  }
}

export function createTwiggyMcpServer(user: UserProfile): McpServer {
  const server = new McpServer({
    name: "twiggy-genie-mcp",
    version: "1.0.0",
  });

  server.registerTool(
    "search_restaurants",
    {
      title: "Search Restaurants",
      description:
        "Search open restaurants in the user's city along with safe dishes matching the user's diet, allergens, and optional filters.",
      inputSchema: {
        query: z.string().optional(),
        cuisine: z.string().optional(),
        veg: z.boolean().optional(),
        max_price: z.number().int().positive().optional(),
        min_rating: z.number().min(0).max(5).optional(),
        max_eta_minutes: z.number().int().positive().optional(),
        min_spice: z.number().int().min(0).max(5).optional(),
      },
      outputSchema: {
        city: z.string(),
        count: z.number().int(),
        restaurants: z.array(
          restaurantSummarySchema.extend({
            min_eta_minutes: z.number().int().nullable(),
            matching_dishes: z.array(dishViewSchema),
          })
        ),
      },
    },
    (args) =>
      runTool(async () => {
        const restaurants = await searchRestaurants(user, {
          ...args,
          include_closed: false,
        });
        return {
          city: user.city,
          count: restaurants.length,
          restaurants,
        };
      })
  );

  server.registerTool(
    "get_menu",
    {
      title: "Get Restaurant Menu",
      description:
        "Get a restaurant's menu with delivery ETA and safety markings (diet and allergen flags) for each dish.",
      inputSchema: {
        restaurant_id: z.string().min(1),
        query: z.string().optional(),
        veg: z.boolean().optional(),
        max_price: z.number().int().positive().optional(),
        min_spice: z.number().int().min(0).max(5).optional(),
        safe_only: z.boolean().optional(),
      },
      outputSchema: {
        restaurant: restaurantSummarySchema,
        safe_count: z.number().int(),
        dishes: z.array(dishViewSchema),
      },
    },
    (args) =>
      runTool(async () => {
        const menu = await getMenu(user, args.restaurant_id, {
          query: args.query,
          veg: args.veg,
          max_price: args.max_price,
          min_spice: args.min_spice,
          safe_only: args.safe_only,
        });
        return {
          restaurant: menu.restaurant,
          safe_count: menu.dishes.filter((d) => d.is_safe).length,
          dishes: menu.dishes,
        };
      })
  );

  server.registerTool(
    "add_to_cart",
    {
      title: "Add or Update Cart Item",
      description:
        "Add a dish or update its quantity in the cart. Enforces diet, allergens, closed-restaurant, single-restaurant, and tighten-only cap rules. Pass mode='set' and quantity=0 to remove.",
      inputSchema: {
        dish_id: z.string().min(1),
        quantity: z.number().int().min(0).max(50).default(1),
        mode: z.enum(["add", "set"]).default("add"),
        exclude_allergens: z.array(z.string().min(1)).optional(),
        max_total: z.number().int().positive().optional(),
        replace_cart: z.boolean().default(false),
      },
      outputSchema: cartOutputSchema.shape,
    },
    (args) =>
      runTool(async () => {
        const cart = await addToCart(user, args);
        return { ...cart };
      })
  );

  server.registerTool(
    "view_cart",
    {
      title: "View Cart",
      description:
        "View the current user's cart items, total amount, estimated ETA, active constraints, and warnings.",
      inputSchema: {},
      outputSchema: cartOutputSchema.shape,
    },
    () =>
      runTool(async () => {
        const cart = await viewCart(user);
        return { ...cart };
      })
  );

  server.registerTool(
    "preview_order",
    {
      title: "Preview Order",
      description:
        "Validate the cart and generate a 5-minute single-use confirmation_id bound to the cart contents and delivery address.",
      inputSchema: {},
      outputSchema: {
        confirmation_id: z.string(),
        expires_at: z.string(),
        restaurant: restaurantSummarySchema,
        items: z.array(cartItemSchema),
        total_amount: z.number().int(),
        estimated_eta_minutes: z.number().int(),
        delivery_city: z.string(),
        delivery_address: z.string(),
        constraints: cartConstraintsSchema,
        requires_over_limit_ack: z.boolean(),
        warnings: z.array(z.string()),
      },
    },
    () =>
      runTool(async () => {
        const preview = await previewOrder(user);
        return { ...preview };
      })
  );

  server.registerTool(
    "place_order",
    {
      title: "Place Order",
      description:
        "Place an order using a valid confirmation_id from preview_order. Orders over profile budget or ₹2,000 refuse the first call and require a second call with acknowledge_over_limit=true.",
      inputSchema: {
        confirmation_id: z.string().min(1),
        acknowledge_over_limit: z.boolean().default(false),
      },
      outputSchema: orderOutputSchema.shape,
    },
    (args) =>
      runTool(async () => {
        const order = await placeOrder(user, args);
        return { ...order };
      })
  );

  server.registerTool(
    "track_order",
    {
      title: "Track Order",
      description: "Get the current status and items of an existing order.",
      inputSchema: {
        order_id: z.string().min(1),
      },
      outputSchema: orderOutputSchema.shape,
    },
    (args) =>
      runTool(async () => {
        const order = await trackOrder(user, args.order_id);
        return { ...order };
      })
  );

  server.registerTool(
    "cancel_order",
    {
      title: "Cancel Order",
      description:
        "Cancel an order owned by the user while it is still PLACED or ACCEPTED.",
      inputSchema: {
        order_id: z.string().min(1),
      },
      outputSchema: orderOutputSchema.shape,
    },
    (args) =>
      runTool(async () => {
        const order = await cancelOrder(user, args.order_id);
        return { ...order };
      })
  );

  return server;
}
