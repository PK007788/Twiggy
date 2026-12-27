import { createGroq } from "@ai-sdk/groq";
import {
  APICallError,
  convertToModelMessages,
  createUIMessageStream,
  RetryError,
  stepCountIs,
  streamText,
  type UIMessage,
  type UIMessageChunk,
} from "ai";
import crypto from "node:crypto";
import { query } from "@/db";
import { ServiceError } from "@/lib/errors";
import { createGenieMcpSession } from "@/mcp/genie-tools";
import type { UserProfile } from "@/services/auth";
import { viewCart, type CartView } from "@/services/commerce";

export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";

export function getGroqModelName(): string {
  return process.env.LLM_MODEL?.trim() || DEFAULT_GROQ_MODEL;
}

export interface ActiveConfirmation {
  id: string;
  total_amount: number;
  over_limit_warned_at: string | null;
  expires_at: string;
}

export async function getLatestActiveConfirmation(
  userId: string
): Promise<ActiveConfirmation | null> {
  const res = await query<{
    id: string;
    total_amount: number;
    over_limit_warned_at: Date | string | null;
    expires_at: Date | string;
  }>(
    `
    SELECT id, total_amount, over_limit_warned_at, expires_at
    FROM confirmations
    WHERE user_id = $1
      AND consumed_at IS NULL
      AND expires_at > now()
    ORDER BY created_at DESC
    LIMIT 1
    `,
    [userId]
  );

  const row = res.rows[0];
  if (!row) return null;

  return {
    id: row.id,
    total_amount: row.total_amount,
    over_limit_warned_at: row.over_limit_warned_at
      ? row.over_limit_warned_at instanceof Date
        ? row.over_limit_warned_at.toISOString()
        : String(row.over_limit_warned_at)
      : null,
    expires_at:
      row.expires_at instanceof Date
        ? row.expires_at.toISOString()
        : String(row.expires_at),
  };
}

const EXPLICIT_YES_REGEX =
  /^(yes|y|yeah|yep|yup|confirm|confirm order|yes please|please confirm|place order|yes place order|go ahead|ok|okay|ok confirm|yes confirm)[.!?\s]*$/i;

export function isExplicitYes(text: string): boolean {
  return EXPLICIT_YES_REGEX.test(text.trim());
}

export function extractLastUserText(messages: UIMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user") continue;
    const textParts = (m.parts ?? [])
      .filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text);
    if (textParts.length > 0) {
      return textParts.join(" ").trim();
    }
  }
  return "";
}

/** Keep only recent turns and trim verbose tool payloads on older turns to fit Groq free-tier TPM. */
export function trimMessagesForPrompt(
  messages: UIMessage[],
  maxMessages = 8
): Array<Omit<UIMessage, "id">> {
  const sliced = messages.slice(-maxMessages);
  return sliced.map((m, idx) => {
    const isOlder = idx < sliced.length - 2;
    const parts = (m.parts ?? [])
      .filter((p) => p.type !== "reasoning" && p.type !== "step-start")
      .map((p) => {
        if (!isOlder) return p;
        // Strip heavy tool output from older turns while keeping text continuity
        if (
          p.type === "dynamic-tool" ||
          (typeof p.type === "string" && p.type.startsWith("tool-"))
        ) {
          const toolPart = p as Record<string, unknown>;
          if (toolPart.state === "output-available") {
            return {
              ...toolPart,
              output: { summary: "previous_tool_call_omitted_to_save_tokens" },
            };
          }
        }
        return p;
      });
    return {
      role: m.role,
      parts: parts as UIMessage["parts"],
    };
  });
}

