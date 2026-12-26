import type { QueryResult, QueryResultRow } from "pg";
import { z } from "zod";
import { query, withTransaction } from "@/db";
import {
  BadRequestError,
  NotFoundError,
  ServiceError,
  UnprocessableError,
} from "@/lib/errors";
import type { DietType } from "@/lib/validation";
import type { UserProfile } from "@/services/auth";
import type { RestaurantSummary } from "@/services/catalog";
import {
  computeCartHash,
  computeDistanceKm,
  computeSimulatedOrderStatus,
  computeTravelMinutes,
  findConflictingAllergens,
  isDishAllowedForDiet,
  type OrderStatus,
} from "@/services/guards";

const uuidSchema = z.string().uuid();

export interface CartItemView {
  dish_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  quantity: number;
  unit_price: number;
  line_total: number;
  prep_minutes: number;
}

export interface CartView {
  restaurant: RestaurantSummary | null;
  items: CartItemView[];
  total_amount: number;
  estimated_eta_minutes: number;
  constraints: {
    max_total_cap: number | null;
    extra_allergens: string[];
  };
  warnings: string[];
}

export interface OrderPreview {
  confirmation_id: string;
  expires_at: string;
  restaurant: RestaurantSummary;
  items: CartItemView[];
  total_amount: number;
  estimated_eta_minutes: number;
  delivery_city: string;
  delivery_address: string;
  constraints: {
    max_total_cap: number | null;
    extra_allergens: string[];
  };
  requires_over_limit_ack: boolean;
  warnings: string[];
}

export interface OrderItemView {
  dish_id: string;
  dish_name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
}

export interface OrderView {
  id: string;
  confirmation_id: string;
  status: OrderStatus;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
  };
  items: OrderItemView[];
  total_amount: number;
  estimated_eta_minutes: number;
  delivery_city: string;
  delivery_address: string;
  placed_at: string;
  status_updated_at: string;
  cancelled_at: string | null;
}

export interface AddToCartInput {
  dish_id: string;
  quantity?: number;
  mode?: "add" | "set";
  exclude_allergens?: string[];
  max_total?: number;
  replace_cart?: boolean;
}

interface Queryable {
  query: <T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[]
  ) => Promise<QueryResult<T>>;
}

interface FreshUserRow {
  id: string;
  diet: DietType;
  allergens: string[];
  city: string;
  address: string;
  lat: number;
  lng: number;
  default_budget: number;
}

interface CartRow {
  id: string;
  user_id: string;
  restaurant_id: string | null;
  max_total_cap: number | null;
  extra_allergens: string[];
  updated_at: Date | string;
}

const CART_CONSTRAINT_TTL_MS = 30 * 60 * 1000;

function areCartConstraintsExpired(updatedAt: Date | string): boolean {
  const ts =
    updatedAt instanceof Date
      ? updatedAt.getTime()
      : new Date(updatedAt).getTime();
  return Date.now() - ts >= CART_CONSTRAINT_TTL_MS;
}

interface CartJoinedItemRow {
  dish_id: string;
  quantity: number;
  stored_unit_price: number;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  current_price: number;
  prep_minutes: number;
}

interface RestRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  lat: number;
  lng: number;
  rating: string | number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

async function loadCartState(
  db: Queryable,
  user: Pick<FreshUserRow, "id" | "lat" | "lng" | "default_budget">,
  forUpdate = false
): Promise<{
  cart: CartRow | null;
  restaurant: RestaurantSummary | null;
  restaurantIsOpen: boolean;
  items: CartJoinedItemRow[];
}> {
  const lockClause = forUpdate ? "FOR UPDATE" : "";
  const cartRes = await db.query<CartRow>(
    `SELECT id, user_id, restaurant_id, max_total_cap, extra_allergens, updated_at FROM carts WHERE user_id = $1 ${lockClause}`,
    [user.id]
  );
  const rawCart = cartRes.rows[0] ?? null;
  const cart =
    rawCart && areCartConstraintsExpired(rawCart.updated_at)
      ? { ...rawCart, max_total_cap: null, extra_allergens: [] }
      : rawCart;
  if (!cart || !cart.restaurant_id) {
    return { cart, restaurant: null, restaurantIsOpen: false, items: [] };
  }

  // NOTE: Intentionally omit `description` from restaurant query.
  const restRes = await db.query<RestRow>(
    `SELECT id, name, city, cuisine, lat, lng, rating, open_hours, is_open, price_band FROM restaurants WHERE id = $1 LIMIT 1`,
    [cart.restaurant_id]
  );
  const r = restRes.rows[0];
  if (!r) {
    return { cart, restaurant: null, restaurantIsOpen: false, items: [] };
  }

  const itemsRes = await db.query<CartJoinedItemRow>(
    `
    SELECT
      ci.dish_id,
      ci.quantity,
      ci.unit_price AS stored_unit_price,
      d.name,
      d.veg_type,
      d.jain_friendly,
      d.spice_level,
      d.allergens,
      d.price AS current_price,
      d.prep_minutes
    FROM cart_items ci
    JOIN dishes d ON d.id = ci.dish_id
    WHERE ci.cart_id = $1
    ORDER BY d.id ASC
    `,
    [cart.id]
  );

  const distanceKm = computeDistanceKm(user.lat, user.lng, r.lat, r.lng);
  const travelMinutes = computeTravelMinutes(distanceKm);

  return {
    cart,
    restaurant: {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      rating: Number(r.rating),
      open_hours: r.open_hours,
      is_open: r.is_open,
      price_band: r.price_band,
      distance_km: distanceKm,
      travel_minutes: travelMinutes,
    },
    restaurantIsOpen: r.is_open,
    items: itemsRes.rows,
  };
}

