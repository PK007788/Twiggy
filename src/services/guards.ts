import crypto from "node:crypto";
import type { DietType } from "@/lib/validation";

export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export interface DishSafetyInput {
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: string[];
}

export function isDishAllowedForDiet(
  dish: Pick<DishSafetyInput, "veg_type" | "jain_friendly">,
  diet: DietType
): boolean {
  switch (diet) {
    case "veg":
      return dish.veg_type === "veg";
    case "jain":
      return dish.veg_type === "veg" && dish.jain_friendly === true;
    case "eggetarian":
      return dish.veg_type === "veg" || dish.veg_type === "egg";
    case "nonveg":
      return true;
  }
}

export function findConflictingAllergens(
  dishAllergens: string[],
  userAllergens: string[],
  extraAllergens: string[] = []
): string[] {
  const blocked = new Set(
    [...userAllergens, ...extraAllergens].map((a) => a.trim().toLowerCase())
  );
  const hits: string[] = [];
  for (const raw of dishAllergens) {
    const norm = raw.trim().toLowerCase();
    if (blocked.has(norm) && !hits.includes(norm)) {
      hits.push(norm);
    }
  }
  return hits;
}

export function getDishUnsafeReasons(
  dish: DishSafetyInput,
  diet: DietType,
  userAllergens: string[],
  extraAllergens: string[] = []
): string[] {
  const reasons: string[] = [];
  if (!isDishAllowedForDiet(dish, diet)) {
    reasons.push(`violates_diet:${diet}`);
  }
  const allergenHits = findConflictingAllergens(
    dish.allergens,
    userAllergens,
    extraAllergens
  );
  for (const hit of allergenHits) {
    reasons.push(`contains_allergen:${hit}`);
  }
  return reasons;
}

const EARTH_RADIUS_KM = 6371;
const DELIVERY_SPEED_KMH = 25;
const PICKUP_BUFFER_MINUTES = 3;

export function computeDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((EARTH_RADIUS_KM * c).toFixed(2));
}

export function computeTravelMinutes(distanceKm: number): number {
  return Math.round((distanceKm / DELIVERY_SPEED_KMH) * 60) + PICKUP_BUFFER_MINUTES;
}

export function computeEtaMinutes(
  prepMinutes: number,
  distanceKm: number
): number {
  return prepMinutes + computeTravelMinutes(distanceKm);
}

export interface CartHashItem {
  dishId: string;
  quantity: number;
  unitPrice: number;
}

export function computeCartHash(input: {
  userId: string;
  restaurantId: string;
  city: string;
  address: string;
  items: CartHashItem[];
  totalAmount: number;
}): string {
  const canonical = {
    userId: input.userId,
    restaurantId: input.restaurantId,
    city: input.city,
    address: input.address,
    totalAmount: input.totalAmount,
    items: [...input.items]
      .sort((a, b) => a.dishId.localeCompare(b.dishId))
      .map((i) => ({
        dishId: i.dishId,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
      })),
  };
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonical), "utf8")
    .digest("hex");
}

export function computeSimulatedOrderStatus(
  storedStatus: OrderStatus,
  placedAt: Date | string,
  now: Date = new Date()
): OrderStatus {
  if (storedStatus === "CANCELLED") {
    return "CANCELLED";
  }
  const placedMs =
    placedAt instanceof Date ? placedAt.getTime() : new Date(placedAt).getTime();
  const elapsedSec = Math.max(0, (now.getTime() - placedMs) / 1000);

  if (elapsedSec < 20) return "PLACED";
  if (elapsedSec < 60) return "ACCEPTED";
  if (elapsedSec < 180) return "PREPARING";
  if (elapsedSec < 360) return "OUT_FOR_DELIVERY";
  return "DELIVERED";
}