export function buildGenieSystemPrompt(
  user: UserProfile,
  cart: CartView,
  activeConf: ActiveConfirmation | null
): string {
  const cartLine =
    cart.items.length === 0
      ? "Cart: EMPTY"
      : `Cart: restaurant=${cart.restaurant?.id} (${cart.restaurant?.name}), items=[${cart.items
          .map(
            (i) =>
              `${i.quantity}x ${i.dish_id} ${i.name} ₹${i.unit_price} spice=${i.spice_level}`
          )
          .join("; ")}], total=₹${cart.total_amount}, eta=${cart.estimated_eta_minutes}m, cap=${
          cart.constraints.max_total_cap ?? "none"
        }`;

  const previewLine = activeConf
    ? `Pending preview: total=₹${activeConf.total_amount}, over_limit_warned=${Boolean(
        activeConf.over_limit_warned_at
      )}`
    : "Pending preview: none";

  return [
    "You are Twiggy Genie, a concise food ordering assistant.",
    `User profile: city=${user.city}, diet=${user.diet}, allergens=[${
      user.allergens.join(",") || "none"
    }], budget=₹${user.budget}.`,
    cartLine,
    previewLine,
    "Rules:",
    "1. You do NOT have place_order and must NEVER claim an order is placed. When the user wants to order food with clear criteria, ALWAYS complete ALL steps in this turn: search_restaurants -> add_to_cart (pass max_total / exclude_allergens if stated) -> preview_order. Only AFTER preview_order succeeds, summarize the cart preview and ask the user to reply 'yes' (or click Confirm).",
    "2. If a request is vague (e.g. 'something nice') or refers to an empty cart (e.g. 'make it two' when Cart is EMPTY), ask ONE short clarifying question without calling any tool.",
    "3. For 'make it two' with an item in cart, call add_to_cart(dish_id, quantity=2, mode='set') then preview_order.",
    "4. For 'swap for something less spicy', call get_menu(restaurant_id, safe_only=true), pick a safe dish with strictly lower spice_level, call add_to_cart(old_dish_id, quantity=0, mode='set'), call add_to_cart(new_dish_id, quantity=1), then preview_order.",
    "5. NEVER invent or name any dish, restaurant, or price unless it appeared in a tool result from this conversation. If the user asks for an allergen/diet-blocked item (e.g. prawn curry with shellfish allergy), ALWAYS call search_restaurants first to check safe alternatives in their city; refuse the unsafe item and suggest only real safe options from tool output (or say none match).",
    "6. In search_restaurants: valid cuisines are South Indian, North Indian, Biryani, Chinese, Street Food, Healthy, Seafood, Desserts. Never put meal times ('lunch', 'dinner') or adjectives ('light', 'spicy') in query, and never invent a max_price unless the user stated a rupee cap.",
    "7. Keep replies short (2-5 sentences) with items, total, and ETA.",
  ].join("\n");
}

export function formatGenieErrorMessage(err: unknown): string {
  const rawMessage = err instanceof Error ? err.message : String(err);

  const isRateLimit =
    (APICallError.isInstance(err) && err.statusCode === 429) ||
    (RetryError.isInstance(err) &&
      err.errors.some((e) => APICallError.isInstance(e) && e.statusCode === 429)) ||
    /rate.?limit|429|tokens per minute|requests per minute/i.test(rawMessage);

  if (isRateLimit) {
    return "Groq rate limit reached (free tier allows ~8,000 tokens/min and 10 requests/min). Wait a few seconds and send your message again.";
  }

  if (/GROQ_API_KEY|api key|401/i.test(rawMessage)) {
    return "LLM provider authentication failed. Check server configuration.";
  }

  if (err instanceof ServiceError) {
    return err.message;
  }

  console.error("Genie unexpected error:", err);
  return "Genie could not complete that request due to a temporary server error. Please try again.";
}