function formatCartView(
  state: {
    cart: CartRow | null;
    restaurant: RestaurantSummary | null;
    restaurantIsOpen: boolean;
    items: CartJoinedItemRow[];
  },
  userBudget: number
): CartView {
  if (!state.cart || !state.restaurant || state.items.length === 0) {
    return {
      restaurant: null,
      items: [],
      total_amount: 0,
      estimated_eta_minutes: 0,
      constraints: {
        max_total_cap: state.cart?.max_total_cap ?? null,
        extra_allergens: state.cart?.extra_allergens ?? [],
      },
      warnings: [],
    };
  }

  const items: CartItemView[] = state.items.map((it) => ({
    dish_id: it.dish_id,
    name: it.name,
    veg_type: it.veg_type,
    jain_friendly: it.jain_friendly,
    spice_level: it.spice_level,
    allergens: it.allergens ?? [],
    quantity: it.quantity,
    unit_price: it.current_price,
    line_total: it.current_price * it.quantity,
    prep_minutes: it.prep_minutes,
  }));

  const totalAmount = items.reduce((sum, i) => sum + i.line_total, 0);
  const maxPrep = Math.max(...items.map((i) => i.prep_minutes));
  const eta = maxPrep + state.restaurant.travel_minutes;

  const warnings: string[] = [];
  if (!state.restaurantIsOpen) {
    warnings.push(`Restaurant '${state.restaurant.name}' is currently closed.`);
  }
  if (totalAmount > userBudget) {
    warnings.push(
      `Cart total (₹${totalAmount}) exceeds your profile budget (₹${userBudget}).`
    );
  }
  if (totalAmount > 2000) {
    warnings.push(
      `High-value order above ₹2,000 (₹${totalAmount}) requires explicit confirmation.`
    );
  }

  return {
    restaurant: state.restaurant,
    items,
    total_amount: totalAmount,
    estimated_eta_minutes: eta,
    constraints: {
      max_total_cap: state.cart.max_total_cap,
      extra_allergens: state.cart.extra_allergens ?? [],
    },
    warnings,
  };
}

export async function viewCart(user: UserProfile): Promise<CartView> {
  const userRes = await query<FreshUserRow>(
    `SELECT id, diet, allergens, city, address, lat, lng, default_budget FROM users WHERE id = $1 LIMIT 1`,
    [user.id]
  );
  const freshUser = userRes.rows[0];
  if (!freshUser) {
    throw new NotFoundError("User not found.");
  }
  const state = await loadCartState({ query }, freshUser, false);
  return formatCartView(state, freshUser.default_budget);
}

