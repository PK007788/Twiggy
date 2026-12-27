"use client";

import { useChat } from "@ai-sdk/react";
import {
  DefaultChatTransport,
  getToolOrDynamicToolName,
  isToolUIPart,
  type UIMessage,
} from "ai";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

interface CartItem {
  dish_id: string;
  name: string;
  spice_level: number;
  quantity: number;
  unit_price: number;
  line_total: number;
}

interface ChatStateResponse {
  user: {
    id: string;
    name: string;
    city: string;
    diet: string;
    allergens: string[];
    budget: number;
  };
  cart: {
    restaurant: { id: string; name: string; cuisine: string } | null;
    items: CartItem[];
    total_amount: number;
    estimated_eta_minutes: number;
    constraints: { max_total_cap: number | null; extra_allergens: string[] };
    warnings: string[];
  };
  orders: Array<{
    id: string;
    status: string;
    total_amount: number;
    estimated_eta_minutes: number;
    restaurant: { name: string };
  }>;
  activePreview: {
    id: string;
    total_amount: number;
    over_limit_warned_at: string | null;
    expires_at: string;
  } | null;
}

function renderToolPart(part: UIMessage["parts"][number], idx: number) {
  if (!isToolUIPart(part)) return null;
  const toolName = getToolOrDynamicToolName(part);
  const state = part.state;
  const isDone = state === "output-available";
  const isErr = state === "output-error";

  const badgeClass = isErr
    ? "bg-red-100 text-red-700"
    : isDone
      ? "bg-emerald-100 text-emerald-700"
      : "bg-amber-100 text-amber-800";

  const badgeText = isErr ? "error" : isDone ? "done" : "running...";

  return (
    <details
      key={`${toolName}-${idx}`}
      className="my-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs"
    >
      <summary className="flex cursor-pointer items-center justify-between gap-2 font-mono font-medium text-zinc-800">
        <span>tool: {toolName}</span>
        <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${badgeClass}`}>
          {badgeText}
        </span>
      </summary>
      <div className="mt-2 space-y-1.5 overflow-x-auto text-[11px] text-zinc-700">
        {"input" in part && part.input !== undefined && (
          <div>
            <span className="font-semibold text-zinc-500">input: </span>
            <pre className="whitespace-pre-wrap break-all">
              {JSON.stringify(part.input, null, 2)}
            </pre>
          </div>
        )}
        {"output" in part && part.output !== undefined && (
          <div>
            <span className="font-semibold text-zinc-500">output: </span>
            <pre className="whitespace-pre-wrap break-all">
              {JSON.stringify(part.output, null, 2)}
            </pre>
          </div>
        )}
        {"errorText" in part && part.errorText && (
          <div className="text-red-600">
            <span className="font-semibold">error: </span>
            {part.errorText}
          </div>
        )}
      </div>
    </details>
  );
}

export default function ChatPage() {
  const [state, setState] = useState<ChatStateResponse | null>(null);
  const [unauth, setUnauth] = useState(false);
  const [loadingState, setLoadingState] = useState(true);
  const [input, setInput] = useState("");

  const refreshState = useCallback(async () => {
    try {
      const res = await fetch("/api/chat/state", { cache: "no-store" });
      if (res.status === 401) {
        setUnauth(true);
        return;
      }
      if (res.ok) {
        const data = (await res.json()) as ChatStateResponse;
        setState(data);
        setUnauth(false);
      }
    } finally {
      setLoadingState(false);
    }
  }, []);

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  const transport = useMemo(
    () => new DefaultChatTransport({ api: "/api/chat" }),
    []
  );

  const { messages, sendMessage, status, error, clearError } = useChat({
    transport,
    onFinish: () => {
      void refreshState();
    },
  });

  const isBusy = status === "submitted" || status === "streaming";

  function handleSend(e: React.FormEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!text || isBusy) return;
    clearError();
    setInput("");
    void sendMessage({ text });
  }

  function handleConfirmOrder() {
    if (isBusy) return;
    clearError();
    void sendMessage({ text: "yes" });
  }

  if (loadingState) {
    return <p className="text-sm text-zinc-600">Loading Genie...</p>;
  }

  if (unauth) {
    return (
      <div className="mx-auto max-w-md rounded-2xl border border-zinc-200 bg-white p-8 text-center shadow-sm">
        <h1 className="text-xl font-bold text-zinc-900">Sign in to use Genie</h1>
        <p className="mt-2 text-sm text-zinc-600">
          Genie orders using your dietary profile, allergens, and delivery city.
        </p>
        <div className="mt-5 flex justify-center gap-3">
          <Link
            href="/login"
            className="rounded-lg bg-orange-600 px-4 py-2 text-sm font-medium text-white"
          >
            Log in
          </Link>
          <Link
            href="/signup"
            className="rounded-lg border border-zinc-300 px-4 py-2 text-sm font-medium text-zinc-800"
          >
            Sign up
          </Link>
        </div>
      </div>
    );
  }

  const cart = state?.cart;
  const activePreview = state?.activePreview;

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      {/* Left: Streaming chat */}
      <section className="flex h-[75vh] flex-col rounded-2xl border border-zinc-200 bg-white shadow-sm lg:col-span-2">
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3">
          <div>
            <h1 className="font-semibold text-zinc-900">Twiggy Genie</h1>
            {state?.user && (
              <p className="text-xs text-zinc-500">
                {state.user.city} · {state.user.diet} · budget ₹{state.user.budget}
                {state.user.allergens.length > 0
                  ? ` · no ${state.user.allergens.join(", ")}`
                  : ""}
              </p>
            )}
          </div>
          <Link
            href="/profile"
            className="text-xs font-medium text-orange-600 hover:underline"
          >
            Edit profile
          </Link>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {messages.length === 0 && (
            <div className="rounded-xl border border-dashed border-zinc-200 bg-zinc-50 p-4 text-sm text-zinc-600">
              Try asking:{" "}
              <span className="font-medium text-zinc-800">
                &ldquo;order something spicy under 300 that arrives in 30 minutes&rdquo;
              </span>
              , then{" "}
              <span className="font-medium text-zinc-800">&ldquo;make it two&rdquo;</span>{" "}
              or{" "}
              <span className="font-medium text-zinc-800">
                &ldquo;swap for something less spicy&rdquo;
              </span>
              .
            </div>
          )}

          {messages.map((m) => (
            <div
              key={m.id}
              className={`flex flex-col ${
                m.role === "user" ? "items-end" : "items-start"
              }`}
            >
              <div
                className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm ${
                  m.role === "user"
                    ? "bg-orange-600 text-white"
                    : "border border-zinc-200 bg-white text-zinc-900"
                }`}
              >
                {(m.parts ?? []).map((part, idx) => {
                  if (part.type === "text") {
                    return (
                      <p key={idx} className="whitespace-pre-wrap leading-relaxed">
                        {part.text}
                      </p>
                    );
                  }
                  if (isToolUIPart(part)) {
                    return renderToolPart(part, idx);
                  }
                  return null;
                })}
              </div>
            </div>
          ))}

          {isBusy && (
            <p className="text-xs text-zinc-400">Genie is thinking...</p>
          )}
        </div>

        {error && (
          <div className="mx-4 mb-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error.message || "Something went wrong. Please retry in a few seconds."}
          </div>
        )}

        <form
          onSubmit={handleSend}
          className="flex gap-2 border-t border-zinc-200 p-4"
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask Genie what you feel like eating..."
            disabled={isBusy}
            className="flex-1 rounded-lg border border-zinc-300 px-3 py-2 text-sm focus:border-orange-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={isBusy || !input.trim()}
            className="rounded-lg bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
          >
            Send
          </button>
        </form>
      </section>

      {/* Right: Live cart & orders panel */}
      <aside className="space-y-4">
        <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-zinc-900">Live Cart</h2>
            <button
              type="button"
              onClick={() => void refreshState()}
              className="text-xs text-zinc-500 hover:text-zinc-800"
            >
              Refresh
            </button>
          </div>

          {!cart || cart.items.length === 0 ? (
            <p className="mt-3 text-sm text-zinc-500">Your cart is empty.</p>
          ) : (
            <div className="mt-3 space-y-3">
              <div className="rounded-lg bg-zinc-50 px-3 py-2 text-xs">
                <p className="font-semibold text-zinc-800">
                  {cart.restaurant?.name}
                </p>
                <p className="text-zinc-500">
                  ETA ~{cart.estimated_eta_minutes} min
                </p>
              </div>

              <ul className="divide-y divide-zinc-100 text-sm">
                {cart.items.map((it) => (
                  <li
                    key={it.dish_id}
                    className="flex items-center justify-between py-2"
                  >
                    <div>
                      <p className="font-medium text-zinc-900">
                        {it.quantity}× {it.name}
                      </p>
                      <p className="text-xs text-zinc-500">
                        ₹{it.unit_price} · spice {it.spice_level}/5
                      </p>
                    </div>
                    <span className="font-medium text-zinc-900">
                      ₹{it.line_total}
                    </span>
                  </li>
                ))}
              </ul>

              <div className="flex items-center justify-between border-t border-zinc-200 pt-2 text-sm font-semibold text-zinc-900">
                <span>Total</span>
                <span>₹{cart.total_amount}</span>
              </div>

              {cart.warnings.length > 0 && (
                <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-800">
                  {cart.warnings.map((w, i) => (
                    <p key={i}>{w}</p>
                  ))}
                </div>
              )}

              {activePreview && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={handleConfirmOrder}
                  className="w-full rounded-lg bg-emerald-600 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {activePreview.over_limit_warned_at
                    ? "Confirm Over-Limit Order (Yes)"
                    : "Confirm & Place Order (Yes)"}
                </button>
              )}
            </div>
          )}

          {(cart?.constraints.max_total_cap ||
            (cart?.constraints.extra_allergens.length ?? 0) > 0) && (
            <div className="mt-3 border-t border-zinc-100 pt-2 text-xs text-zinc-500">
              Active constraints:
              {cart?.constraints.max_total_cap
                ? ` max ₹${cart.constraints.max_total_cap}`
                : ""}
              {(cart?.constraints.extra_allergens.length ?? 0) > 0
                ? ` · no ${cart?.constraints.extra_allergens.join(", ")}`
                : ""}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm">
          <h2 className="font-semibold text-zinc-900">Recent Orders</h2>
          {!state?.orders || state.orders.length === 0 ? (
            <p className="mt-2 text-sm text-zinc-500">No orders yet.</p>
          ) : (
            <ul className="mt-3 space-y-2 text-xs">
              {state.orders.map((o) => (
                <li
                  key={o.id}
                  className="rounded-lg border border-zinc-100 bg-zinc-50 p-2.5"
                >
                  <div className="flex items-center justify-between font-semibold text-zinc-800">
                    <span>{o.restaurant.name}</span>
                    <span className="rounded bg-orange-100 px-1.5 py-0.5 text-[10px] text-orange-800">
                      {o.status}
                    </span>
                  </div>
                  <p className="mt-1 text-zinc-500">
                    ₹{o.total_amount} · ETA {o.estimated_eta_minutes}m
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}
