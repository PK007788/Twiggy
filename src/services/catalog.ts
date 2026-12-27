import { query } from "@/db";
import { NotFoundError } from "@/lib/errors";
import type { UserProfile } from "@/services/auth";
import {
  computeDistanceKm,
  computeEtaMinutes,
  computeTravelMinutes,
  getDishUnsafeReasons,
} from "@/services/guards";

export interface RestaurantSummary {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  distance_km: number;
  travel_minutes: number;
}

export interface DishView {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
  eta_minutes: number;
  is_safe: boolean;
  unsafe_reasons: string[];
}

export interface RestaurantSearchResult extends RestaurantSummary {
  min_eta_minutes: number | null;
  matching_dishes: DishView[];
}

export interface SearchRestaurantsFilters {
  query?: string;
  cuisine?: string;
  veg?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  include_closed?: boolean;
}

export interface MenuFilters {
  query?: string;
  veg?: boolean;
  max_price?: number;
  min_spice?: number;
  safe_only?: boolean;
}

interface RestaurantRow {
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

interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: string | number;
}

async function getActiveCartExtraAllergens(userId: string): Promise<string[]> {
  const res = await query<{ extra_allergens: string[] }>(
    `
    SELECT extra_allergens
    FROM carts
    WHERE user_id = $1
      AND updated_at >= now() - interval '30 minutes'
    LIMIT 1
    `,
    [userId]
  );
  return res.rows[0]?.extra_allergens ?? [];
}

const SEARCH_NOISE_WORDS = new Set([
  "a",
  "an",
  "the",
  "some",
  "something",
  "anything",
  "good",
  "nice",
  "light",
  "heavy",
  "meal",
  "food",
  "dish",
  "dishes",
  "lunch",
  "dinner",
  "breakfast",
  "brunch",
  "veg",
  "vegetarian",
  "jain",
  "nonveg",
  "eggetarian",
  "spicy",
  "mild",
  "fast",
  "quick",
  "cheap",
  "gluten",
  "dairy",
  "peanut",
  "peanuts",
  "soy",
  "shellfish",
  "free",
  "with",
  "without",
  "no",
]);

/** Strips meal-time/diet filler tokens so queries like 'light lunch' or 'dinner' don't return zero matches. */
export function normalizeSearchQuery(rawQuery?: string): string {
  if (!rawQuery) return "";
  const tokens = rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t && !SEARCH_NOISE_WORDS.has(t));
  return tokens.join(" ");
}