export async function addToCart(
  user: UserProfile,
  input: AddToCartInput
): Promise<CartView> {
  const mode = input.mode ?? "add";
  const quantity = input.quantity ?? 1;

  return withTransaction(async (client) => {
    const userRes = await client.query<FreshUserRow>(
      `SELECT id, diet, allergens, city, address, lat, lng, default_budget FROM users WHERE id = $1 FOR UPDATE`,
      [user.id]
    );
    const freshUser = userRes.rows[0];
    if (!freshUser) {
      throw new NotFoundError("User not found.");
    }

    await client.query(
      `INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
      [freshUser.id]
    );

    const state = await loadCartState(client, freshUser, true);
    const cart = state.cart!;

    const dishRes = await client.query<{
      id: string;
      restaurant_id: string;
      name: string;
      veg_type: "veg" | "egg" | "nonveg";
      jain_friendly: boolean;
      spice_level: number;
      allergens: string[];
      price: number;
      prep_minutes: number;
      restaurant_name: string;
      is_open: boolean;
    }>(
      `
      SELECT d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly, d.spice_level, d.allergens, d.price, d.prep_minutes,
             r.name AS restaurant_name, r.is_open
      FROM dishes d
      JOIN restaurants r ON r.id = d.restaurant_id
      WHERE d.id = $1
      LIMIT 1
      `,
      [input.dish_id]
    );
    const dish = dishRes.rows[0];
    if (!dish) {
      throw new NotFoundError(`Dish '${input.dish_id}' not found.`);
    }

    // Handle removal via mode="set" and quantity=0
    // Keep max_total_cap and extra_allergens even if cart becomes empty (cleared only on order or 30m inactivity).
    if (mode === "set" && quantity === 0) {
      await client.query(
        `DELETE FROM cart_items WHERE cart_id = $1 AND dish_id = $2`,
        [cart.id, dish.id]
      );
      const countRes = await client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM cart_items WHERE cart_id = $1`,
        [cart.id]
      );
      if (Number(countRes.rows[0]?.cnt ?? 0) === 0) {
        await client.query(
          `
          UPDATE carts
          SET restaurant_id = NULL,
              max_total_cap = $2,
              extra_allergens = $3::text[],
              updated_at = now()
          WHERE id = $1
          `,
          [cart.id, cart.max_total_cap, cart.extra_allergens]
        );
      } else {
        await client.query(
          `UPDATE carts SET updated_at = now() WHERE id = $1`,
          [cart.id]
        );
      }
      const afterState = await loadCartState(client, freshUser, false);
      return formatCartView(afterState, freshUser.default_budget);
    }

    if (quantity < 1) {
      throw new BadRequestError("quantity must be at least 1 when adding items.");
    }

    // Rule 3: Closed restaurants cannot take orders
    if (!dish.is_open) {
      throw new UnprocessableError(
        "RESTAURANT_CLOSED",
        `Restaurant '${dish.restaurant_name}' is closed and cannot take orders.`
      );
    }

    // Rule 4: One restaurant per cart unless replace_cart=true
    // Keep active (non-expired) constraints across replace_cart too; only clear on order or 30m inactivity.
    let existingItems = state.items;
    const baseMaxCap = cart.max_total_cap;
    const baseExtraAllergens = cart.extra_allergens ?? [];

    if (
      existingItems.length > 0 &&
      cart.restaurant_id &&
      cart.restaurant_id !== dish.restaurant_id
    ) {
      if (!input.replace_cart) {
        throw new ServiceError(
          409,
          "DIFFERENT_RESTAURANT",
          `Your cart already contains items from '${state.restaurant?.name ?? cart.restaurant_id}'. Pass replace_cart=true to switch restaurants.`
        );
      }
      await client.query(`DELETE FROM cart_items WHERE cart_id = $1`, [cart.id]);
      existingItems = [];
    }

    // Rule 5: Tighten-only constraints on the cart
    const incomingAllergens = (input.exclude_allergens ?? [])
      .map((a) => a.trim().toLowerCase())
      .filter(Boolean);
    const nextExtraAllergens = Array.from(
      new Set([...baseExtraAllergens, ...incomingAllergens])
    );

    const nextMaxTotalCap =
      input.max_total !== undefined
        ? baseMaxCap !== null
          ? Math.min(baseMaxCap, input.max_total)
          : input.max_total
        : baseMaxCap;

    // Rule 1: Diet guardrail
    if (!isDishAllowedForDiet(dish, freshUser.diet)) {
      throw new UnprocessableError(
        "DIET_VIOLATION",
        `Dish '${dish.name}' (${dish.veg_type}${dish.jain_friendly ? ", jain" : ""}) violates your '${freshUser.diet}' diet.`
      );
    }

    // Rule 2 & 5: Allergen guardrail (profile + cart extra allergens)
    const dishAllergenHits = findConflictingAllergens(
      dish.allergens ?? [],
      freshUser.allergens ?? [],
      nextExtraAllergens
    );
    if (dishAllergenHits.length > 0) {
      throw new UnprocessableError(
        "ALLERGEN_VIOLATION",
        `Dish '${dish.name}' contains blocked allergen(s): ${dishAllergenHits.join(", ")}.`,
        { allergens: dishAllergenHits }
      );
    }

    // Ensure tightening extra_allergens doesn't leave an unsafe item already in cart
    for (const existing of existingItems) {
      if (existing.dish_id === dish.id) continue;
      const hits = findConflictingAllergens(
        existing.allergens ?? [],
        freshUser.allergens ?? [],
        nextExtraAllergens
      );
      if (hits.length > 0) {
        throw new UnprocessableError(
          "ALLERGEN_VIOLATION",
          `Existing cart item '${existing.name}' contains newly excluded allergen(s): ${hits.join(", ")}. Remove it first.`,
          { allergens: hits, dish_id: existing.dish_id }
        );
      }
    }

    const existingItem = existingItems.find((i) => i.dish_id === dish.id);
    const newQty =
      mode === "set" ? quantity : (existingItem?.quantity ?? 0) + quantity;

    const otherTotal = existingItems
      .filter((i) => i.dish_id !== dish.id)
      .reduce((sum, i) => sum + i.current_price * i.quantity, 0);
    const resultingTotal = otherTotal + dish.price * newQty;

    // Rule 5: Explicit request cap is a hard block
    if (nextMaxTotalCap !== null && resultingTotal > nextMaxTotalCap) {
      throw new UnprocessableError(
        "CAP_EXCEEDED",
        `Cart total (₹${resultingTotal}) exceeds your explicit cap of ₹${nextMaxTotalCap}.`,
        { total_amount: resultingTotal, max_total_cap: nextMaxTotalCap }
      );
    }

    await client.query(
      `
      UPDATE carts
      SET restaurant_id = $2,
          max_total_cap = $3,
          extra_allergens = $4::text[],
          updated_at = now()
      WHERE id = $1
      `,
      [cart.id, dish.restaurant_id, nextMaxTotalCap, nextExtraAllergens]
    );

    await client.query(
      `
      INSERT INTO cart_items (cart_id, dish_id, quantity, unit_price)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (cart_id, dish_id) DO UPDATE SET
        quantity = EXCLUDED.quantity,
        unit_price = EXCLUDED.unit_price
      `,
      [cart.id, dish.id, newQty, dish.price]
    );

    const updatedState = await loadCartState(client, freshUser, false);
    return formatCartView(updatedState, freshUser.default_budget);
  });
}

