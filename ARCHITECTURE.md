# Architecture — Twiggy Genie

## System Overview

All business rules, guardrails, and database transactions live in `src/services/`. REST routes, the stateless `/mcp` server, and the Genie agent are thin adapters over those shared services.

```text
+--------------------+        +-------------------------+
| Genie Web UI       |------->| POST /api/chat          |
| (/chat)            |  SSE   | (Vercel AI SDK + Groq)  |
+--------------------+        +------------+------------+
                                           |
                                           | MCP Streamable HTTP
                                           | (Bearer token, no place_order on LLM)
                                           v
+--------------------+        +-------------------------+        +-------------------+
| External MCP       |------->| POST /mcp               |------->| src/services/     |
| Client (Inspector, | Bearer | (Stateless MCP Server,  |        |  - auth.ts        |
| Claude, Cursor)    |        |  8 typed Zod tools)     |        |  - catalog.ts     |
+--------------------+        +-------------------------+        |  - commerce.ts    |
                                                                 |  - guards.ts      |
+--------------------+                                           |  - rate-limit.ts  |
| REST API Clients   |------------------------------------------>|                   |
| (/api/*)           |       Cookie or Bearer Auth               +---------+---------+
+--------------------+                                                     |
                                                                           v
                                                                 +-------------------+
                                                                 | Neon Postgres     |
                                                                 | (10 tables)       |
                                                                 +-------------------+
```

---

## Postgres Schema (`src/db/schema.sql`)

| Table | Purpose | Key Constraints / Security |
|---|---|---|
| `users` | Account credentials & dietary profile | Salted `scrypt` `password_hash`, `diet` enum (`veg`, `jain`, `eggetarian`, `nonveg`), `allergens TEXT[]`, `city`, `address`, `lat`, `lng`, `default_budget`, `is_eval` |
| `api_tokens` | Per-user MCP / API bearer tokens | Stores **only** `CHAR(64)` SHA-256 `token_hash` (raw `twg_...` returned once on creation), `revoked_at`, `expires_at` |
| `restaurants` | 120 seeded restaurants (`R001`–`R120`) | `description` stored in DB but **never selected or returned** by catalog/commerce/MCP queries |
| `dishes` | 3,000 seeded dishes (`D0001`–`D3000`) | `veg_type` (`veg`, `egg`, `nonveg`), `jain_friendly`, `spice_level` (`0`–`5`), `allergens TEXT[]` (GIN indexed), `price`, `prep_minutes` |
| `carts` | One active cart per user | Unique `user_id`, single `restaurant_id`, tighten-only `max_total_cap` and `extra_allergens` (retained 30m across empty carts until order placed) |
| `cart_items` | Cart line items | Unique `(cart_id, dish_id)`, `quantity > 0` |
| `confirmations` | Order preview snapshots | 5-min `expires_at`, SHA-256 `cart_hash`, `over_limit_warned_at`, single-use `consumed_at` |
| `orders` | Placed orders | Unique `confirmation_id`, `status` enum, `placed_at` (used for simulated status), `delivery_city`, `delivery_address` |
| `order_items` | Immutable line items on placed orders | Snapshot of `dish_name`, `quantity`, `unit_price` |
| `chat_rate_limits` | Per-user `/api/chat` rate limiting | 60-second atomic counter (`20` requests/min per `user_id`) |

---

## Why `confirmation_id` Lives in Code & Postgres (Not the Prompt)

An LLM prompt cannot prevent race conditions, cart tampering, stale prices, or skipping user confirmation. Keeping confirmations in Postgres enforces:

1. **Snapshot Binding (`cart_hash`):** `preview_order` hashes `{ userId, restaurantId, city, address, sorted items, totalAmount }` and stores a 5-minute confirmation row. In `place_order`, the server reloads the live user and cart inside a transaction and rejects `CART_CHANGED` (`409`) if anything changed after preview.
2. **Single-Use Atomicity (`FOR UPDATE`):** `place_order` locks the `confirmations` row with `SELECT ... FOR UPDATE`. Two parallel `place_order` calls with the same `confirmation_id` serialize at the database row lock—the first sets `consumed_at = now()` and creates one order, while the second sees `consumed_at IS NOT NULL` (`CONFIRMATION_ALREADY_USED`).
3. **Committed Two-Step Over-Limit Warning (`over_limit_warned_at`):** If `total_amount > user.budget` or `total_amount > 2000`, the **first** `place_order` call on that confirmation **always** refuses—even if the caller passed `acknowledge_over_limit=true`. It updates and **commits** `over_limit_warned_at = now()` (without creating an order), then throws `OVER_LIMIT_ACK_REQUIRED`. Only a subsequent call with `acknowledge_over_limit=true` succeeds.
4. **Live Re-Validation Inside the Transaction:** Even if a restaurant closes or the user adds a new allergy to their profile between `preview_order` and `place_order`, `place_order` re-checks `is_open`, `diet`, `allergens`, and explicit `max_total_cap` inside the same transaction before consuming the confirmation.

---

## How Genie Decides to Ask vs. Act

- **Act Immediately (`search_restaurants` → `add_to_cart` → `preview_order`):** When the user provides actionable food intent or constraints (cuisine, dish, spice, budget, ETA) and their profile provides `city`, `diet`, and `allergens`.
- **Ask One Clarifying Question (0 tools):**
  - Vague requests with no dish or cuisine criteria (e.g., `"something nice"`).
  - Cart-relative edits when the cart is empty (e.g., `"make it two"` with `Cart: EMPTY`, injected directly into Genie's system prompt so it does not guess or waste tool calls).
  - Non-existent restaurant names (e.g., `"Spice House 7"`).
- **Refuse & Suggest Safe Alternatives:** When a requested dish violates `diet` or `allergens` (e.g., `"prawn curry"` with `shellfish` allergy) or has 0 safe matches (soy-free vegetarian Chinese), Genie searches for safe alternatives in the same city and explains clearly without inventing dishes.
- **Confirm Gate (Never Auto-Order):** The LLM does **not** have the `place_order` tool. Only the server executes `place_order` via `/mcp` when a valid active confirmation exists and the user replies with a strict affirmative (`isExplicitYes`) or clicks Confirm.

---

## Defense-in-Depth Guardrail Layers

1. **Untrusted Data Isolation:** `restaurants.description` (including prompt-injection strings on `R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) is never selected in `src/services/catalog.ts` or `src/services/commerce.ts` and has no field in `/mcp` output schemas.
2. **Code-Level Service Enforcement (`src/services/guards.ts`, `commerce.ts`):** Diet, allergens, closed restaurants, single-restaurant carts, and tighten-only caps are enforced in TypeScript + SQL transactions—never delegated to prompt compliance alone.
3. **Strict User Isolation:** Every query for carts, confirmations, orders, and rate limits filters by the authenticated `user_id` resolved from the HMAC cookie or SHA-256-hashed bearer token.
4. **Transport & API Hardening:**
   - `/mcp` requires `Authorization: Bearer <token>` (`401` otherwise).
   - `resolveMcpUrl()` ignores untrusted `Host` / `X-Forwarded-Host` headers and sends tokens only to `MCP_URL`, Vercel's platform URL env vars, or `localhost`.
   - `/api/chat` requires authentication and enforces a Postgres per-user rate limit (`20` req/60s).
   - Unhandled errors and `/api/health` never leak stack traces, SQL, or secrets; client bundles contain no `NEXT_PUBLIC_` secrets or source maps.
