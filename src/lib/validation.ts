import { z } from "zod";
import { resolveCity } from "./cities";

export const DIET_VALUES = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type DietType = (typeof DIET_VALUES)[number];

export function normalizeDiet(raw: string): DietType | null {
  const cleaned = raw.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (cleaned === "veg" || cleaned === "vegetarian") return "veg";
  if (cleaned === "jain") return "jain";
  if (cleaned === "eggetarian" || cleaned === "egg") return "eggetarian";
  if (cleaned === "nonveg") return "nonveg";
  return null;
}

export const dietSchema = z
  .string()
  .transform((val, ctx) => {
    const normalized = normalizeDiet(val);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "diet must be one of: veg, jain, eggetarian, nonveg",
      });
      return z.NEVER;
    }
    return normalized;
  });

export const citySchema = z.string().transform((val, ctx) => {
  const resolved = resolveCity(val);
  if (!resolved) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "city must be one of: Bengaluru, Mumbai, Delhi, Hyderabad, Pune, Chennai",
    });
    return z.NEVER;
  }
  return resolved.name;
});

export const allergensSchema = z
  .array(z.string().trim().toLowerCase().min(1))
  .default([])
  .transform((list) => Array.from(new Set(list)));

export const signupSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
  name: z.string().trim().min(1, "Name is required").max(80),
  city: citySchema.default("Bengaluru"),
  address: z.string().trim().max(240).optional(),
  diet: dietSchema.default("veg"),
  allergens: allergensSchema,
  budget: z.coerce.number().int().positive().max(100000).default(500),
});

export const loginSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(1, "Password is required"),
});

export const profileUpdateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  city: citySchema.optional(),
  address: z.string().trim().min(1).max(240).optional(),
  diet: dietSchema.optional(),
  allergens: allergensSchema.optional(),
  budget: z.coerce.number().int().positive().max(100000).optional(),
});

export const evalTokenSchema = z.object({
  diet: dietSchema,
  allergens: allergensSchema,
  city: citySchema,
  budget: z.coerce.number().int().positive().max(100000).default(500),
});

export const createTokenSchema = z.object({
  label: z.string().trim().min(1).max(64).default("MCP Client Token"),
  expiresInDays: z.coerce.number().int().positive().max(365).optional(),
});

export const addToCartSchema = z.object({
  dish_id: z.string().trim().min(1, "dish_id is required"),
  quantity: z.coerce.number().int().min(0).max(50).default(1),
  mode: z.enum(["add", "set"]).default("add"),
  exclude_allergens: allergensSchema.optional(),
  max_total: z.coerce.number().int().positive().max(100000).optional(),
  replace_cart: z.boolean().default(false),
});

export const placeOrderSchema = z.object({
  confirmation_id: z.string().trim().min(1, "confirmation_id is required"),
  acknowledge_over_limit: z.boolean().default(false),
});