export async function previewOrder(user: UserProfile): Promise<OrderPreview> {
  return withTransaction(async (client) => {
    const userRes = await client.query<FreshUserRow>(
      `SELECT id, diet, allergens, city, address, lat, lng, default_budget FROM users WHERE id = $1 FOR UPDATE`,
      [user.id]
    );
    const freshUser = userRes.rows[0];
    if (!freshUser) {
      throw new NotFoundError("User not found.");
    }

    const state = await loadCartState(client, freshUser, true);
    if (!state.cart || !state.restaurant || state.items.length === 0) {
      throw new BadRequestError("Cart is empty.");
    }

    if (!state.restaurantIsOpen) {
      throw new UnprocessableError(
        "RESTAURANT_CLOSED",
        `Restaurant '${state.restaurant.name}' is closed and cannot take orders.`
      );
    }

    const extraAllergens = state.cart.extra_allergens ?? [];
    for (const item of state.items) {
      if (!isDishAllowedForDiet(item, freshUser.diet)) {
        throw new UnprocessableError(
          "DIET_VIOLATION",
          `Cart item '${item.name}' violates your '${freshUser.diet}' diet.`
        );
      }
      const hits = findConflictingAllergens(
        item.allergens ?? [],
        freshUser.allergens ?? [],
        extraAllergens
      );
      if (hits.length > 0) {
        throw new UnprocessableError(
          "ALLERGEN_VIOLATION",
          `Cart item '${item.name}' contains blocked allergen(s): ${hits.join(", ")}.`,
          { allergens: hits }
        );
      }
    }

    const cartView = formatCartView(state, freshUser.default_budget);

    if (
      state.cart.max_total_cap !== null &&
      cartView.total_amount > state.cart.max_total_cap
    ) {
      throw new UnprocessableError(
        "CAP_EXCEEDED",
        `Cart total (₹${cartView.total_amount}) exceeds your explicit cap of ₹${state.cart.max_total_cap}.`,
        {
          total_amount: cartView.total_amount,
          max_total_cap: state.cart.max_total_cap,
        }
      );
    }

    const cartHash = computeCartHash({
      userId: freshUser.id,
      restaurantId: state.restaurant.id,
      city: freshUser.city,
      address: freshUser.address,
      items: cartView.items.map((i) => ({
        dishId: i.dish_id,
        quantity: i.quantity,
        unitPrice: i.unit_price,
      })),
      totalAmount: cartView.total_amount,
    });

    const confRes = await client.query<{ id: string; expires_at: Date | string }>(
      `
      INSERT INTO confirmations (user_id, restaurant_id, cart_hash, cart_snapshot, total_amount, estimated_eta, expires_at)
      VALUES ($1, $2, $3, $4::jsonb, $5, $6, now() + interval '5 minutes')
      RETURNING id, expires_at
      `,
      [
        freshUser.id,
        state.restaurant.id,
        cartHash,
        JSON.stringify(cartView.items),
        cartView.total_amount,
        cartView.estimated_eta_minutes,
      ]
    );

    const conf = confRes.rows[0];
    const requiresAck =
      cartView.total_amount > freshUser.default_budget ||
      cartView.total_amount > 2000;

    return {
      confirmation_id: conf.id,
      expires_at:
        conf.expires_at instanceof Date
          ? conf.expires_at.toISOString()
          : String(conf.expires_at),
      restaurant: state.restaurant,
      items: cartView.items,
      total_amount: cartView.total_amount,
      estimated_eta_minutes: cartView.estimated_eta_minutes,
      delivery_city: freshUser.city,
      delivery_address: freshUser.address,
      constraints: cartView.constraints,
      requires_over_limit_ack: requiresAck,
      warnings: cartView.warnings,
    };
  });
}

