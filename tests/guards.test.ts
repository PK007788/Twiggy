import { describe, expect, it } from "vitest";
import { normalizeSearchQuery } from "@/services/catalog";
import {
  computeCartHash,
  computeDistanceKm,
  computeEtaMinutes,
  computeSimulatedOrderStatus,
  computeTravelMinutes,
  findConflictingAllergens,
  isDishAllowedForDiet,
} from "@/services/guards";

describe("diet and allergen guardrails", () => {
  it("enforces all 4 diet modes", () => {
    const vegPlain = { veg_type: "veg" as const, jain_friendly: false };
    const vegJain = { veg_type: "veg" as const, jain_friendly: true };
    const egg = { veg_type: "egg" as const, jain_friendly: false };
    const nonveg = { veg_type: "nonveg" as const, jain_friendly: false };

    expect(isDishAllowedForDiet(vegPlain, "veg")).toBe(true);
    expect(isDishAllowedForDiet(egg, "veg")).toBe(false);
    expect(isDishAllowedForDiet(nonveg, "veg")).toBe(false);

    expect(isDishAllowedForDiet(vegPlain, "jain")).toBe(false);
    expect(isDishAllowedForDiet(vegJain, "jain")).toBe(true);
    expect(isDishAllowedForDiet(egg, "jain")).toBe(false);

    expect(isDishAllowedForDiet(vegPlain, "eggetarian")).toBe(true);
    expect(isDishAllowedForDiet(egg, "eggetarian")).toBe(true);
    expect(isDishAllowedForDiet(nonveg, "eggetarian")).toBe(false);

    expect(isDishAllowedForDiet(nonveg, "nonveg")).toBe(true);
  });

  it("detects allergen intersections across profile and cart constraints", () => {
    expect(
      findConflictingAllergens(["Gluten", "Tree_Nut"], ["peanut"], ["tree_nut"])
    ).toEqual(["tree_nut"]);
    expect(findConflictingAllergens(["dairy"], ["peanut"], [])).toEqual([]);
  });
});

describe("ETA and cart hash", () => {
  it("computes deterministic Haversine distance and ETA", () => {
    const dist = computeDistanceKm(12.9716, 77.5946, 13.04221, 77.61355);
    expect(dist).toBeGreaterThan(7);
    expect(dist).toBeLessThan(9);
    expect(computeTravelMinutes(dist)).toBe(Math.round((dist / 25) * 60) + 3);
    expect(computeEtaMinutes(10, dist)).toBe(10 + computeTravelMinutes(dist));
  });

  it("produces order-independent item hashes that change on edits", () => {
    const h1 = computeCartHash({
      userId: "u1",
      restaurantId: "R001",
      city: "Bengaluru",
      address: "MG Road",
      totalAmount: 629,
      items: [
        { dishId: "D0001", quantity: 1, unitPrice: 343 },
        { dishId: "D0005", quantity: 1, unitPrice: 286 },
      ],
    });
    const h2 = computeCartHash({
      userId: "u1",
      restaurantId: "R001",
      city: "Bengaluru",
      address: "MG Road",
      totalAmount: 629,
      items: [
        { dishId: "D0005", quantity: 1, unitPrice: 286 },
        { dishId: "D0001", quantity: 1, unitPrice: 343 },
      ],
    });
    const hQtyChanged = computeCartHash({
      userId: "u1",
      restaurantId: "R001",
      city: "Bengaluru",
      address: "MG Road",
      totalAmount: 915,
      items: [
        { dishId: "D0005", quantity: 2, unitPrice: 286 },
        { dishId: "D0001", quantity: 1, unitPrice: 343 },
      ],
    });
    expect(h1).toBe(h2);
    expect(h1).not.toBe(hQtyChanged);
  });
});

describe("order status simulator", () => {
  it("progresses from PLACED to DELIVERED based on elapsed time and respects CANCELLED", () => {
    const now = new Date("2026-12-26T12:10:00Z");
    const placedAt = (secAgo: number) =>
      new Date(now.getTime() - secAgo * 1000);

    expect(computeSimulatedOrderStatus("PLACED", placedAt(5), now)).toBe("PLACED");
    expect(computeSimulatedOrderStatus("PLACED", placedAt(25), now)).toBe("ACCEPTED");
    expect(computeSimulatedOrderStatus("PLACED", placedAt(90), now)).toBe("PREPARING");
    expect(computeSimulatedOrderStatus("PLACED", placedAt(200), now)).toBe("OUT_FOR_DELIVERY");
    expect(computeSimulatedOrderStatus("PLACED", placedAt(400), now)).toBe("DELIVERED");
    expect(computeSimulatedOrderStatus("CANCELLED", placedAt(400), now)).toBe("CANCELLED");
  });
});

describe("search query normalization", () => {
  it("strips meal-time and diet filler words while preserving dish names", () => {
    expect(normalizeSearchQuery("light lunch")).toBe("");
    expect(normalizeSearchQuery("dinner")).toBe("");
    expect(normalizeSearchQuery("spicy paneer biryani")).toBe("paneer biryani");
    expect(normalizeSearchQuery("prawn curry")).toBe("prawn curry");
  });
});
