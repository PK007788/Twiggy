import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  generateBearerToken,
  hashBearerToken,
  hashPassword,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from "@/lib/crypto";
import { evalTokenSchema, signupSchema } from "@/lib/validation";

const mockQuery = vi.fn();
const mockClientQuery = vi.fn();

vi.mock("@/db", () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  withTransaction: async (fn: (client: { query: typeof mockClientQuery }) => unknown) =>
    fn({ query: mockClientQuery }),
}));

describe("crypto helpers", () => {
  it("hashes and verifies passwords with per-user salts", () => {
    const h1 = hashPassword("super-secret-123");
    const h2 = hashPassword("super-secret-123");
    expect(h1).not.toBe(h2);
    expect(verifyPassword("super-secret-123", h1)).toBe(true);
    expect(verifyPassword("wrong-password", h1)).toBe(false);
  });

  it("signs, verifies, and rejects tampered or expired session cookies", () => {
    const token = signSessionToken("user-123", 3600);
    expect(verifySessionToken(token)).toEqual({ userId: "user-123" });

    const [payload, sig] = token.split(".");
    const tampered = `${payload}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`;
    expect(verifySessionToken(tampered)).toBeNull();

    const expired = signSessionToken("user-123", -5);
    expect(verifySessionToken(expired)).toBeNull();
  });

  it("generates bearer tokens and hashes them with SHA-256", () => {
    const { token, tokenHash } = generateBearerToken();
    expect(token.startsWith("twg_")).toBe(true);
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash).not.toBe(token);
    expect(hashBearerToken(token)).toBe(tokenHash);
  });
});

describe("validation schemas", () => {
  it("normalizes eval token profile fields", () => {
    const parsed = evalTokenSchema.parse({
      diet: "non-veg",
      allergens: ["Peanut", "peanut", "dairy"],
      city: "bangalore",
      budget: 600,
    });
    expect(parsed).toEqual({
      diet: "nonveg",
      allergens: ["peanut", "dairy"],
      city: "Bengaluru",
      budget: 600,
    });
  });

  it("rejects unsupported cities and short passwords", () => {
    expect(() =>
      evalTokenSchema.parse({ diet: "veg", allergens: [], city: "Goa" })
    ).toThrow();

    expect(() =>
      signupSchema.parse({
        email: "a@b.com",
        password: "short",
        name: "Test",
      })
    ).toThrow();
  });
});

describe("auth service (mocked db)", () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockClientQuery.mockReset();
  });

  it("creates an eval user and stores only the token hash", async () => {
    const { createEvalUserAndToken } = await import("@/services/auth");

    mockClientQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: "u-eval-1",
            email: null,
            name: "Eval User (Mumbai)",
            is_eval: true,
            diet: "jain",
            allergens: ["peanut"],
            city: "Mumbai",
            address: "Bandra West, Mumbai",
            lat: 19.076,
            lng: 72.8777,
            default_budget: 450,
            created_at: new Date("2026-12-26T00:00:00Z"),
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });

    const { token, user } = await createEvalUserAndToken({
      diet: "jain",
      allergens: ["peanut"],
      city: "Mumbai",
      budget: 450,
    });

    expect(token.startsWith("twg_")).toBe(true);
    expect(user.diet).toBe("jain");
    expect(user.city).toBe("Mumbai");
    expect(user.budget).toBe(450);

    const tokenInsertCall = mockClientQuery.mock.calls[1];
    expect(tokenInsertCall[1][1]).toBe(hashBearerToken(token));
    expect(tokenInsertCall[1][1]).not.toBe(token);
  });

  it("resolves a bearer token by SHA-256 hash", async () => {
    const { resolveUserFromBearerToken } = await import("@/services/auth");
    const rawToken = "twg_example_token";

    mockQuery
      .mockResolvedValueOnce({
        rows: [
          {
            token_id: "tok-1",
            id: "u-1",
            email: "u@example.com",
            name: "Asha",
            is_eval: false,
            diet: "veg",
            allergens: ["soy"],
            city: "Pune",
            address: "Koregaon Park, Pune",
            lat: 18.5204,
            lng: 73.8567,
            default_budget: 500,
            created_at: "2026-12-26T00:00:00Z",
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });

    const resolved = await resolveUserFromBearerToken(rawToken);
    expect(resolved?.id).toBe("u-1");
    expect(resolved?.allergens).toEqual(["soy"]);
    expect(mockQuery.mock.calls[0][1][0]).toBe(hashBearerToken(rawToken));
  });
});