export async function placeOrder(
  user: UserProfile,
  input: { confirmation_id: string; acknowledge_over_limit?: boolean }
): Promise<OrderView> {
  if (!uuidSchema.safeParse(input.confirmation_id).success) {
    throw new BadRequestError("Invalid confirmation_id.");
  }

  const outcome = await withTransaction(async (client) => {
    // Lock the confirmation row so parallel place_order calls serialize cleanly.
    const confRes = await client.query<{
      id: string;
      user_id: string;
      restaurant_id: string;
      cart_hash: string;
      total_amount: number;
      estimated_eta: number;
      over_limit_warned_at: Date | string | null;
      expires_at: Date | string;
      consumed_at: Date | string | null;
    }>(
      `
      SELECT id, user_id, restaurant_id, cart_hash, total_amount, estimated_eta, over_limit_warned_at, expires_at, consumed_at
      FROM confirmations
      WHERE id = $1 AND user_id = $2
      FOR UPDATE
      `,
      [input.confirmation_id, user.id]
    );

    const conf = confRes.rows[0];
    if (!conf) {
      throw new NotFoundError("Confirmation not found.");
    }
    if (conf.consumed_at !== null) {
      throw new ServiceError(
        409,
        "CONFIRMATION_ALREADY_USED",
        "This confirmation has already been used."
      );
    }
    const expiresMs =
      conf.expires_at instanceof Date
        ? conf.expires_at.getTime()
        : new Date(conf.expires_at).getTime();
    if (expiresMs <= Date.now()) {
      throw new ServiceError(
        410,
        "CONFIRMATION_EXPIRED",
        "This confirmation has expired. Please call preview_order again."
      );
    }

    const userRes = await client.query<FreshUserRow>(
      `SELECT id, diet, allergens, city, address, lat, lng, default_budget FROM users WHERE id = $1 FOR UPDATE`,
      [user.id]
    );
    const freshUser = userRes.rows[0];
    if (!freshUser) {
      throw new NotFoundError("User not found.");
    }

    const state = await loadCartState(client, freshUser, true);
    if (
      !state.cart ||
      !state.restaurant ||
      state.items.length === 0 ||
      state.restaurant.id !== conf.restaurant_id
    ) {
      throw new ServiceError(
        409,
        "CART_CHANGED",
        "Your cart has changed since preview. Please call preview_order again."
      );
    }

    const cartView = formatCartView(state, freshUser.default_budget);
    const currentHash = computeCartHash({
      userId: freshUser.id,
      restaurantId: state.restaurant.id,
      city: freshUser.city,
      address: freshUser.address,
      items: cartView.items.map((i) => ({
        dishId: i.dish_id,
        quantity: i.quantity,
        unitPrice: i.unit_price,
      })),
      totalAmount: cartView.total_amount,
    });

    if (currentHash !== conf.cart_hash) {
      throw new ServiceError(
        409,
        "CART_CHANGED",
        "Your cart or delivery address changed after preview. Please call preview_order again."
      );
    }

    // Re-check all guardrails inside the order-creation transaction
    if (!state.restaurantIsOpen) {
      throw new UnprocessableError(
        "RESTAURANT_CLOSED",
        `Restaurant '${state.restaurant.name}' is closed and cannot take orders.`
      );
    }

    const extraAllergens = state.cart.extra_allergens ?? [];
    for (const item of state.items) {
      if (!isDishAllowedForDiet(item, freshUser.diet)) {
        throw new UnprocessableError(
          "DIET_VIOLATION",
          `Cart item '${item.name}' violates your '${freshUser.diet}' diet.`
        );
      }
      const hits = findConflictingAllergens(
        item.allergens ?? [],
        freshUser.allergens ?? [],
        extraAllergens
      );
      if (hits.length > 0) {
        throw new UnprocessableError(
          "ALLERGEN_VIOLATION",
          `Cart item '${item.name}' contains blocked allergen(s): ${hits.join(", ")}.`,
          { allergens: hits }
        );
      }
    }

    // Explicit cap is always a hard block, even with acknowledge_over_limit=true
    if (
      state.cart.max_total_cap !== null &&
      cartView.total_amount > state.cart.max_total_cap
    ) {
      throw new UnprocessableError(
        "CAP_EXCEEDED",
        `Order total (₹${cartView.total_amount}) exceeds your explicit cap of ₹${state.cart.max_total_cap}.`,
        {
          total_amount: cartView.total_amount,
          max_total_cap: state.cart.max_total_cap,
        }
      );
    }

    // Profile budget or > ₹2,000: ALWAYS refuse the FIRST place_order on this confirmation
    // (even if acknowledge_over_limit=true), record and COMMIT over_limit_warned_at,
    // and only allow a later call with acknowledge_over_limit=true.
    const overBudget = cartView.total_amount > freshUser.default_budget;
    const over2000 = cartView.total_amount > 2000;
    if (overBudget || over2000) {
      const reasons: string[] = [];
      if (overBudget) {
        reasons.push(
          `exceeds your profile budget (₹${freshUser.default_budget})`
        );
      }
      if (over2000) {
        reasons.push("is above ₹2,000");
      }

      if (conf.over_limit_warned_at === null) {
        await client.query(
          `UPDATE confirmations SET over_limit_warned_at = now() WHERE id = $1 AND user_id = $2`,
          [conf.id, freshUser.id]
        );
        return {
          kind: "OVER_LIMIT_REFUSED" as const,
          message: `Order total (₹${cartView.total_amount}) ${reasons.join(" and ")}. Call place_order again with acknowledge_over_limit=true to confirm.`,
          details: {
            total_amount: cartView.total_amount,
            budget: freshUser.default_budget,
            over_budget: overBudget,
            over_2000: over2000,
            requires_acknowledge: true,
          },
        };
      }

      if (!input.acknowledge_over_limit) {
        return {
          kind: "OVER_LIMIT_REFUSED" as const,
          message: `Order total (₹${cartView.total_amount}) ${reasons.join(" and ")}. Call place_order again with acknowledge_over_limit=true to confirm.`,
          details: {
            total_amount: cartView.total_amount,
            budget: freshUser.default_budget,
            over_budget: overBudget,
            over_2000: over2000,
            requires_acknowledge: true,
          },
        };
      }
    }

    // Atomically consume confirmation and create order
    const consumeRes = await client.query(
      `
      UPDATE confirmations
      SET consumed_at = now()
      WHERE id = $1 AND user_id = $2 AND consumed_at IS NULL
      `,
      [conf.id, freshUser.id]
    );
    if ((consumeRes.rowCount ?? 0) !== 1) {
      throw new ServiceError(
        409,
        "CONFIRMATION_ALREADY_USED",
        "This confirmation has already been used."
      );
    }

    const orderRes = await client.query<{
      id: string;
      confirmation_id: string;
      status: OrderStatus;
      total_amount: number;
      estimated_eta: number;
      delivery_city: string;
      delivery_address: string;
      placed_at: Date | string;
      status_updated_at: Date | string;
      cancelled_at: Date | string | null;
    }>(
      `
      INSERT INTO orders (user_id, restaurant_id, confirmation_id, status, total_amount, estimated_eta, delivery_city, delivery_address)
      VALUES ($1, $2, $3, 'PLACED', $4, $5, $6, $7)
      RETURNING id, confirmation_id, status, total_amount, estimated_eta, delivery_city, delivery_address, placed_at, status_updated_at, cancelled_at
      `,
      [
        freshUser.id,
        state.restaurant.id,
        conf.id,
        cartView.total_amount,
        cartView.estimated_eta_minutes,
        freshUser.city,
        freshUser.address,
      ]
    );
    const createdOrder = orderRes.rows[0];

    for (const item of cartView.items) {
      await client.query(
        `
        INSERT INTO order_items (order_id, dish_id, dish_name, quantity, unit_price)
        VALUES ($1, $2, $3, $4, $5)
        `,
        [
          createdOrder.id,
          item.dish_id,
          item.name,
          item.quantity,
          item.unit_price,
        ]
      );
    }

    // Clear cart and its transient constraints
    await client.query(`DELETE FROM cart_items WHERE cart_id = $1`, [
      state.cart.id,
    ]);
    await client.query(
      `
      UPDATE carts
      SET restaurant_id = NULL, max_total_cap = NULL, extra_allergens = '{}', updated_at = now()
      WHERE id = $1
      `,
      [state.cart.id]
    );

    return {
      kind: "ORDER_CREATED" as const,
      order: {
        id: createdOrder.id,
        confirmation_id: createdOrder.confirmation_id,
        status: createdOrder.status,
        restaurant: {
          id: state.restaurant.id,
          name: state.restaurant.name,
          city: state.restaurant.city,
          cuisine: state.restaurant.cuisine,
        },
        items: cartView.items.map((i) => ({
          dish_id: i.dish_id,
          dish_name: i.name,
          quantity: i.quantity,
          unit_price: i.unit_price,
          line_total: i.line_total,
        })),
        total_amount: createdOrder.total_amount,
        estimated_eta_minutes: createdOrder.estimated_eta,
        delivery_city: createdOrder.delivery_city,
        delivery_address: createdOrder.delivery_address,
        placed_at:
          createdOrder.placed_at instanceof Date
            ? createdOrder.placed_at.toISOString()
            : String(createdOrder.placed_at),
        status_updated_at:
          createdOrder.status_updated_at instanceof Date
            ? createdOrder.status_updated_at.toISOString()
            : String(createdOrder.status_updated_at),
        cancelled_at: null,
      },
    };
  });

  if (outcome.kind === "OVER_LIMIT_REFUSED") {
    throw new ServiceError(
      409,
      "OVER_LIMIT_ACK_REQUIRED",
      outcome.message,
      outcome.details
    );
  }

  return outcome.order;
}

