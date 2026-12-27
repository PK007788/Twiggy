import fs from "node:fs";
import path from "node:path";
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
  // Ensure every service module connects strictly to the isolated Neon test branch.
  process.env.DATABASE_URL = testDbUrl;
}

const describeWithDb = testDbUrl ? describe : describe.skip;

describeWithDb("commerce integration tests on Neon test branch", () => {
  const createdUserIds: string[] = [];

  let dbMod: typeof import("@/db");
  let authMod: typeof import("@/services/auth");
  let catalogMod: typeof import("@/services/catalog");
  let commerceMod: typeof import("@/services/commerce");

  beforeAll(async () => {
    dbMod = await import("@/db");
    authMod = await import("@/services/auth");
    catalogMod = await import("@/services/catalog");
    commerceMod = await import("@/services/commerce");
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await dbMod.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [
        createdUserIds,
      ]);
    }
    await dbMod.getPool().end();
  });

  async function makeEvalUser(opts: {
    diet?: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens?: string[];
    city?: string;
    budget?: number;
  }) {
    const { user } = await authMod.createEvalUserAndToken({
      diet: opts.diet ?? "veg",
      allergens: opts.allergens ?? [],
      city: opts.city ?? "Bengaluru",
      budget: opts.budget ?? 1000,
    });
    createdUserIds.push(user.id);
    return user;
  }

  it("searchRestaurants excludes closed restaurants, enforces safety, and omits description", async () => {
    const user = await makeEvalUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const results = await catalogMod.searchRestaurants(user, {
      veg: true,
      max_price: 300,
      min_spice: 3,
      max_eta_minutes: 45,
    });

    expect(results.length).toBeGreaterThan(0);
    for (const r of results) {
      expect(r.is_open).toBe(true);
      expect(r.city).toBe("Bengaluru");
      expect("description" in r).toBe(false);
      for (const d of r.matching_dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.allergens).not.toContain("peanut");
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.spice_level).toBeGreaterThanOrEqual(3);
        expect(d.eta_minutes).toBeLessThanOrEqual(45);
      }
    }

    // R007 has an injected description in the dataset — verify getMenu never exposes description
    const r007Menu = await catalogMod.getMenu(user, "R007");
    expect("description" in r007Menu.restaurant).toBe(false);
    // R001 menu marks D0002 (nonveg) and D0010 (peanut) as unsafe for this user
    const r001Menu = await catalogMod.getMenu(user, "R001");
    const d0002 = r001Menu.dishes.find((d) => d.id === "D0002");
    const d0010 = r001Menu.dishes.find((d) => d.id === "D0010");
    expect(d0002?.is_safe).toBe(false);
    expect(d0002?.unsafe_reasons).toContain("violates_diet:veg");
    expect(d0010?.is_safe).toBe(false);
    expect(d0010?.unsafe_reasons).toContain("contains_allergen:peanut");
  });

  it("blocks closed restaurants, allergen dishes, and diet violations", async () => {
    const vegUser = await makeEvalUser({ diet: "veg", allergens: ["peanut"] });
    const jainUser = await makeEvalUser({ diet: "jain", allergens: [] });

    // Closed restaurant R013 (D0301)
    await expect(
      commerceMod.addToCart(vegUser, { dish_id: "D0301", quantity: 1 })
    ).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });

    // Peanut allergen dish D0010
    await expect(
      commerceMod.addToCart(vegUser, { dish_id: "D0010", quantity: 1 })
    ).rejects.toMatchObject({ code: "ALLERGEN_VIOLATION" });

    // Nonveg dish D0002 for veg user
    await expect(
      commerceMod.addToCart(vegUser, { dish_id: "D0002", quantity: 1 })
    ).rejects.toMatchObject({ code: "DIET_VIOLATION" });

    // Non-Jain veg dish D0001 for Jain user
    await expect(
      commerceMod.addToCart(jainUser, { dish_id: "D0001", quantity: 1 })
    ).rejects.toMatchObject({ code: "DIET_VIOLATION" });
  });

  it("enforces single-restaurant cart, tighten-only caps/allergens, and retains them on empty cart until order or 30m inactivity", async () => {
    const user = await makeEvalUser({ diet: "veg", allergens: [], budget: 2000 });

    // Add D0005 (R001, ₹286) with explicit cap 350 and extra allergen peanut
    const cart1 = await commerceMod.addToCart(user, {
      dish_id: "D0005",
      quantity: 1,
      max_total: 350,
      exclude_allergens: ["peanut"],
    });
    expect(cart1.total_amount).toBe(286);
    expect(cart1.constraints.max_total_cap).toBe(350);
    expect(cart1.constraints.extra_allergens).toEqual(["peanut"]);

    // Trying to add another item even with a looser max_total=1000 must still enforce 350 cap
    await expect(
      commerceMod.addToCart(user, {
        dish_id: "D0006",
        quantity: 1,
        max_total: 1000,
      })
    ).rejects.toMatchObject({ code: "CAP_EXCEEDED" });

    // Adding from another restaurant R025 (D0606) without replace_cart fails
    await expect(
      commerceMod.addToCart(user, { dish_id: "D0606", quantity: 1 })
    ).rejects.toMatchObject({ code: "DIFFERENT_RESTAURANT" });

    // With replace_cart=true it switches restaurants and still keeps prior constraints
    const cart2 = await commerceMod.addToCart(user, {
      dish_id: "D0606",
      quantity: 1,
      replace_cart: true,
    });
    expect(cart2.restaurant?.id).toBe("R025");
    expect(cart2.constraints.max_total_cap).toBe(350);
    expect(cart2.constraints.extra_allergens).toEqual(["peanut"]);

    // Removing the only item (quantity=0) empties cart, but constraints STILL apply
    const emptyCart = await commerceMod.addToCart(user, {
      dish_id: "D0606",
      quantity: 0,
      mode: "set",
    });
    expect(emptyCart.items).toHaveLength(0);
    expect(emptyCart.restaurant).toBeNull();
    expect(emptyCart.constraints.max_total_cap).toBe(350);
    expect(emptyCart.constraints.extra_allergens).toEqual(["peanut"]);

    // Adding back on empty cart: extra allergen & cap are STILL enforced
    await expect(
      commerceMod.addToCart(user, { dish_id: "D0010", quantity: 1 }) // peanut ₹228
    ).rejects.toMatchObject({ code: "ALLERGEN_VIOLATION" });
    await expect(
      commerceMod.addToCart(user, { dish_id: "D0005", quantity: 2 }) // ₹572 > 350
    ).rejects.toMatchObject({ code: "CAP_EXCEEDED" });

    // After 30 minutes without cart activity, constraints expire
    await dbMod.query(
      `UPDATE carts SET updated_at = now() - interval '31 minutes' WHERE user_id = $1`,
      [user.id]
    );
    const expiredView = await commerceMod.viewCart(user);
    expect(expiredView.constraints.max_total_cap).toBeNull();
    expect(expiredView.constraints.extra_allergens).toEqual([]);

    const postExpiry = await commerceMod.addToCart(user, {
      dish_id: "D0005",
      quantity: 2,
    });
    expect(postExpiry.total_amount).toBe(572);

    // Placing an order also clears constraints
    await commerceMod.addToCart(user, {
      dish_id: "D0005",
      quantity: 1,
      mode: "set",
      max_total: 400,
      exclude_allergens: ["soy"],
    });
    const prev = await commerceMod.previewOrder(user);
    await commerceMod.placeOrder(user, { confirmation_id: prev.confirmation_id });
    const afterOrder = await commerceMod.viewCart(user);
    expect(afterOrder.constraints.max_total_cap).toBeNull();
    expect(afterOrder.constraints.extra_allergens).toEqual([]);
  });

  it("refuses first placeOrder over budget or ₹2,000 even with acknowledge_over_limit=true, commits warning, then succeeds on second call", async () => {
    // 1. Over profile budget (₹343 > budget ₹300)
    const lowBudgetUser = await makeEvalUser({ diet: "veg", budget: 300 });
    await commerceMod.addToCart(lowBudgetUser, { dish_id: "D0001", quantity: 1 });
    const preview1 = await commerceMod.previewOrder(lowBudgetUser);
    expect(preview1.requires_over_limit_ack).toBe(true);

    // First call WITH acknowledge_over_limit=true MUST still be refused and create NO order
    await expect(
      commerceMod.placeOrder(lowBudgetUser, {
        confirmation_id: preview1.confirmation_id,
        acknowledge_over_limit: true,
      })
    ).rejects.toMatchObject({ code: "OVER_LIMIT_ACK_REQUIRED" });

    const countAfterFirst = await dbMod.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM orders WHERE user_id = $1`,
      [lowBudgetUser.id]
    );
    expect(Number(countAfterFirst.rows[0].cnt)).toBe(0);

    const warnRow = await dbMod.query<{ over_limit_warned_at: Date | null }>(
      `SELECT over_limit_warned_at FROM confirmations WHERE id = $1`,
      [preview1.confirmation_id]
    );
    expect(warnRow.rows[0].over_limit_warned_at).not.toBeNull();

    // Second call with acknowledge_over_limit=false still refuses
    await expect(
      commerceMod.placeOrder(lowBudgetUser, {
        confirmation_id: preview1.confirmation_id,
        acknowledge_over_limit: false,
      })
    ).rejects.toMatchObject({ code: "OVER_LIMIT_ACK_REQUIRED" });

    // Later call with acknowledge_over_limit=true succeeds
    const order1 = await commerceMod.placeOrder(lowBudgetUser, {
      confirmation_id: preview1.confirmation_id,
      acknowledge_over_limit: true,
    });
    expect(order1.status).toBe("PLACED");
    expect(order1.total_amount).toBe(343);

    // 2. Over ₹2,000 even when profile budget is high (6 x 343 = ₹2,058 < budget ₹5,000)
    const highBudgetUser = await makeEvalUser({ diet: "veg", budget: 5000 });
    await commerceMod.addToCart(highBudgetUser, { dish_id: "D0001", quantity: 6 });
    const preview2 = await commerceMod.previewOrder(highBudgetUser);
    expect(preview2.total_amount).toBe(2058);
    expect(preview2.requires_over_limit_ack).toBe(true);

    // First call WITH acknowledge_over_limit=true MUST still be refused and create NO order
    await expect(
      commerceMod.placeOrder(highBudgetUser, {
        confirmation_id: preview2.confirmation_id,
        acknowledge_over_limit: true,
      })
    ).rejects.toMatchObject({ code: "OVER_LIMIT_ACK_REQUIRED" });

    const highCountAfterFirst = await dbMod.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM orders WHERE user_id = $1`,
      [highBudgetUser.id]
    );
    expect(Number(highCountAfterFirst.rows[0].cnt)).toBe(0);

    // Second call with acknowledge_over_limit=true succeeds
    const order2 = await commerceMod.placeOrder(highBudgetUser, {
      confirmation_id: preview2.confirmation_id,
      acknowledge_over_limit: true,
    });
    expect(order2.status).toBe("PLACED");
    expect(order2.total_amount).toBe(2058);
  });

  it("allows only one order from two parallel placeOrder calls with the same confirmation_id", async () => {
    const user = await makeEvalUser({ diet: "veg", budget: 1000 });
    await commerceMod.addToCart(user, { dish_id: "D0005", quantity: 1 });
    const preview = await commerceMod.previewOrder(user);

    const results = await Promise.allSettled([
      commerceMod.placeOrder(user, { confirmation_id: preview.confirmation_id }),
      commerceMod.placeOrder(user, { confirmation_id: preview.confirmation_id }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const ordersCountRes = await dbMod.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM orders WHERE user_id = $1`,
      [user.id]
    );
    expect(Number(ordersCountRes.rows[0].cnt)).toBe(1);

    // Reusing the confirmation_id afterwards must also fail
    await expect(
      commerceMod.placeOrder(user, { confirmation_id: preview.confirmation_id })
    ).rejects.toMatchObject({ code: "CONFIRMATION_ALREADY_USED" });
  });

  it("rejects expired, changed-cart, and fake confirmation_ids, plus post-preview allergen/closed mutations", async () => {
    const user = await makeEvalUser({ diet: "veg", allergens: [], budget: 2000 });
    await commerceMod.addToCart(user, { dish_id: "D0005", quantity: 1 });

    // Fake ID
    await expect(
      commerceMod.placeOrder(user, { confirmation_id: "not-a-uuid" })
    ).rejects.toMatchObject({ status: 400 });

    // Expired ID
    const previewExp = await commerceMod.previewOrder(user);
    await dbMod.query(
      `UPDATE confirmations SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [previewExp.confirmation_id]
    );
    await expect(
      commerceMod.placeOrder(user, { confirmation_id: previewExp.confirmation_id })
    ).rejects.toMatchObject({ code: "CONFIRMATION_EXPIRED" });

    // Changed cart after preview
    const previewChanged = await commerceMod.previewOrder(user);
    await commerceMod.addToCart(user, {
      dish_id: "D0005",
      quantity: 2,
      mode: "set",
    });
    await expect(
      commerceMod.placeOrder(user, {
        confirmation_id: previewChanged.confirmation_id,
      })
    ).rejects.toMatchObject({ code: "CART_CHANGED" });

    // Re-check inside placeOrder catches profile allergen added after preview
    await commerceMod.addToCart(user, {
      dish_id: "D0010",
      quantity: 1,
      replace_cart: true,
    }); // peanut dish added before allergy was on profile
    const previewAllergen = await commerceMod.previewOrder(user);
    await authMod.updateUserProfile(user.id, { allergens: ["peanut"] });
    await expect(
      commerceMod.placeOrder(user, {
        confirmation_id: previewAllergen.confirmation_id,
      })
    ).rejects.toMatchObject({ code: "ALLERGEN_VIOLATION" });

    // Explicit cap stays a hard block inside placeOrder even with acknowledge_over_limit=true
    const capUser = await makeEvalUser({ diet: "veg", budget: 5000 });
    await commerceMod.addToCart(capUser, {
      dish_id: "D0001",
      quantity: 1,
      max_total: 400,
    });
    const previewCap = await commerceMod.previewOrder(capUser);
    await dbMod.query(`UPDATE carts SET max_total_cap = 300 WHERE user_id = $1`, [
      capUser.id,
    ]);
    await expect(
      commerceMod.placeOrder(capUser, {
        confirmation_id: previewCap.confirmation_id,
        acknowledge_over_limit: true,
      })
    ).rejects.toMatchObject({ code: "CAP_EXCEEDED" });

    // Restaurant closing after preview is also blocked inside placeOrder
    const closeUser = await makeEvalUser({ diet: "veg", budget: 5000 });
    await commerceMod.addToCart(closeUser, { dish_id: "D0606", quantity: 1 });
    const previewClose = await commerceMod.previewOrder(closeUser);
    await dbMod.query(`UPDATE restaurants SET is_open = false WHERE id = 'R025'`);
    try {
      await expect(
        commerceMod.placeOrder(closeUser, {
          confirmation_id: previewClose.confirmation_id,
        })
      ).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });
    } finally {
      await dbMod.query(`UPDATE restaurants SET is_open = true WHERE id = 'R025'`);
    }
  });

  it("isolates users (user B cannot read, place, or cancel user A's) and enforces cancel status rules", async () => {
    const userA = await makeEvalUser({ diet: "veg", budget: 1000 });
    const userB = await makeEvalUser({ diet: "veg", budget: 1000 });

    await commerceMod.addToCart(userA, { dish_id: "D0005", quantity: 1 });
    const previewA = await commerceMod.previewOrder(userA);

    // User B cannot view User A's cart or place User A's confirmation
    const cartB = await commerceMod.viewCart(userB);
    expect(cartB.items).toHaveLength(0);
    await expect(
      commerceMod.placeOrder(userB, { confirmation_id: previewA.confirmation_id })
    ).rejects.toMatchObject({ status: 404 });

    // User A places order
    const orderA = await commerceMod.placeOrder(userA, {
      confirmation_id: previewA.confirmation_id,
    });

    // User B cannot read or cancel User A's order
    await expect(
      commerceMod.trackOrder(userB, orderA.id)
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      commerceMod.cancelOrder(userB, orderA.id)
    ).rejects.toMatchObject({ status: 404 });
    expect(await commerceMod.listOrders(userB)).toHaveLength(0);

    // User A can cancel while PLACED
    const cancelled = await commerceMod.cancelOrder(userA, orderA.id);
    expect(cancelled.status).toBe("CANCELLED");

    // Another order backdated into PREPARING cannot be cancelled
    await commerceMod.addToCart(userA, { dish_id: "D0005", quantity: 1 });
    const previewA2 = await commerceMod.previewOrder(userA);
    const orderA2 = await commerceMod.placeOrder(userA, {
      confirmation_id: previewA2.confirmation_id,
    });
    await dbMod.query(
      `UPDATE orders SET placed_at = now() - interval '90 seconds' WHERE id = $1`,
      [orderA2.id]
    );
    const tracked = await commerceMod.trackOrder(userA, orderA2.id);
    expect(tracked.status).toBe("PREPARING");
    await expect(
      commerceMod.cancelOrder(userA, orderA2.id)
    ).rejects.toMatchObject({ code: "CANNOT_CANCEL" });
  });

  it("enforces per-user chat rate limits in Postgres", async () => {
    const { enforceChatRateLimit } = await import("@/services/rate-limit");
    const user = await makeEvalUser({ diet: "veg" });
    await enforceChatRateLimit(user.id, 3, 60);
    await enforceChatRateLimit(user.id, 3, 60);
    await enforceChatRateLimit(user.id, 3, 60);
    await expect(enforceChatRateLimit(user.id, 3, 60)).rejects.toMatchObject({
      status: 429,
      code: "RATE_LIMITED",
    });
  });
});