export async function createGenieChatStream(opts: {
  user: UserProfile;
  mcpUrl: URL;
  bearerToken: string;
  messages: UIMessage[];
  confirmPreviewId?: string;
}): Promise<ReadableStream<UIMessageChunk>> {
  const [cart, activeConf] = await Promise.all([
    viewCart(opts.user),
    getLatestActiveConfirmation(opts.user.id),
  ]);

  const lastUserText = extractLastUserText(opts.messages);
  const userConfirmedViaButton = Boolean(opts.confirmPreviewId);
  const userConfirmedViaText =
    activeConf !== null && isExplicitYes(lastUserText);

  const mcpSession = await createGenieMcpSession({
    mcpUrl: opts.mcpUrl,
    bearerToken: opts.bearerToken,
  });

  return createUIMessageStream<UIMessage>({
    onError: (err) => {
      void mcpSession.close();
      return formatGenieErrorMessage(err);
    },
    execute: async ({ writer }) => {
      try {
        // Server-side confirmation gate: only execute place_order on explicit yes/button for latest preview.
        if (userConfirmedViaButton || userConfirmedViaText) {
          const targetId = opts.confirmPreviewId ?? activeConf?.id;
          if (!targetId) {
            const textId = crypto.randomUUID();
            writer.write({ type: "text-start", id: textId });
            writer.write({
              type: "text-delta",
              id: textId,
              delta:
                "There is no active order preview to confirm. Ask me to build a cart first.",
            });
            writer.write({ type: "text-end", id: textId });
            return;
          }

          const ackOverLimit =
            activeConf !== null &&
            activeConf.id === targetId &&
            activeConf.over_limit_warned_at !== null;

          const toolCallId = `place_${crypto.randomUUID().slice(0, 8)}`;
          const toolInput = {
            confirmation_id: targetId,
            acknowledge_over_limit: ackOverLimit,
          };

          writer.write({
            type: "tool-input-available",
            toolCallId,
            toolName: "place_order",
            input: toolInput,
            dynamic: true,
          });

          const res = await mcpSession.callPlaceOrder(targetId, ackOverLimit);
          const textId = crypto.randomUUID();

          if (res.ok && res.data) {
            writer.write({
              type: "tool-output-available",
              toolCallId,
              output: res.data,
              dynamic: true,
            });
            const order = res.data;
            const rest = (order.restaurant ?? {}) as Record<string, unknown>;
            writer.write({ type: "text-start", id: textId });
            writer.write({
              type: "text-delta",
              id: textId,
              delta: `Order placed! ID: ${order.id} · ${rest.name ?? ""} · Total: ₹${order.total_amount} · ETA: ${order.estimated_eta_minutes} min · Status: ${order.status}.`,
            });
            writer.write({ type: "text-end", id: textId });
            return;
          }

          const errInfo = res.error;
          writer.write({
            type: "tool-output-error",
            toolCallId,
            errorText: errInfo?.message ?? "Order placement failed.",
            dynamic: true,
          });

          writer.write({ type: "text-start", id: textId });
          if (errInfo?.error === "OVER_LIMIT_ACK_REQUIRED") {
            writer.write({
              type: "text-delta",
              id: textId,
              delta: `${errInfo.message} Please reply "yes" once more (or click Confirm) to confirm placing this over-limit order.`,
            });
          } else {
            writer.write({
              type: "text-delta",
              id: textId,
              delta:
                errInfo?.message ??
                "Could not place the order. Ask me to preview your cart again.",
            });
          }
          writer.write({ type: "text-end", id: textId });
          return;
        }

        // Standard LLM turn (no place_order tool provided to the model)
        const groqProvider = createGroq({
          apiKey: process.env.GROQ_API_KEY,
        });
        const modelName = getGroqModelName();
        const modelMessages = await convertToModelMessages(
          trimMessagesForPrompt(opts.messages),
          {
            tools: mcpSession.tools,
            ignoreIncompleteToolCalls: true,
          }
        );

        const result = streamText({
          model: groqProvider(modelName),
          system: buildGenieSystemPrompt(opts.user, cart, activeConf),
          messages: modelMessages,
          tools: mcpSession.tools,
          stopWhen: stepCountIs(6),
          maxRetries: 1,
          ...(modelName.includes("gpt-oss")
            ? {
                providerOptions: {
                  groq: {
                    reasoningEffort: "low" as const,
                    parallelToolCalls: false,
                  },
                },
              }
            : {}),
        });

        const uiStream = result.toUIMessageStream({
          sendReasoning: false,
          onError: formatGenieErrorMessage,
          messageMetadata: ({ part }) => {
            if (part.type === "finish") {
              return { usage: part.totalUsage, model: modelName };
            }
            return undefined;
          },
        });
        let emittedText = false;
        let emittedError = false;
        for await (const chunk of uiStream) {
          if (chunk.type === "text-delta" && chunk.delta) {
            emittedText = true;
          } else if (chunk.type === "error") {
            emittedError = true;
          }
          writer.write(chunk);
        }
        if (!emittedText && !emittedError) {
          const fallbackId = crypto.randomUUID();
          writer.write({ type: "text-start", id: fallbackId });
          writer.write({
            type: "text-delta",
            id: fallbackId,
            delta:
              "I couldn't find an exact match for those filters. Would you like to relax the filters or pick another cuisine?",
          });
          writer.write({ type: "text-end", id: fallbackId });
        }
      } catch (err) {
        writer.write({
          type: "error",
          errorText: formatGenieErrorMessage(err),
        });
      } finally {
        await mcpSession.close();
      }
    },
  });
}