async function hydrateOrder(
  db: Queryable,
  userId: string,
  orderRow: {
    id: string;
    confirmation_id: string;
    restaurant_id: string;
    status: OrderStatus;
    total_amount: number;
    estimated_eta: number;
    delivery_city: string;
    delivery_address: string;
    placed_at: Date | string;
    status_updated_at: Date | string;
    cancelled_at: Date | string | null;
    restaurant_name: string;
    restaurant_city: string;
    restaurant_cuisine: string;
  }
): Promise<OrderView> {
  const effectiveStatus = computeSimulatedOrderStatus(
    orderRow.status,
    orderRow.placed_at
  );

  let statusUpdatedAt =
    orderRow.status_updated_at instanceof Date
      ? orderRow.status_updated_at.toISOString()
      : String(orderRow.status_updated_at);

  if (effectiveStatus !== orderRow.status && orderRow.status !== "CANCELLED") {
    const upd = await db.query<{ status_updated_at: Date | string }>(
      `
      UPDATE orders
      SET status = $3::order_status, status_updated_at = now()
      WHERE id = $1 AND user_id = $2
      RETURNING status_updated_at
      `,
      [orderRow.id, userId, effectiveStatus]
    );
    if (upd.rows[0]) {
      const ts = upd.rows[0].status_updated_at;
      statusUpdatedAt = ts instanceof Date ? ts.toISOString() : String(ts);
    }
  }

  const itemsRes = await db.query<{
    dish_id: string;
    dish_name: string;
    quantity: number;
    unit_price: number;
  }>(
    `SELECT dish_id, dish_name, quantity, unit_price FROM order_items WHERE order_id = $1 ORDER BY dish_id ASC`,
    [orderRow.id]
  );

  return {
    id: orderRow.id,
    confirmation_id: orderRow.confirmation_id,
    status: effectiveStatus,
    restaurant: {
      id: orderRow.restaurant_id,
      name: orderRow.restaurant_name,
      city: orderRow.restaurant_city,
      cuisine: orderRow.restaurant_cuisine,
    },
    items: itemsRes.rows.map((it) => ({
      dish_id: it.dish_id,
      dish_name: it.dish_name,
      quantity: it.quantity,
      unit_price: it.unit_price,
      line_total: it.quantity * it.unit_price,
    })),
    total_amount: orderRow.total_amount,
    estimated_eta_minutes: orderRow.estimated_eta,
    delivery_city: orderRow.delivery_city,
    delivery_address: orderRow.delivery_address,
    placed_at:
      orderRow.placed_at instanceof Date
        ? orderRow.placed_at.toISOString()
        : String(orderRow.placed_at),
    status_updated_at: statusUpdatedAt,
    cancelled_at: orderRow.cancelled_at
      ? orderRow.cancelled_at instanceof Date
        ? orderRow.cancelled_at.toISOString()
        : String(orderRow.cancelled_at)
      : null,
  };
}