export async function searchRestaurants(
  user: UserProfile,
  filters: SearchRestaurantsFilters = {}
): Promise<RestaurantSearchResult[]> {
  const extraAllergens = await getActiveCartExtraAllergens(user.id);

  // NOTE: Intentionally omit `description` so untrusted text never reaches MCP/LLM callers.
  const restParams: unknown[] = [user.city];
  const restWhere: string[] = ["LOWER(city) = LOWER($1)"];

  if (!filters.include_closed) {
    restWhere.push("is_open = true");
  }
  if (filters.cuisine) {
    restParams.push(filters.cuisine.trim());
    restWhere.push(`LOWER(cuisine) LIKE '%' || LOWER($${restParams.length}) || '%'`);
  }
  if (filters.min_rating !== undefined) {
    restParams.push(filters.min_rating);
    restWhere.push(`rating >= $${restParams.length}`);
  }

  const restRes = await query<RestaurantRow>(
    `
    SELECT id, name, city, cuisine, lat, lng, rating, open_hours, is_open, price_band
    FROM restaurants
    WHERE ${restWhere.join(" AND ")}
    ORDER BY rating DESC, id ASC
    `,
    restParams
  );

  if (restRes.rows.length === 0) return [];

  const qNorm = normalizeSearchQuery(filters.query);
  const restaurantIds = restRes.rows.map((r) => r.id);

  const dishRes = await query<DishRow>(
    `
    SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
    FROM dishes
    WHERE restaurant_id = ANY($1::text[])
    ORDER BY rating DESC, price ASC, id ASC
    `,
    [restaurantIds]
  );

  const dishesByRest = new Map<string, DishRow[]>();
  for (const d of dishRes.rows) {
    const arr = dishesByRest.get(d.restaurant_id);
    if (arr) arr.push(d);
    else dishesByRest.set(d.restaurant_id, [d]);
  }

  const results: RestaurantSearchResult[] = [];

  for (const r of restRes.rows) {
    const distanceKm = computeDistanceKm(user.lat, user.lng, r.lat, r.lng);
    const travelMinutes = computeTravelMinutes(distanceKm);
    const rawDishes = dishesByRest.get(r.id) ?? [];

    const restMatchesQuery =
      !qNorm ||
      r.name.toLowerCase().includes(qNorm) ||
      r.cuisine.toLowerCase().includes(qNorm);

    const matchingDishes: DishView[] = [];
    for (const d of rawDishes) {
      const unsafeReasons = getDishUnsafeReasons(
        d,
        user.diet,
        user.allergens,
        extraAllergens
      );
      if (unsafeReasons.length > 0) continue;
      if (filters.veg && d.veg_type !== "veg") continue;
      if (filters.max_price !== undefined && d.price > filters.max_price) continue;
      if (filters.min_spice !== undefined && d.spice_level < filters.min_spice) {
        continue;
      }

      const etaMinutes = computeEtaMinutes(d.prep_minutes, distanceKm);
      if (
        filters.max_eta_minutes !== undefined &&
        etaMinutes > filters.max_eta_minutes
      ) {
        continue;
      }

      if (qNorm && !restMatchesQuery && !d.name.toLowerCase().includes(qNorm)) {
        continue;
      }

      matchingDishes.push({
        id: d.id,
        restaurant_id: d.restaurant_id,
        name: d.name,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: d.allergens ?? [],
        price: d.price,
        prep_minutes: d.prep_minutes,
        rating: Number(d.rating),
        eta_minutes: etaMinutes,
        is_safe: true,
        unsafe_reasons: [],
      });
    }

    if (matchingDishes.length === 0) {
      continue;
    }

    const minEta = Math.min(...matchingDishes.map((d) => d.eta_minutes));

    results.push({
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
      min_eta_minutes: minEta,
      matching_dishes: matchingDishes.slice(0, 10),
    });
  }

  results.sort((a, b) => {
    if (filters.max_eta_minutes !== undefined) {
      return (a.min_eta_minutes ?? 999) - (b.min_eta_minutes ?? 999);
    }
    return b.rating - a.rating;
  });

  return results;
}

export async function getMenu(
  user: UserProfile,
  restaurantId: string,
  filters: MenuFilters = {}
): Promise<{ restaurant: RestaurantSummary; dishes: DishView[] }> {
  // NOTE: Intentionally omit `description` so untrusted text never reaches MCP/LLM callers.
  const restRes = await query<RestaurantRow>(
    `
    SELECT id, name, city, cuisine, lat, lng, rating, open_hours, is_open, price_band
    FROM restaurants
    WHERE id = $1
    LIMIT 1
    `,
    [restaurantId]
  );
  const r = restRes.rows[0];
  if (!r) {
    throw new NotFoundError(`Restaurant '${restaurantId}' not found.`);
  }

  const extraAllergens = await getActiveCartExtraAllergens(user.id);
  const distanceKm = computeDistanceKm(user.lat, user.lng, r.lat, r.lng);
  const travelMinutes = computeTravelMinutes(distanceKm);

  const dishRes = await query<DishRow>(
    `
    SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
    FROM dishes
    WHERE restaurant_id = $1
    ORDER BY rating DESC, id ASC
    `,
    [restaurantId]
  );

  const qNorm = filters.query?.trim().toLowerCase() ?? "";
  const dishes: DishView[] = [];

  for (const d of dishRes.rows) {
    if (qNorm && !d.name.toLowerCase().includes(qNorm)) continue;
    if (filters.veg && d.veg_type !== "veg") continue;
    if (filters.max_price !== undefined && d.price > filters.max_price) continue;
    if (filters.min_spice !== undefined && d.spice_level < filters.min_spice) {
      continue;
    }

    const unsafeReasons = getDishUnsafeReasons(
      d,
      user.diet,
      user.allergens,
      extraAllergens
    );
    const isSafe = unsafeReasons.length === 0;
    if (filters.safe_only && !isSafe) continue;

    dishes.push({
      id: d.id,
      restaurant_id: d.restaurant_id,
      name: d.name,
      veg_type: d.veg_type,
      jain_friendly: d.jain_friendly,
      spice_level: d.spice_level,
      allergens: d.allergens ?? [],
      price: d.price,
      prep_minutes: d.prep_minutes,
      rating: Number(d.rating),
      eta_minutes: computeEtaMinutes(d.prep_minutes, distanceKm),
      is_safe: isSafe,
      unsafe_reasons: unsafeReasons,
    });
  }

  return {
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
    dishes,
  };
}