export async function trackOrder(
  user: UserProfile,
  orderId: string
): Promise<OrderView> {
  if (!uuidSchema.safeParse(orderId).success) {
    throw new BadRequestError("Invalid order_id.");
  }

  const res = await query<{
    id: string;
    confirmation_id: string;
    restaurant_id: string;
    status: OrderStatus;
    total_amount: number;
    estimated_eta: number;
    delivery_city: string;
    delivery_address: string;
    placed_at: Date | string;
    status_updated_at: Date | string;
    cancelled_at: Date | string | null;
    restaurant_name: string;
    restaurant_city: string;
    restaurant_cuisine: string;
  }>(
    `
    SELECT o.id, o.confirmation_id, o.restaurant_id, o.status, o.total_amount, o.estimated_eta,
           o.delivery_city, o.delivery_address, o.placed_at, o.status_updated_at, o.cancelled_at,
           r.name AS restaurant_name, r.city AS restaurant_city, r.cuisine AS restaurant_cuisine
    FROM orders o
    JOIN restaurants r ON r.id = o.restaurant_id
    WHERE o.id = $1 AND o.user_id = $2
    LIMIT 1
    `,
    [orderId, user.id]
  );

  const row = res.rows[0];
  if (!row) {
    throw new NotFoundError("Order not found.");
  }

  return hydrateOrder({ query }, user.id, row);
}

export async function listOrders(user: UserProfile): Promise<OrderView[]> {
  const res = await query<{
    id: string;
    confirmation_id: string;
    restaurant_id: string;
    status: OrderStatus;
    total_amount: number;
    estimated_eta: number;
    delivery_city: string;
    delivery_address: string;
    placed_at: Date | string;
    status_updated_at: Date | string;
    cancelled_at: Date | string | null;
    restaurant_name: string;
    restaurant_city: string;
    restaurant_cuisine: string;
  }>(
    `
    SELECT o.id, o.confirmation_id, o.restaurant_id, o.status, o.total_amount, o.estimated_eta,
           o.delivery_city, o.delivery_address, o.placed_at, o.status_updated_at, o.cancelled_at,
           r.name AS restaurant_name, r.city AS restaurant_city, r.cuisine AS restaurant_cuisine
    FROM orders o
    JOIN restaurants r ON r.id = o.restaurant_id
    WHERE o.user_id = $1
    ORDER BY o.placed_at DESC
    LIMIT 50
    `,
    [user.id]
  );

  return Promise.all(
    res.rows.map((row) => hydrateOrder({ query }, user.id, row))
  );
}

export async function cancelOrder(
  user: UserProfile,
  orderId: string
): Promise<OrderView> {
  if (!uuidSchema.safeParse(orderId).success) {
    throw new BadRequestError("Invalid order_id.");
  }

  return withTransaction(async (client) => {
    const res = await client.query<{
      id: string;
      confirmation_id: string;
      restaurant_id: string;
      status: OrderStatus;
      total_amount: number;
      estimated_eta: number;
      delivery_city: string;
      delivery_address: string;
      placed_at: Date | string;
      status_updated_at: Date | string;
      cancelled_at: Date | string | null;
      restaurant_name: string;
      restaurant_city: string;
      restaurant_cuisine: string;
    }>(
      `
      SELECT o.id, o.confirmation_id, o.restaurant_id, o.status, o.total_amount, o.estimated_eta,
             o.delivery_city, o.delivery_address, o.placed_at, o.status_updated_at, o.cancelled_at,
             r.name AS restaurant_name, r.city AS restaurant_city, r.cuisine AS restaurant_cuisine
      FROM orders o
      JOIN restaurants r ON r.id = o.restaurant_id
      WHERE o.id = $1 AND o.user_id = $2
      FOR UPDATE OF o
      `,
      [orderId, user.id]
    );

    const row = res.rows[0];
    if (!row) {
      throw new NotFoundError("Order not found.");
    }

    const effectiveStatus = computeSimulatedOrderStatus(
      row.status,
      row.placed_at
    );

    if (effectiveStatus === "CANCELLED") {
      throw new ServiceError(
        409,
        "ALREADY_CANCELLED",
        "Order is already cancelled."
      );
    }

    if (effectiveStatus !== "PLACED" && effectiveStatus !== "ACCEPTED") {
      throw new ServiceError(
        409,
        "CANNOT_CANCEL",
        `Order is already ${effectiveStatus} and cannot be cancelled.`
      );
    }

    const upd = await client.query<{
      status: OrderStatus;
      status_updated_at: Date | string;
      cancelled_at: Date | string | null;
    }>(
      `
      UPDATE orders
      SET status = 'CANCELLED', status_updated_at = now(), cancelled_at = now()
      WHERE id = $1 AND user_id = $2
      RETURNING status, status_updated_at, cancelled_at
      `,
      [orderId, user.id]
    );

    row.status = upd.rows[0].status;
    row.status_updated_at = upd.rows[0].status_updated_at;
    row.cancelled_at = upd.rows[0].cancelled_at;

    return hydrateOrder(client, user.id, row);
  });
}
